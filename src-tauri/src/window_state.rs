use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

pub const MIN_WIDTH: u32 = 420;
pub const MIN_HEIGHT: u32 = 560;
pub const DEFAULT_WIDTH: u32 = 1120;
pub const DEFAULT_HEIGHT: u32 = 760;

const DEBOUNCE_MS: u64 = 400;
const RENAME_RETRIES: usize = 2;
const RENAME_RETRY_DELAY_MS: u64 = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub maximized: bool,
    pub always_on_top: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            x: 0,
            y: 0,
            maximized: false,
            always_on_top: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowStateSummary {
    pub maximized: bool,
    pub always_on_top: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub fn window_state_path_for(data_path: &Path) -> PathBuf {
    data_path.with_file_name("window-state.json")
}

fn temp_path_for(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_else(|| "window-state.json".into());
    name.push(".tmp");
    path.with_file_name(name)
}

fn overlap_area(win: &WindowState, width: u32, height: u32, mon: &MonitorRect) -> i64 {
    let wx1 = win.x as i64;
    let wy1 = win.y as i64;
    let wx2 = wx1 + width as i64;
    let wy2 = wy1 + height as i64;

    let mx1 = mon.x as i64;
    let my1 = mon.y as i64;
    let mx2 = mx1 + mon.width as i64;
    let my2 = my1 + mon.height as i64;

    let dx = (wx2.min(mx2) - wx1.max(mx1)).max(0);
    let dy = (wy2.min(my2) - wy1.max(my1)).max(0);
    dx.saturating_mul(dy)
}

/// Validates and clamps persisted window bounds onto available monitors so the window
/// never restores off-screen and always satisfies minimum dimensions (`420×560`).
pub fn clamp_window_rect(state: &WindowState, monitors: &[MonitorRect]) -> WindowState {
    let min_w = state.width.max(MIN_WIDTH);
    let min_h = state.height.max(MIN_HEIGHT);

    if monitors.is_empty() {
        return WindowState {
            width: min_w,
            height: min_h,
            ..state.clone()
        };
    }

    let target = monitors
        .iter()
        .map(|m| (overlap_area(state, min_w, min_h, m), m))
        .filter(|(area, _)| *area > 0)
        .max_by_key(|(area, _)| *area)
        .map(|(_, m)| *m)
        .unwrap_or(monitors[0]);

    let width = if target.width >= MIN_WIDTH {
        min_w.min(target.width)
    } else {
        target.width.max(1)
    };
    let height = if target.height >= MIN_HEIGHT {
        min_h.min(target.height)
    } else {
        target.height.max(1)
    };

    let max_x = target.x as i64 + (target.width as i64 - width as i64).max(0);
    let max_y = target.y as i64 + (target.height as i64 - height as i64).max(0);

    let x = (state.x as i64).clamp(target.x as i64, max_x) as i32;
    let y = (state.y as i64).clamp(target.y as i64, max_y) as i32;

    WindowState {
        width,
        height,
        x,
        y,
        maximized: state.maximized,
        always_on_top: state.always_on_top,
    }
}

pub fn load_window_state_from(path: &Path) -> Option<WindowState> {
    if fs::metadata(path).ok()?.len() > 64 * 1024 {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    if raw.len() > 64 * 1024 {
        return None;
    }
    serde_json::from_str::<WindowState>(&raw).ok()
}

pub fn save_window_state_to(path: &Path, state: &WindowState) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(state)
        .map_err(|_| "Pencere durumu JSON biçimine dönüştürülemedi.".to_string())?;

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Pencere durumu klasörü oluşturulamadı.".to_string())?;
    }

    let tmp_path = temp_path_for(path);
    {
        let mut file = File::create(&tmp_path)
            .map_err(|_| "Geçici pencere durumu dosyası oluşturulamadı.".to_string())?;
        if file.write_all(serialized.as_bytes()).is_err() || file.sync_all().is_err() {
            let _ = fs::remove_file(&tmp_path);
            return Err("Pencere durumu dosyasına yazılamadı.".to_string());
        }
    }

    for attempt in 0..=RENAME_RETRIES {
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(_) => {
                if attempt < RENAME_RETRIES {
                    thread::sleep(Duration::from_millis(RENAME_RETRY_DELAY_MS));
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    Err("Pencere durumu güncellenemedi.".to_string())
}

struct WindowStateInner {
    path: PathBuf,
    current: Mutex<WindowState>,
    write_lock: Mutex<()>,
    dirty: AtomicBool,
    flush_scheduled: AtomicBool,
}

#[derive(Clone)]
pub struct WindowStateManager {
    inner: Arc<WindowStateInner>,
}

impl WindowStateManager {
    pub fn new(path: PathBuf, initial: WindowState) -> Self {
        Self {
            inner: Arc::new(WindowStateInner {
                path,
                current: Mutex::new(initial),
                write_lock: Mutex::new(()),
                dirty: AtomicBool::new(false),
                flush_scheduled: AtomicBool::new(false),
            }),
        }
    }

    fn schedule_flush(&self) {
        self.inner.dirty.store(true, Ordering::Release);
        if self.inner.flush_scheduled.swap(true, Ordering::AcqRel) {
            return;
        }
        let cloned = self.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(DEBOUNCE_MS));
            cloned.inner.flush_scheduled.store(false, Ordering::Release);
            let _ = cloned.flush_if_dirty();
        });
    }

    pub fn record_resize(&self, width: u32, height: u32, maximized: bool, minimized: bool) {
        if let Ok(mut guard) = self.inner.current.lock() {
            if !minimized {
                guard.maximized = maximized;
                if !maximized && width >= MIN_WIDTH && height >= MIN_HEIGHT {
                    guard.width = width;
                    guard.height = height;
                }
            }
        }
        if !minimized {
            self.schedule_flush();
        }
    }

    pub fn record_move(&self, x: i32, y: i32, maximized: bool, minimized: bool) {
        if let Ok(mut guard) = self.inner.current.lock() {
            if !minimized {
                guard.maximized = maximized;
                if !maximized {
                    guard.x = x;
                    guard.y = y;
                }
            }
        }
        if !minimized {
            self.schedule_flush();
        }
    }

    pub fn set_always_on_top(&self, enabled: bool) -> Result<(), String> {
        let _write_guard = self
            .inner
            .write_lock
            .lock()
            .map_err(|_| "Pencere durumu yazma kilidine erişilemedi.".to_string())?;
        let snapshot = {
            let mut guard = self
                .inner
                .current
                .lock()
                .map_err(|_| "Pencere durumu kilidine erişilemedi.".to_string())?;
            guard.always_on_top = enabled;
            guard.clone()
        };
        self.inner.dirty.store(false, Ordering::Release);
        save_window_state_to(&self.inner.path, &snapshot)
    }

    pub fn always_on_top(&self) -> bool {
        self.inner
            .current
            .lock()
            .map(|g| g.always_on_top)
            .unwrap_or(false)
    }

    pub fn flush_if_dirty(&self) -> Result<(), String> {
        let _write_guard = self
            .inner
            .write_lock
            .lock()
            .map_err(|_| "Pencere durumu yazma kilidine erişilemedi.".to_string())?;
        if !self.inner.dirty.swap(false, Ordering::AcqRel) {
            return Ok(());
        }
        let snapshot = self
            .inner
            .current
            .lock()
            .map_err(|_| "Pencere durumu kilidine erişilemedi.".to_string())?
            .clone();
        save_window_state_to(&self.inner.path, &snapshot)
    }

    pub fn flush_now(&self) -> Result<(), String> {
        let _write_guard = self
            .inner
            .write_lock
            .lock()
            .map_err(|_| "Pencere durumu yazma kilidine erişilemedi.".to_string())?;
        self.inner.dirty.store(false, Ordering::Release);
        let snapshot = self
            .inner
            .current
            .lock()
            .map_err(|_| "Pencere durumu kilidine erişilemedi.".to_string())?
            .clone();
        save_window_state_to(&self.inner.path, &snapshot)
    }
}

/// Restores saved window state onto the main window if `window-state.json` exists.
/// Returns the active initial `WindowState`.
pub fn restore_window_state(window: &WebviewWindow, path: &Path) -> WindowState {
    if let Some(saved) = load_window_state_from(path) {
        let monitors: Vec<MonitorRect> = window
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .map(|m| MonitorRect {
                x: m.position().x,
                y: m.position().y,
                width: m.size().width,
                height: m.size().height,
            })
            .collect();

        let clamped = clamp_window_rect(&saved, &monitors);
        let _ = window.set_size(PhysicalSize::new(clamped.width, clamped.height));
        let _ = window.set_position(PhysicalPosition::new(clamped.x, clamped.y));
        let _ = window.set_always_on_top(clamped.always_on_top);
        if clamped.maximized {
            let _ = window.maximize();
        }
        return clamped;
    }

    let size = window.inner_size().ok();
    let pos = window.outer_position().ok();
    WindowState {
        width: size.map(|s| s.width.max(MIN_WIDTH)).unwrap_or(DEFAULT_WIDTH),
        height: size.map(|s| s.height.max(MIN_HEIGHT)).unwrap_or(DEFAULT_HEIGHT),
        x: pos.map(|p| p.x).unwrap_or(0),
        y: pos.map(|p| p.y).unwrap_or(0),
        maximized: window.is_maximized().unwrap_or(false),
        always_on_top: false,
    }
}
