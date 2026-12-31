mod scheduler;
mod schema;
mod storage;
mod sync;
#[cfg(desktop)]
mod tray;
mod updater;
#[cfg(desktop)]
mod window_state;

use chrono::{DateTime, Utc};
use schema::{
    default_v2_document, ensure_v2_defaults, normalize_data_fields, AppState,
};
#[cfg(desktop)]
use schema::DEFAULT_GLOBAL_SHORTCUT;
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use storage::{
    add_quick_task_to, apply_reminder_action_to, atomic_write_json_to, load_data_from,
    resolve_data_file, LoadDataResponse, QuickTaskInput,
};
#[cfg(desktop)]
use storage::{export_data_copy, read_import_json_file};
use sync::{
    create_secret_gist, delete_credentials, fetch_gist, find_existing_gist, generate_device_id,
    has_local_changes_since, is_sample_task, load_credentials, merge_documents_detailed,
    read_pairing_payload, replace_local_with_remote, save_credentials, strip_sample_tasks,
    sync_credentials_path_for, update_secret_gist, validate_gist_id, validate_token,
    verify_github_user, FetchGistResult, MergedSummary, PairingPayload, SyncConnectResponse,
    SyncConnectStrategy, SyncCredentials, SyncInspectResponse, SyncNowResponse, SyncStatus,
    TOKEN_CREATION_URL,
};
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri::WindowEvent;
#[cfg(desktop)]
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartManagerExt};
#[cfg(desktop)]
use tauri_plugin_dialog::{DialogExt, FilePath};
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::{NotificationExt, PermissionState};
#[cfg(target_os = "android")]
use tauri_plugin_notification::{Channel, Importance, Visibility};
use tauri_plugin_opener::OpenerExt;
use updater::{
    check_for_updates_blocking, download_and_verify_update, is_allowed_release_url,
    UpdateCheckResponse, REPO_RELEASES_URL,
};
#[cfg(desktop)]
use window_state::{
    restore_window_state, window_state_path_for, WindowStateManager, WindowStateSummary,
};

struct DataPath(PathBuf);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveDataResponse {
    saved_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct QuickTaskResponse {
    task: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportDialogResponse {
    exported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportDialogResponse {
    imported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    migrated_from_v1: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AutostartResponse {
    enabled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShortcutResponse {
    ok: bool,
    active_shortcut: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NotificationResponse {
    sent: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPermissionResponse {
    pub state: String,
    pub granted: bool,
}

#[cfg(target_os = "android")]
pub(crate) const ANDROID_REMINDER_CHANNEL_ID: &str = "willdo_reminders_v1";

pub(crate) fn send_app_notification(
    app: &AppHandle,
    title: &str,
    body: &str,
) -> Result<(), String> {
    let mut builder = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .auto_cancel();

    #[cfg(target_os = "android")]
    {
        builder = builder
            .channel_id(ANDROID_REMINDER_CHANNEL_ID)
            .icon("ic_notification")
            .icon_color("#007AFF")
            .sound("willdo_chime");
    }

    #[cfg(windows)]
    {
        builder = builder.sound("Reminder");
    }

    #[cfg(all(desktop, not(windows)))]
    {
        builder = builder.sound("default");
    }

    builder.show().map_err(|_| {
        "Sistem bildirimi gönderilemedi. Cihaz bildirim izinlerini kontrol edin.".to_string()
    })
}

fn map_permission_state(state: PermissionState) -> NotificationPermissionResponse {
    match state {
        PermissionState::Granted => NotificationPermissionResponse {
            state: "granted".to_string(),
            granted: true,
        },
        PermissionState::Denied => NotificationPermissionResponse {
            state: "denied".to_string(),
            granted: false,
        },
        PermissionState::Prompt | PermissionState::PromptWithRationale => {
            NotificationPermissionResponse {
                state: "prompt".to_string(),
                granted: false,
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
struct DataUpdatedPayload {
    source: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    os: &'static str,
    is_mobile: bool,
}

#[cfg(not(desktop))]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowStateSummary {
    maximized: bool,
    always_on_top: bool,
}

#[cfg(desktop)]
fn file_path_to_pathbuf(fp: FilePath) -> Result<PathBuf, String> {
    fp.into_path()
        .map_err(|_| "Seçilen dosya yolu kullanılamıyor.".to_string())
}

fn ensure_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Bu işlem yalnızca ana pencereden yapılabilir.".to_string());
    }
    Ok(())
}

#[tauri::command]
fn load_data(state: State<'_, AppState>, data_path: State<'_, DataPath>) -> Result<LoadDataResponse, String> {
    let _guard = state
        .file_lock
        .lock()
        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
    let res = load_data_from(&data_path.0)?;
    if let Some(ref data) = res.data {
        state.sync_from_data(data);
    }
    Ok(res)
}

#[tauri::command]
fn save_data(
    window: tauri::WebviewWindow,
    mut data: Value,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<SaveDataResponse, String> {
    ensure_main_window(&window)?;
    normalize_data_fields(&mut data);
    let _guard = state
        .file_lock
        .lock()
        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
    let saved_at = atomic_write_json_to(&data_path.0, &data)?;
    state.sync_from_data(&data);
    Ok(SaveDataResponse { saved_at })
}

#[tauri::command]
fn add_quick_task(
    title: String,
    list_id: Option<String>,
    due: Option<String>,
    due_time: Option<String>,
    tags: Option<Vec<String>>,
    priority: Option<String>,
    recurrence: Option<String>,
    estimate_min: Option<u64>,
    app: AppHandle,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<QuickTaskResponse, String> {
    let (task, updated_root) = {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        add_quick_task_to(
            &data_path.0,
            QuickTaskInput {
                title,
                list_id,
                due,
                due_time,
                tags,
                priority,
                recurrence,
                estimate_min,
            },
        )?
    };

    state.sync_from_data(&updated_root);
    let _ = app.emit("data:updated", DataUpdatedPayload { source: "quick-add" });
    Ok(QuickTaskResponse { task })
}

#[tauri::command]
fn get_data_path(
    window: tauri::WebviewWindow,
    data_path: State<'_, DataPath>,
) -> Result<String, String> {
    ensure_main_window(&window)?;
    Ok(data_path.0.to_string_lossy().to_string())
}

#[tauri::command]
fn get_platform_info(window: tauri::WebviewWindow) -> Result<PlatformInfo, String> {
    ensure_main_window(&window)?;
    Ok(PlatformInfo {
        os: std::env::consts::OS,
        is_mobile: cfg!(mobile),
    })
}

#[cfg(desktop)]
#[tauri::command]
async fn export_data_dialog(
    window: tauri::WebviewWindow,
    app: AppHandle,
    data_path: State<'_, DataPath>,
) -> Result<ExportDialogResponse, String> {
    ensure_main_window(&window)?;
    let src = data_path.0.clone();
    let app_for_dialog = app.clone();

    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_for_dialog
            .dialog()
            .file()
            .set_title("WillDo Yedeğini Dışa Aktar")
            .set_file_name("willdo-backup.json")
            .add_filter("JSON Dosyası", &["json"])
            .blocking_save_file()
    })
    .await
    .map_err(|_| "Dışa aktarma penceresi açılamadı.".to_string())?;

    let Some(fp) = picked else {
        return Ok(ExportDialogResponse {
            exported: false,
            path: None,
        });
    };

    let dest = file_path_to_pathbuf(fp)?;
    let state = app.state::<AppState>();
    {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        export_data_copy(&src, &dest)?;
    }

    Ok(ExportDialogResponse {
        exported: true,
        path: Some(dest.to_string_lossy().to_string()),
    })
}

#[cfg(not(desktop))]
#[tauri::command]
async fn export_data_dialog(window: tauri::WebviewWindow) -> Result<ExportDialogResponse, String> {
    ensure_main_window(&window)?;
    Err("Dışa aktarma yalnızca masaüstü sürümünde kullanılabilir.".to_string())
}

#[cfg(desktop)]
#[tauri::command]
async fn import_data_dialog(
    window: tauri::WebviewWindow,
    app: AppHandle,
    data_path: State<'_, DataPath>,
) -> Result<ImportDialogResponse, String> {
    ensure_main_window(&window)?;
    let target = data_path.0.clone();
    let app_for_dialog = app.clone();

    let picked = tauri::async_runtime::spawn_blocking(move || {
        app_for_dialog
            .dialog()
            .file()
            .set_title("WillDo Yedeğini İçe Aktar")
            .add_filter("JSON Dosyası", &["json"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| "İçe aktarma penceresi açılamadı.".to_string())?;

    let Some(fp) = picked else {
        return Ok(ImportDialogResponse {
            imported: false,
            data: None,
            migrated_from_v1: None,
        });
    };

    let src = file_path_to_pathbuf(fp)?;
    let raw_data = read_import_json_file(&src)?;
    let (mut data, migrated_from_v1) = ensure_v2_defaults(raw_data);
    normalize_data_fields(&mut data);

    let state = app.state::<AppState>();
    {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        atomic_write_json_to(&target, &data)?;
        state.sync_from_data(&data);
    }

    let _ = app.emit("data:updated", DataUpdatedPayload { source: "import" });
    Ok(ImportDialogResponse {
        imported: true,
        data: Some(data),
        migrated_from_v1: Some(migrated_from_v1),
    })
}

#[cfg(not(desktop))]
#[tauri::command]
async fn import_data_dialog(window: tauri::WebviewWindow) -> Result<ImportDialogResponse, String> {
    ensure_main_window(&window)?;
    Err("İçe aktarma yalnızca masaüstü sürümünde kullanılabilir.".to_string())
}

#[cfg(desktop)]
#[tauri::command]
fn sync_autostart(
    window: tauri::WebviewWindow,
    enabled: bool,
    app: AppHandle,
) -> Result<AutostartResponse, String> {
    ensure_main_window(&window)?;
    let mgr = app.autolaunch();
    let result = if enabled { mgr.enable() } else { mgr.disable() };
    if result.is_err() {
        return Err("Otomatik başlatma ayarı güncellenemedi.".to_string());
    }
    let current = mgr
        .is_enabled()
        .map_err(|_| "Otomatik başlatma durumu doğrulanamadı.".to_string())?;
    Ok(AutostartResponse { enabled: current })
}

#[cfg(not(desktop))]
#[tauri::command]
fn sync_autostart(
    window: tauri::WebviewWindow,
    _enabled: bool,
) -> Result<AutostartResponse, String> {
    ensure_main_window(&window)?;
    Ok(AutostartResponse { enabled: false })
}

#[cfg(desktop)]
#[tauri::command]
fn sync_global_shortcut(
    window: tauri::WebviewWindow,
    accelerator: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ShortcutResponse, String> {
    ensure_main_window(&window)?;
    let requested = accelerator.trim().to_string();
    let gs = app.global_shortcut();

    let mut active_guard = match state.active_shortcut.lock() {
        Ok(g) => g,
        Err(_) => {
            return Ok(ShortcutResponse {
                ok: false,
                active_shortcut: String::new(),
                error: Some("Kısayol kilidine erişilemedi.".to_string()),
            })
        }
    };

    let previous = active_guard.clone();

    if requested.is_empty() {
        if !previous.is_empty() {
            let _ = gs.unregister(previous.as_str());
        }
        active_guard.clear();
        return Ok(ShortcutResponse {
            ok: true,
            active_shortcut: String::new(),
            error: None,
        });
    }

    if requested == previous && gs.is_registered(requested.as_str()) {
        return Ok(ShortcutResponse {
            ok: true,
            active_shortcut: previous,
            error: None,
        });
    }

    if !previous.is_empty() {
        let _ = gs.unregister(previous.as_str());
    }

    match gs.register(requested.as_str()) {
        Ok(()) => {
            *active_guard = requested.clone();
            Ok(ShortcutResponse {
                ok: true,
                active_shortcut: requested,
                error: None,
            })
        }
        Err(_) => {
            // Roll back previous shortcut so user doesn't lose working hotkey
            let mut restored = String::new();
            if !previous.is_empty() && gs.register(previous.as_str()).is_ok() {
                restored = previous;
            }
            *active_guard = restored.clone();
            Ok(ShortcutResponse {
                ok: false,
                active_shortcut: restored,
                error: Some(
                    "Bu kısayol başka bir uygulama tarafından kullanılıyor veya geçersiz."
                        .to_string(),
                ),
            })
        }
    }
}

#[cfg(not(desktop))]
#[tauri::command]
fn sync_global_shortcut(
    window: tauri::WebviewWindow,
    _accelerator: String,
) -> Result<ShortcutResponse, String> {
    ensure_main_window(&window)?;
    Ok(ShortcutResponse {
        ok: false,
        active_shortcut: String::new(),
        error: Some("Global kısayol yalnızca masaüstü sürümünde kullanılabilir.".to_string()),
    })
}

#[tauri::command]
fn set_reminder_action(
    window: tauri::WebviewWindow,
    task_id: String,
    action: String,
    app: AppHandle,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<QuickTaskResponse, String> {
    ensure_main_window(&window)?;
    let (task, updated_root) = {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        apply_reminder_action_to(&data_path.0, task_id.trim(), action.trim(), Utc::now())?
    };

    state.sync_from_data(&updated_root);
    let _ = app.emit("data:updated", DataUpdatedPayload { source: "scheduler" });
    Ok(QuickTaskResponse { task })
}

#[tauri::command]
fn get_notification_permission(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<NotificationPermissionResponse, String> {
    ensure_main_window(&window)?;
    let perm = app
        .notification()
        .permission_state()
        .map_err(|_| "Bildirim izni durumu okunamadı.".to_string())?;
    Ok(map_permission_state(perm))
}

#[tauri::command]
fn request_notification_permission(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<NotificationPermissionResponse, String> {
    ensure_main_window(&window)?;
    let perm = app
        .notification()
        .request_permission()
        .map_err(|_| "Bildirim izni istenemedi.".to_string())?;
    Ok(map_permission_state(perm))
}

#[tauri::command]
fn test_notification(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    delay_secs: Option<u64>,
) -> Result<NotificationResponse, String> {
    ensure_main_window(&window)?;
    let gen = state.test_notif_gen.fetch_add(1, Ordering::AcqRel) + 1;

    let mut perm = app
        .notification()
        .permission_state()
        .unwrap_or(PermissionState::Prompt);
    if perm != PermissionState::Granted {
        perm = app
            .notification()
            .request_permission()
            .unwrap_or(PermissionState::Denied);
    }
    if perm != PermissionState::Granted {
        return Ok(NotificationResponse {
            sent: false,
            error: Some(
                "Bildirim izni verilmedi. Cihaz bildirim ayarlarından izin verin.".to_string(),
            ),
        });
    }

    let delay = delay_secs.unwrap_or(0).min(60);
    if delay == 0 {
        return Ok(match send_app_notification(
            &app,
            "WillDo",
            "Bildirimler çalışıyor! Görev hatırlatmaları bu şekilde görünecek.",
        ) {
            Ok(()) => NotificationResponse {
                sent: true,
                error: None,
            },
            Err(err) => NotificationResponse {
                sent: false,
                error: Some(err),
            },
        });
    }

    let app_handle = app.clone();
    std::thread::Builder::new()
        .name("willdo-notif-test".to_string())
        .spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(delay));
            if app_handle
                .state::<AppState>()
                .test_notif_gen
                .load(Ordering::Acquire)
                != gen
            {
                return;
            }
            if let Ok(current_perm) = app_handle.notification().permission_state() {
                if current_perm != PermissionState::Granted {
                    let _ = app_handle.emit(
                        "notification:test-fired",
                        serde_json::json!({
                            "ok": false,
                            "delaySecs": delay,
                            "error": "Test bildirimi gönderilemedi. Cihaz bildirim izinlerini kontrol edin."
                        }),
                    );
                    return;
                }
            }
            match send_app_notification(
                &app_handle,
                "WillDo Test Bildirimi",
                "Gecikmeli bildirim testi başarılı!",
            ) {
                Ok(()) => {
                    let _ = app_handle.emit(
                        "notification:test-fired",
                        serde_json::json!({ "ok": true, "delaySecs": delay }),
                    );
                }
                Err(err) => {
                    let _ = app_handle.emit(
                        "notification:test-fired",
                        serde_json::json!({
                            "ok": false,
                            "delaySecs": delay,
                            "error": err
                        }),
                    );
                }
            }
        })
        .map_err(|_| "Gecikmeli test bildirimi başlatılamadı.".to_string())?;

    Ok(NotificationResponse {
        sent: true,
        error: None,
    })
}

#[cfg(desktop)]
#[tauri::command]
fn open_quick_add(app: AppHandle) {
    tray::open_quick_add_impl(&app);
}

#[cfg(not(desktop))]
#[tauri::command]
fn open_quick_add() {}

#[cfg(desktop)]
#[tauri::command]
fn hide_quick_add(app: AppHandle) {
    tray::hide_quick_add_impl(&app);
}

#[cfg(not(desktop))]
#[tauri::command]
fn hide_quick_add() {}

#[cfg(desktop)]
#[tauri::command]
fn show_main_window(
    window: tauri::WebviewWindow,
    section: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    tray::show_main_window_impl(&app, section.as_deref());
    Ok(())
}

#[cfg(not(desktop))]
#[tauri::command]
fn show_main_window(
    window: tauri::WebviewWindow,
    section: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    if section.as_deref() == Some("focus") {
        let _ = app.emit("nav:open-focus", serde_json::json!({}));
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadUpdateResponse {
    file_name: String,
    launched: bool,
    platform: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgressPayload {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
    percent: Option<u8>,
}

struct UpdateInFlightGuard<'a>(&'a std::sync::atomic::AtomicBool);

impl Drop for UpdateInFlightGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[tauri::command]
async fn check_for_updates(window: tauri::WebviewWindow) -> Result<UpdateCheckResponse, String> {
    ensure_main_window(&window)?;
    let current = env!("CARGO_PKG_VERSION");
    tauri::async_runtime::spawn_blocking(move || check_for_updates_blocking(current))
        .await
        .map_err(|_| "Güncelleme kontrolü çalıştırılamadı.".to_string())
}

#[tauri::command]
async fn download_and_install_update(
    window: tauri::WebviewWindow,
    asset_name: String,
    asset_url: String,
    checksum_url: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DownloadUpdateResponse, String> {
    ensure_main_window(&window)?;
    if state
        .update_in_progress
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("Güncelleme indirme işlemi zaten devam ediyor.".to_string());
    }
    let _in_flight = UpdateInFlightGuard(&state.update_in_progress);

    let updates_dir = app
        .path()
        .app_cache_dir()
        .map_err(|_| "Önbellek klasörü belirlenemedi.".to_string())?
        .join("updates");

    let current = env!("CARGO_PKG_VERSION");
    let app_for_progress = app.clone();
    let downloaded = tauri::async_runtime::spawn_blocking(move || {
        download_and_verify_update(
            current,
            &asset_name,
            &asset_url,
            &checksum_url,
            &updates_dir,
            |downloaded, total, stage| {
                let percent = total
                    .filter(|&t| t > 0)
                    .map(|t| (downloaded.saturating_mul(100) / t).min(100) as u8);
                let _ = app_for_progress.emit(
                    "update:progress",
                    UpdateProgressPayload {
                        stage,
                        downloaded,
                        total,
                        percent,
                    },
                );
            },
        )
    })
    .await
    .map_err(|_| "Güncelleme indirme işlemi çalıştırılamadı.".to_string())??;

    #[cfg(windows)]
    {
        match std::process::Command::new(&downloaded.file_path).spawn() {
            Ok(_) => Ok(DownloadUpdateResponse {
                file_name: downloaded.file_name,
                launched: true,
                platform: "windows",
                error: None,
            }),
            Err(_) => Ok(DownloadUpdateResponse {
                file_name: downloaded.file_name,
                launched: false,
                platform: "windows",
                error: Some(
                    "Kurulum dosyası otomatik başlatılamadı. Lütfen indirme bağlantısını kullanın."
                        .to_string(),
                ),
            }),
        }
    }

    #[cfg(target_os = "android")]
    {
        let _ = &downloaded.file_path;
        Ok(DownloadUpdateResponse {
            file_name: downloaded.file_name,
            launched: false,
            platform: "android",
            error: None,
        })
    }

    #[cfg(not(any(windows, target_os = "android")))]
    {
        let _ = &downloaded.file_path;
        Ok(DownloadUpdateResponse {
            file_name: downloaded.file_name,
            launched: false,
            platform: "other",
            error: None,
        })
    }
}

#[tauri::command]
fn open_release_page(
    window: tauri::WebviewWindow,
    url: Option<String>,
    app: AppHandle,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let trimmed = url.as_deref().map(str::trim).unwrap_or("");
    let target = if trimmed.is_empty() {
        REPO_RELEASES_URL
    } else {
        trimmed
    };
    if !is_allowed_release_url(target) {
        return Err("İzin verilmeyen bağlantı adresi.".to_string());
    }
    app.opener()
        .open_url(target, None::<&str>)
        .map_err(|_| "Bağlantı varsayılan tarayıcıda açılamadı.".to_string())
}

#[cfg(desktop)]
#[tauri::command]
fn set_always_on_top(
    window: tauri::WebviewWindow,
    state: State<'_, WindowStateManager>,
    enabled: bool,
) -> Result<bool, String> {
    ensure_main_window(&window)?;
    window
        .set_always_on_top(enabled)
        .map_err(|_| "Her zaman üstte ayarı güncellenemedi.".to_string())?;
    state.set_always_on_top(enabled)?;
    Ok(enabled)
}

#[cfg(not(desktop))]
#[tauri::command]
fn set_always_on_top(
    window: tauri::WebviewWindow,
    _enabled: bool,
) -> Result<bool, String> {
    ensure_main_window(&window)?;
    Ok(false)
}

#[tauri::command]
fn set_focus_quiet_active(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    active: bool,
) -> Result<bool, String> {
    ensure_main_window(&window)?;
    state.focus_quiet_active.store(active, Ordering::Relaxed);
    Ok(active)
}

#[cfg(desktop)]
#[tauri::command]
fn get_window_state(
    window: tauri::WebviewWindow,
    state: State<'_, WindowStateManager>,
) -> Result<WindowStateSummary, String> {
    ensure_main_window(&window)?;
    let maximized = window.is_maximized().unwrap_or(false);
    let always_on_top = state.always_on_top();
    Ok(WindowStateSummary {
        maximized,
        always_on_top,
    })
}

#[cfg(not(desktop))]
#[tauri::command]
fn get_window_state(window: tauri::WebviewWindow) -> Result<WindowStateSummary, String> {
    ensure_main_window(&window)?;
    Ok(WindowStateSummary {
        maximized: false,
        always_on_top: false,
    })
}

#[tauri::command]
fn sync_get_status(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<SyncStatus, String> {
    ensure_main_window(&window)?;
    let _guard = state
        .file_lock
        .lock()
        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
    let creds_path = sync_credentials_path_for(&data_path.0);
    match load_credentials(&creds_path)? {
        Some(creds) => Ok(SyncStatus::from_credentials(&creds)),
        None => Ok(SyncStatus::disconnected()),
    }
}

#[tauri::command]
fn sync_get_pairing_payload(
    window: tauri::WebviewWindow,
    data_path: State<'_, DataPath>,
    state: State<'_, AppState>,
) -> Result<PairingPayload, String> {
    ensure_main_window(&window)?;
    let _guard = state
        .file_lock
        .lock()
        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
    let creds_path = sync_credentials_path_for(&data_path.0);
    read_pairing_payload(&creds_path)
}

/// Inspects the remote GitHub account and existing secret Gist without saving credentials
/// or mutating local/remote data. `local_task_count` is the total task count in local storage
/// (including `local_sample_count` onboarding sample tasks with `t_sample_*` IDs).
#[tauri::command]
async fn sync_inspect_remote(
    window: tauri::WebviewWindow,
    token: String,
    gist_id: Option<String>,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<SyncInspectResponse, String> {
    ensure_main_window(&window)?;
    let valid_token = validate_token(&token)?;
    let requested_gist_id = match gist_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_gist_id(raw)?),
        None => None,
    };

    let data_file = data_path.0.clone();
    let (local_task_count, local_sample_count) = {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        let local_doc = load_data_from(&data_file)?
            .data
            .unwrap_or_else(default_v2_document);
        let tasks = local_doc
            .get("tasks")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let sample_count = tasks.iter().filter(|t| is_sample_task(t)).count();
        (tasks.len(), sample_count)
    };

    let (github_login, found_gist_id, remote_task_count, remote_list_count) =
        tauri::async_runtime::spawn_blocking(move || {
            let login = verify_github_user(&valid_token)?;
            let maybe_gist = match requested_gist_id {
                Some(id) => Some(id),
                None => find_existing_gist(&valid_token)?,
            };
            if let Some(gid) = maybe_gist {
                match fetch_gist(&valid_token, &gid, None)? {
                    FetchGistResult::Content { doc, .. } => {
                        let task_count = doc
                            .get("tasks")
                            .and_then(Value::as_array)
                            .map(Vec::len)
                            .unwrap_or(0);
                        let list_count = doc
                            .get("lists")
                            .and_then(Value::as_array)
                            .map(Vec::len)
                            .unwrap_or(0);
                        Ok((login, Some(gid), task_count, list_count))
                    }
                    FetchGistResult::NotModified => {
                        Err("Uzak Gist içeriği alınamadı. Lütfen tekrar deneyin.".to_string())
                    }
                }
            } else {
                Ok((login, None, 0, 0))
            }
        })
        .await
        .map_err(|_| "GitHub bağlantısı kontrol edilemedi.".to_string())??;

    Ok(SyncInspectResponse {
        github_login,
        has_remote_gist: found_gist_id.is_some(),
        gist_id: found_gist_id,
        remote_task_count,
        remote_list_count,
        local_task_count,
        local_sample_count,
    })
}

#[tauri::command]
async fn sync_connect(
    window: tauri::WebviewWindow,
    token: String,
    gist_id: Option<String>,
    strategy: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<SyncConnectResponse, String> {
    ensure_main_window(&window)?;
    let valid_token = validate_token(&token)?;
    let connect_strategy = SyncConnectStrategy::from_str_opt(strategy.as_deref())?;
    let requested_gist_id = match gist_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_gist_id(raw)?),
        None => None,
    };

    let data_file = data_path.0.clone();
    let creds_file = sync_credentials_path_for(&data_file);

    let local_snapshot = {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        load_data_from(&data_file)?
            .data
            .unwrap_or_else(default_v2_document)
    };

    enum ConnectRemoteResult {
        Existing {
            login: String,
            gist_id: String,
            remote_doc: Value,
            etag: Option<String>,
        },
        Created {
            login: String,
            gist_id: String,
            etag: Option<String>,
        },
    }

    let token_for_net = valid_token.clone();
    let local_for_create = local_snapshot.clone();
    let remote_res = tauri::async_runtime::spawn_blocking(move || {
        let login = verify_github_user(&token_for_net)?;
        let maybe_gist = match requested_gist_id {
            Some(id) => Some(id),
            None => find_existing_gist(&token_for_net)?,
        };
        if let Some(gid) = maybe_gist {
            match fetch_gist(&token_for_net, &gid, None)? {
                FetchGistResult::Content { doc, etag } => Ok(ConnectRemoteResult::Existing {
                    login,
                    gist_id: gid,
                    remote_doc: doc,
                    etag,
                }),
                FetchGistResult::NotModified => {
                    Err("Uzak Gist içeriği alınamadı. Lütfen tekrar deneyin.".to_string())
                }
            }
        } else {
            let (gid, etag) = create_secret_gist(&token_for_net, &local_for_create)?;
            Ok(ConnectRemoteResult::Created {
                login,
                gist_id: gid,
                etag,
            })
        }
    })
    .await
    .map_err(|_| "GitHub bağlantısı çalıştırılamadı.".to_string())??;

    let (login, final_gist_id, final_etag, final_data, summary, local_changed) = match remote_res {
        ConnectRemoteResult::Created {
            login,
            gist_id,
            etag,
        } => (
            login,
            gist_id,
            etag,
            local_snapshot,
            MergedSummary {
                pushed: true,
                ..Default::default()
            },
            false,
        ),
        ConnectRemoteResult::Existing {
            login,
            gist_id,
            remote_doc,
            mut etag,
        } => match connect_strategy {
            SyncConnectStrategy::MergeClean => {
                let now_ms = Utc::now().timestamp_millis();
                let (outcome, samples_stripped) = {
                    let _guard = state
                        .file_lock
                        .lock()
                        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
                    let latest_local = load_data_from(&data_file)?
                        .data
                        .unwrap_or_else(default_v2_document);
                    let cleaned_local = strip_sample_tasks(&latest_local);
                    let stripped = cleaned_local
                        .get("tasks")
                        .and_then(Value::as_array)
                        .map(Vec::len)
                        .unwrap_or(0)
                        != latest_local
                            .get("tasks")
                            .and_then(Value::as_array)
                            .map(Vec::len)
                            .unwrap_or(0);
                    let merged = merge_documents_detailed(&cleaned_local, &remote_doc, now_ms);
                    if merged.local_changed || stripped {
                        atomic_write_json_to(&data_file, &merged.doc)?;
                        state.sync_from_data(&merged.doc);
                    }
                    (merged, stripped)
                };

                if outcome.remote_changed {
                    let token_for_patch = valid_token.clone();
                    let gid_for_patch = gist_id.clone();
                    let doc_for_patch = outcome.doc.clone();
                    etag = tauri::async_runtime::spawn_blocking(move || {
                        update_secret_gist(&token_for_patch, &gid_for_patch, &doc_for_patch)
                    })
                    .await
                    .map_err(|_| "GitHub Gist güncellemesi çalıştırılamadı.".to_string())??;
                }

                (
                    login,
                    gist_id,
                    etag,
                    outcome.doc,
                    outcome.summary,
                    outcome.local_changed || samples_stripped,
                )
            }
            SyncConnectStrategy::ReplaceLocal => {
                let replaced = {
                    let _guard = state
                        .file_lock
                        .lock()
                        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
                    let latest_local = load_data_from(&data_file)?
                        .data
                        .unwrap_or_else(default_v2_document);
                    let doc = replace_local_with_remote(&latest_local, &remote_doc);
                    atomic_write_json_to(&data_file, &doc)?;
                    state.sync_from_data(&doc);
                    doc
                };
                let tasks_added = replaced
                    .get("tasks")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
                (
                    login,
                    gist_id,
                    etag,
                    replaced,
                    MergedSummary {
                        tasks_added,
                        pulled: true,
                        ..Default::default()
                    },
                    true,
                )
            }
            SyncConnectStrategy::ReplaceRemote => {
                let latest_local = {
                    let _guard = state
                        .file_lock
                        .lock()
                        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
                    load_data_from(&data_file)?
                        .data
                        .unwrap_or_else(default_v2_document)
                };
                let token_for_patch = valid_token.clone();
                let gid_for_patch = gist_id.clone();
                let doc_for_patch = latest_local.clone();
                etag = tauri::async_runtime::spawn_blocking(move || {
                    update_secret_gist(&token_for_patch, &gid_for_patch, &doc_for_patch)
                })
                .await
                .map_err(|_| "GitHub Gist güncellemesi çalıştırılamadı.".to_string())??;
                (
                    login,
                    gist_id,
                    etag,
                    latest_local,
                    MergedSummary {
                        pushed: true,
                        ..Default::default()
                    },
                    false,
                )
            }
        },
    };

    let creds = SyncCredentials {
        token: valid_token,
        gist_id: final_gist_id,
        github_login: login,
        last_sync_at: Some(Utc::now().to_rfc3339()),
        last_etag: final_etag,
        device_id: generate_device_id(),
    };
    {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        save_credentials(&creds_file, &creds)?;
    }

    if local_changed {
        let _ = app.emit("data:updated", DataUpdatedPayload { source: "sync" });
    }

    Ok(SyncConnectResponse {
        status: SyncStatus::from_credentials(&creds),
        data: final_data,
        merged_summary: summary,
    })
}

#[tauri::command]
async fn sync_now(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<SyncNowResponse, String> {
    ensure_main_window(&window)?;
    let data_file = data_path.0.clone();
    let creds_file = sync_credentials_path_for(&data_file);

    let (mut creds, local_snapshot) = {
        let _guard = state
            .file_lock
            .lock()
            .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
        let c = load_credentials(&creds_file)?
            .ok_or_else(|| "GitHub eşitleme bağlantısı bulunamadı. Önce bağlantı kurun.".to_string())?;
        let doc = load_data_from(&data_file)?
            .data
            .unwrap_or_else(default_v2_document);
        (c, doc)
    };

    let last_sync_ms = creds
        .last_sync_at
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp_millis());
    let local_has_changes = has_local_changes_since(&local_snapshot, last_sync_ms);

    let token_for_get = creds.token.clone();
    let gid_for_get = creds.gist_id.clone();
    let etag_for_get = creds.last_etag.clone();

    let fetched = tauri::async_runtime::spawn_blocking(move || {
        match fetch_gist(&token_for_get, &gid_for_get, etag_for_get.as_deref())? {
            FetchGistResult::NotModified => {
                if !local_has_changes {
                    Ok(FetchGistResult::NotModified)
                } else {
                    // Remote unchanged, but local has newer edits: fetch full body to merge safely before patching.
                    fetch_gist(&token_for_get, &gid_for_get, None)
                }
            }
            content => Ok(content),
        }
    })
    .await
    .map_err(|_| "GitHub eşitleme isteği çalıştırılamadı.".to_string())??;

    match fetched {
        FetchGistResult::NotModified => {
            creds.last_sync_at = Some(Utc::now().to_rfc3339());
            {
                let _guard = state
                    .file_lock
                    .lock()
                    .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
                save_credentials(&creds_file, &creds)?;
            }
            Ok(SyncNowResponse {
                status: SyncStatus::from_credentials(&creds),
                up_to_date: true,
                merged_summary: MergedSummary::default(),
                data: None,
            })
        }
        FetchGistResult::Content { doc: remote_doc, etag } => {
            let now_ms = Utc::now().timestamp_millis();
            let outcome = {
                let _guard = state
                    .file_lock
                    .lock()
                    .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
                let latest_local = load_data_from(&data_file)?
                    .data
                    .unwrap_or_else(default_v2_document);
                let merged = merge_documents_detailed(&latest_local, &remote_doc, now_ms);
                if merged.local_changed {
                    atomic_write_json_to(&data_file, &merged.doc)?;
                    state.sync_from_data(&merged.doc);
                }
                merged
            };

            let mut final_etag = etag;
            if outcome.remote_changed {
                let token_for_patch = creds.token.clone();
                let gid_for_patch = creds.gist_id.clone();
                let doc_for_patch = outcome.doc.clone();
                final_etag = tauri::async_runtime::spawn_blocking(move || {
                    update_secret_gist(&token_for_patch, &gid_for_patch, &doc_for_patch)
                })
                .await
                .map_err(|_| "GitHub Gist güncellemesi çalıştırılamadı.".to_string())??;
            }

            creds.last_sync_at = Some(Utc::now().to_rfc3339());
            creds.last_etag = final_etag;
            {
                let _guard = state
                    .file_lock
                    .lock()
                    .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
                save_credentials(&creds_file, &creds)?;
            }

            if outcome.local_changed {
                let _ = app.emit("data:updated", DataUpdatedPayload { source: "sync" });
            }

            let up_to_date = !outcome.local_changed && !outcome.remote_changed;
            Ok(SyncNowResponse {
                status: SyncStatus::from_credentials(&creds),
                up_to_date,
                merged_summary: outcome.summary,
                data: if outcome.local_changed {
                    Some(outcome.doc)
                } else {
                    None
                },
            })
        }
    }
}

#[tauri::command]
fn sync_disconnect(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    data_path: State<'_, DataPath>,
) -> Result<SyncStatus, String> {
    ensure_main_window(&window)?;
    let _guard = state
        .file_lock
        .lock()
        .map_err(|_| "Veri kilidine erişilemedi.".to_string())?;
    let creds_file = sync_credentials_path_for(&data_path.0);
    delete_credentials(&creds_file)?;
    Ok(SyncStatus::disconnected())
}

#[tauri::command]
fn open_token_creation_page(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    app.opener()
        .open_url(TOKEN_CREATION_URL, None::<&str>)
        .map_err(|_| "Token oluşturma sayfası varsayılan tarayıcıda açılamadı.".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = AppState::new();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // single-instance MUST be registered first
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
                if args.iter().any(|a| a == "--quick-add") {
                    tray::open_quick_add_impl(app);
                } else {
                    tray::show_main_window_impl(app, None);
                }
            }))
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, _shortcut, event| {
                        if event.state == ShortcutState::Pressed {
                            tray::toggle_quick_add_impl(app);
                        }
                    })
                    .build(),
            )
            .plugin(tauri_plugin_autostart::init(
                MacosLauncher::LaunchAgent,
                Some(vec!["--autostart"]),
            ))
            .plugin(tauri_plugin_dialog::init());
    }

    builder = builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .manage(app_state);

    #[cfg(desktop)]
    {
        builder = builder.on_window_event(|window, event| match event {
            WindowEvent::Resized(size) => {
                if window.label() == "main" {
                    if let Some(ws) = window.try_state::<WindowStateManager>() {
                        let maximized = window.is_maximized().unwrap_or(false);
                        let minimized = window.is_minimized().unwrap_or(false);
                        ws.record_resize(size.width, size.height, maximized, minimized);
                    }
                }
            }
            WindowEvent::Moved(pos) => {
                if window.label() == "main" {
                    if let Some(ws) = window.try_state::<WindowStateManager>() {
                        let maximized = window.is_maximized().unwrap_or(false);
                        let minimized = window.is_minimized().unwrap_or(false);
                        ws.record_move(pos.x, pos.y, maximized, minimized);
                    }
                }
            }
            WindowEvent::CloseRequested { api, .. } => match window.label() {
                "main" => {
                    if let Some(ws) = window.try_state::<WindowStateManager>() {
                        let _ = ws.flush_now();
                    }
                    let state = window.state::<AppState>();
                    if state.minimize_to_tray.load(Ordering::Relaxed) {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                "quick-add" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                _ => {}
            },
            _ => {}
        });
    }

    builder
        .setup(|app| {
            let fallback_dir = app.path().app_data_dir().ok();
            let resolved_path = resolve_data_file(fallback_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::NotFound, e))?;

            #[cfg(desktop)]
            let mut desired_shortcut = DEFAULT_GLOBAL_SHORTCUT.to_string();
            if let Ok(loaded) = load_data_from(&resolved_path) {
                if let Some(ref data) = loaded.data {
                    let state = app.state::<AppState>();
                    state.sync_from_data(data);
                    #[cfg(desktop)]
                    if let Some(saved_sc) = AppState::read_saved_shortcut(data) {
                        desired_shortcut = saved_sc;
                    }
                }
            }

            #[cfg(desktop)]
            {
                // Reconcile global shortcut on startup
                let gs = app.global_shortcut();
                let active = if gs.register(desired_shortcut.as_str()).is_ok() {
                    desired_shortcut
                } else if desired_shortcut != DEFAULT_GLOBAL_SHORTCUT
                    && gs.register(DEFAULT_GLOBAL_SHORTCUT).is_ok()
                {
                    DEFAULT_GLOBAL_SHORTCUT.to_string()
                } else {
                    String::new()
                };
                if let Ok(mut guard) = app.state::<AppState>().active_shortcut.lock() {
                    *guard = active;
                }

                // Restore persisted main window bounds / maximized / alwaysOnTop
                let ws_path = window_state_path_for(&resolved_path);
                let initial_ws = if let Some(main_win) = app.get_webview_window("main") {
                    restore_window_state(&main_win, &ws_path)
                } else {
                    window_state::WindowState::default()
                };
                app.manage(WindowStateManager::new(ws_path, initial_ws));

                // Create hidden quick-add window programmatically (desktop-only)
                if app.get_webview_window("quick-add").is_none() {
                    let _ = tauri::WebviewWindowBuilder::new(
                        app,
                        "quick-add",
                        tauri::WebviewUrl::App("quick-add.html".into()),
                    )
                    .title("Hızlı Görev Ekle")
                    .inner_size(460.0, 188.0)
                    .resizable(false)
                    .decorations(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .center()
                    .visible(false)
                    .build();
                }

                // Hide main window on boot if launched via --autostart and minimizeToTray is true
                let launched_autostart = std::env::args().any(|a| a == "--autostart");
                let minimize_to_tray = app
                    .state::<AppState>()
                    .minimize_to_tray
                    .load(Ordering::Relaxed);
                if launched_autostart && minimize_to_tray {
                    if let Some(main_win) = app.get_webview_window("main") {
                        let _ = main_win.hide();
                    }
                }

                // Initialize system tray
                tray::setup_tray(app.handle())
                    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            }

            #[cfg(target_os = "android")]
            {
                let channel = Channel::builder(ANDROID_REMINDER_CHANNEL_ID, "Görev Hatırlatmaları")
                    .description("Zamanlanmış görev hatırlatmaları ve erteleme uyarıları")
                    .importance(Importance::High)
                    .visibility(Visibility::Private)
                    .sound("willdo_chime")
                    .vibration(true)
                    .lights(true)
                    .light_color("#007AFF")
                    .build();
                let _ = app.notification().create_channel(channel);
            }

            // Register resolved path and spawn 30s reminder scheduler
            app.manage(DataPath(resolved_path.clone()));
            scheduler::spawn_scheduler(app.handle().clone(), resolved_path);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_data,
            save_data,
            add_quick_task,
            get_data_path,
            get_platform_info,
            export_data_dialog,
            import_data_dialog,
            sync_autostart,
            sync_global_shortcut,
            set_reminder_action,
            get_notification_permission,
            request_notification_permission,
            test_notification,
            open_quick_add,
            hide_quick_add,
            show_main_window,
            check_for_updates,
            download_and_install_update,
            open_release_page,
            set_always_on_top,
            set_focus_quiet_active,
            get_window_state,
            sync_get_status,
            sync_get_pairing_payload,
            sync_inspect_remote,
            sync_connect,
            sync_now,
            sync_disconnect,
            open_token_creation_page,
        ])
        .run(tauri::generate_context!())
        .expect("WillDo uygulaması başlatılırken hata oluştu");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scheduler::is_reminder_due;
    use crate::schema::{
        default_v2_document, normalize_tags, validate_data_payload, MAX_DATA_BYTES,
    };
    use crate::storage::{
        add_quick_task_to, apply_reminder_action_to, atomic_write_json_to, backup_path_for,
        load_data_from,
    };
    use chrono::{DateTime, Duration, NaiveDate, NaiveTime, TimeZone};
    use std::fs;
    use uuid::Uuid;

    fn temp_data_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("willdo_test_{}_{}", name, Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir.join("data.json")
    }

    fn cleanup_temp(path: &PathBuf) {
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn atomic_write_roundtrip_and_backup_creation() {
        let path = temp_data_path("roundtrip");
        let bak = backup_path_for(&path);

        let mut doc1 = default_v2_document();
        doc1["onboarding"]["userName"] = Value::from("İlk");
        atomic_write_json_to(&path, &doc1).unwrap();
        assert!(path.exists());
        assert!(!bak.exists());

        let mut doc2 = doc1.clone();
        doc2["onboarding"]["userName"] = Value::from("İkinci");
        atomic_write_json_to(&path, &doc2).unwrap();
        assert!(bak.exists());

        let loaded = load_data_from(&path).unwrap();
        assert!(loaded.exists);
        assert!(!loaded.recovered_from_backup);
        assert_eq!(loaded.data.unwrap()["onboarding"]["userName"], "İkinci");

        let bak_json: Value = serde_json::from_str(&fs::read_to_string(&bak).unwrap()).unwrap();
        assert_eq!(bak_json["onboarding"]["userName"], "İlk");

        cleanup_temp(&path);
    }

    #[test]
    fn load_data_recovers_from_backup_when_primary_corrupted() {
        let path = temp_data_path("recovery");
        let mut doc = default_v2_document();
        doc["onboarding"]["userName"] = Value::from("Kurtarıldı");
        atomic_write_json_to(&path, &doc).unwrap();
        atomic_write_json_to(&path, &doc).unwrap(); // ensures .bak exists

        // Corrupt primary file
        fs::write(&path, "{broken json!!!").unwrap();

        let res = load_data_from(&path).unwrap();
        assert!(res.exists);
        assert!(res.recovered_from_backup);
        assert_eq!(res.data.unwrap()["onboarding"]["userName"], "Kurtarıldı");

        cleanup_temp(&path);
    }

    #[test]
    fn rejects_invalid_schema_version_and_oversized_payload() {
        let path = temp_data_path("reject");

        let bad_ver = serde_json::json!({ "schemaVersion": 99, "tasks": [] });
        assert!(validate_data_payload(&bad_ver).is_err());
        assert!(atomic_write_json_to(&path, &bad_ver).is_err());

        let bad_root = serde_json::json!(["not", "an", "object"]);
        assert!(validate_data_payload(&bad_root).is_err());

        let big_str = "a".repeat(MAX_DATA_BYTES + 128);
        let huge_doc = serde_json::json!({
            "schemaVersion": 2,
            "tasks": [{ "id": "t1", "title": big_str }]
        });
        assert!(atomic_write_json_to(&path, &huge_doc).is_err());

        cleanup_temp(&path);
    }

    #[test]
    fn add_quick_task_preserves_existing_tasks_and_settings() {
        let path = temp_data_path("quick_add");
        let mut doc = default_v2_document();
        doc["settings"]["pomodoroMinutes"] = Value::from(40);
        doc["tasks"] = serde_json::json!([
            {
                "id": "existing_1",
                "title": "Mevcut görev",
                "listId": "personal",
                "order": 0,
                "completed": false
            }
        ]);
        atomic_write_json_to(&path, &doc).unwrap();

        let (created, _) = add_quick_task_to(
            &path,
            QuickTaskInput {
                title: "  Yeni hızlı görev  ".to_string(),
                list_id: Some("personal".to_string()),
                due: Some("2026-12-30".to_string()),
                due_time: Some("14:30".to_string()),
                tags: Some(vec!["#İş".to_string(), "iş".to_string(), "Plan".to_string()]),
                priority: None,
                recurrence: None,
                estimate_min: None,
            },
        )
        .unwrap();

        assert_eq!(created["title"], "Yeni hızlı görev");
        assert_eq!(created["order"], 10);
        assert_eq!(created["due"], "2026-12-30");
        assert_eq!(created["dueTime"], "14:30");

        let reloaded = load_data_from(&path).unwrap().data.unwrap();
        assert_eq!(reloaded["settings"]["pomodoroMinutes"], 40);
        let tasks = reloaded["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0]["id"], "existing_1");
        assert_eq!(tasks[1]["title"], "Yeni hızlı görev");

        cleanup_temp(&path);
    }

    #[test]
    fn set_reminder_action_handles_snooze15_snooze60_and_complete() {
        let path = temp_data_path("reminder_action");
        let mut doc = default_v2_document();
        doc["tasks"] = serde_json::json!([
            {
                "id": "t_rem",
                "title": "İlaç",
                "due": "2026-12-29",
                "dueTime": "10:00",
                "snoozedUntil": null,
                "notifiedAt": "2026-12-29T07:00:00+00:00",
                "completed": false,
                "completedAt": null
            }
        ]);
        atomic_write_json_to(&path, &doc).unwrap();

        let base = Utc.with_ymd_and_hms(2026, 12, 29, 10, 0, 0).unwrap();

        let (t15, _) = apply_reminder_action_to(&path, "t_rem", "snooze15", base).unwrap();
        assert!(t15["notifiedAt"].is_null());
        let s15 = DateTime::parse_from_rfc3339(t15["snoozedUntil"].as_str().unwrap())
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(s15, base + Duration::minutes(15));

        let (t60, _) = apply_reminder_action_to(&path, "t_rem", "snooze60", base).unwrap();
        let s60 = DateTime::parse_from_rfc3339(t60["snoozedUntil"].as_str().unwrap())
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(s60, base + Duration::minutes(60));

        let (done, _) = apply_reminder_action_to(&path, "t_rem", "complete", base).unwrap();
        assert_eq!(done["completed"], true);
        assert!(done["snoozedUntil"].is_null());
        assert!(done["completedAt"].as_str().is_some());

        cleanup_temp(&path);
    }

    #[test]
    fn is_reminder_due_covers_all_cases() {
        let now_utc = Utc.with_ymd_and_hms(2026, 12, 29, 10, 0, 0).unwrap();
        let now_local = NaiveDate::from_ymd_opt(2026, 12, 29)
            .unwrap()
            .and_time(NaiveTime::from_hms_opt(13, 0, 0).unwrap());

        // 1. No dueTime -> skipped
        let no_time = serde_json::json!({
            "id": "t1", "title": "Tarihsiz saat", "due": "2026-12-29", "dueTime": "",
            "completed": false, "snoozedUntil": null, "notifiedAt": null
        });
        assert!(is_reminder_due(&no_time, now_utc, now_local).is_none());

        // 2. Past dueTime -> triggers
        let past_due = serde_json::json!({
            "id": "t2", "title": "Gecikmiş", "due": "2026-12-29", "dueTime": "12:30",
            "completed": false, "snoozedUntil": null, "notifiedAt": null
        });
        assert_eq!(
            is_reminder_due(&past_due, now_utc, now_local).unwrap().task_id,
            "t2"
        );

        // 3. Already notifiedAt -> skipped
        let notified = serde_json::json!({
            "id": "t3", "title": "Bildirildi", "due": "2026-12-29", "dueTime": "12:30",
            "completed": false, "snoozedUntil": null, "notifiedAt": "2026-12-29T09:30:00Z"
        });
        assert!(is_reminder_due(&notified, now_utc, now_local).is_none());

        // 4. Snoozed in future -> skipped
        let snooze_future = serde_json::json!({
            "id": "t4", "title": "Ertelendi", "due": "2026-12-29", "dueTime": "12:00",
            "completed": false, "snoozedUntil": (now_utc + Duration::minutes(10)).to_rfc3339(),
            "notifiedAt": null
        });
        assert!(is_reminder_due(&snooze_future, now_utc, now_local).is_none());

        // 5. Snoozed in past -> triggers
        let snooze_past = serde_json::json!({
            "id": "t5", "title": "Erteleme bitti", "due": "2026-12-29", "dueTime": "12:00",
            "completed": false, "snoozedUntil": (now_utc - Duration::minutes(1)).to_rfc3339(),
            "notifiedAt": null
        });
        assert_eq!(
            is_reminder_due(&snooze_past, now_utc, now_local).unwrap().task_id,
            "t5"
        );

        // 6. Completed -> skipped
        let completed = serde_json::json!({
            "id": "t6", "title": "Tamamlandı", "due": "2026-12-29", "dueTime": "10:00",
            "completed": true, "snoozedUntil": null, "notifiedAt": null
        });
        assert!(is_reminder_due(&completed, now_utc, now_local).is_none());
    }

    #[test]
    fn normalize_tags_handles_unicode_dedupe_and_limits() {
        let input: Vec<String> = (0..15).map(|i| format!("#Etiket_{i}")).collect();
        let tags = normalize_tags(Some(input));
        assert_eq!(tags.len(), 12);
        assert_eq!(tags[0], "etiket_0");

        let long_tag = normalize_tags(Some(vec![format!("#{}", "ş".repeat(40))]));
        assert_eq!(long_tag[0].chars().count(), 32);

        // Turkish casing & punctuation stripping
        let turkish = normalize_tags(Some(vec![
            "#IŞIK".to_string(),
            "#İŞ".to_string(),
            "#Işık!".to_string(),
            "#plan@2026_a-b!".to_string(),
            "#!!!".to_string(),
        ]));
        assert_eq!(turkish, vec!["ışık", "iş", "plan2026_a-b"]);
    }

    #[test]
    fn validate_data_payload_enforces_required_schema_version_colors_ranges_and_tasks() {
        // Missing schemaVersion must be rejected on strict save validation
        let missing_ver = serde_json::json!({ "tasks": [], "lists": [] });
        assert!(validate_data_payload(&missing_ver).is_err());

        // Invalid list color (unknown string and non-string/missing)
        let bad_color_str = serde_json::json!({
            "schemaVersion": 2,
            "lists": [{ "id": "l1", "name": "Liste", "color": "purple" }]
        });
        assert!(validate_data_payload(&bad_color_str).is_err());

        let bad_color_type = serde_json::json!({
            "schemaVersion": 2,
            "lists": [{ "id": "l1", "name": "Liste", "color": 123 }]
        });
        assert!(validate_data_payload(&bad_color_type).is_err());

        let missing_color = serde_json::json!({
            "schemaVersion": 2,
            "lists": [{ "id": "l1", "name": "Liste" }]
        });
        assert!(validate_data_payload(&missing_color).is_err());

        // Out-of-range and wrong-type pomodoroMinutes / breakMinutes
        for bad_pom in [
            serde_json::json!(4),
            serde_json::json!(91),
            serde_json::json!("25"),
            serde_json::json!(25.5),
            serde_json::json!(null),
        ] {
            let doc = serde_json::json!({
                "schemaVersion": 2,
                "settings": { "pomodoroMinutes": bad_pom }
            });
            assert!(validate_data_payload(&doc).is_err());
        }
        for bad_brk in [
            serde_json::json!(0),
            serde_json::json!(31),
            serde_json::json!("5"),
        ] {
            let doc = serde_json::json!({
                "schemaVersion": 2,
                "settings": { "breakMinutes": bad_brk }
            });
            assert!(validate_data_payload(&doc).is_err());
        }

        // Collection size caps
        let too_many_lists: Vec<Value> = (0..201)
            .map(|i| serde_json::json!({ "id": format!("l{i}"), "name": "L", "color": "accent" }))
            .collect();
        assert!(validate_data_payload(&serde_json::json!({
            "schemaVersion": 2,
            "lists": too_many_lists
        }))
        .is_err());

        // Invalid per-task fields
        let bad_task_cases = vec![
            serde_json::json!({ "id": "", "title": "Geçerli" }),
            serde_json::json!({ "id": "t1", "title": "   " }),
            serde_json::json!({ "id": "t1", "title": "a".repeat(301) }),
            serde_json::json!({ "id": "t1", "title": "Ok", "due": "2026-13-40" }),
            serde_json::json!({ "id": "t1", "title": "Ok", "dueTime": "25:00" }),
            serde_json::json!({ "id": "t1", "title": "Ok", "priority": "urgent" }),
            serde_json::json!({ "id": "t1", "title": "Ok", "recurrence": "yearly" }),
            serde_json::json!({ "id": "t1", "title": "Ok", "tags": (0..13).map(|i| format!("t{i}")).collect::<Vec<_>>() }),
            serde_json::json!({ "id": "t1", "title": "Ok", "tags": ["a".repeat(33)] }),
        ];
        for task in bad_task_cases {
            let doc = serde_json::json!({
                "schemaVersion": 2,
                "tasks": [task]
            });
            assert!(validate_data_payload(&doc).is_err());
        }

        // v1 envelope without schemaVersion is allowed for migration, then normalized & passes strict validation
        let raw_v1 = serde_json::json!({
            "lists": [{ "id": "l1", "name": "Eski", "color": "bad-color" }],
            "tasks": [{ "id": "t1", "title": "  Görev  ", "tags": ["#IŞIK"] }]
        });
        assert!(crate::schema::validate_import_envelope(&raw_v1).is_ok());
        let (mut migrated, did_migrate) = ensure_v2_defaults(raw_v1);
        assert!(did_migrate);
        normalize_data_fields(&mut migrated);
        assert!(validate_data_payload(&migrated).is_ok());
        assert_eq!(migrated["tasks"][0]["tags"], serde_json::json!(["ışık"]));
    }

    #[test]
    fn reminder_complete_spawns_recurring_clone_with_reset_subtasks() {
        let path = temp_data_path("recurring_clone");
        let mut doc = default_v2_document();
        doc["tasks"] = serde_json::json!([
            {
                "id": "t_daily",
                "title": "Günlük rutin",
                "notes": "Önemli",
                "due": "2026-12-29",
                "dueTime": "09:00",
                "snoozedUntil": null,
                "notifiedAt": "2026-12-29T06:00:00+00:00",
                "priority": "high",
                "flagged": true,
                "listId": "personal",
                "completed": false,
                "completedAt": null,
                "recurrence": "daily",
                "tags": ["rutin"],
                "order": 20,
                "subtasks": [
                    { "id": "st_1", "title": "Adım 1", "done": true },
                    { "id": "st_2", "title": "Adım 2", "done": false }
                ],
                "createdAt": 1000
            },
            {
                "id": "t_monthly",
                "title": "Aylık fatura",
                "notes": "",
                "due": "2026-01-31",
                "dueTime": "10:00",
                "snoozedUntil": null,
                "notifiedAt": null,
                "priority": "medium",
                "flagged": false,
                "listId": "personal",
                "completed": false,
                "completedAt": null,
                "recurrence": "monthly",
                "tags": [],
                "order": 30,
                "subtasks": [{ "id": "st_m1", "title": "Öde", "done": true }],
                "createdAt": 2000
            }
        ]);
        atomic_write_json_to(&path, &doc).unwrap();

        let base_daily = Utc.with_ymd_and_hms(2026, 12, 29, 12, 0, 0).unwrap();
        let (done_daily, root_after_daily) =
            apply_reminder_action_to(&path, "t_daily", "complete", base_daily).unwrap();
        assert_eq!(done_daily["completed"], true);
        let tasks = root_after_daily["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 3);
        let daily_clone = &tasks[2];
        assert_ne!(daily_clone["id"], "t_daily");
        assert!(daily_clone["id"].as_str().unwrap().starts_with("t_"));
        assert_eq!(daily_clone["due"], "2026-12-30");
        assert_eq!(daily_clone["dueTime"], "09:00");
        assert_eq!(daily_clone["completed"], false);
        assert!(daily_clone["completedAt"].is_null());
        assert!(daily_clone["notifiedAt"].is_null());
        assert!(daily_clone["snoozedUntil"].is_null());
        assert_eq!(daily_clone["order"], 20);
        assert_eq!(daily_clone["createdAt"], base_daily.timestamp_millis());
        let clone_subs = daily_clone["subtasks"].as_array().unwrap();
        assert_eq!(clone_subs.len(), 2);
        assert!(clone_subs.iter().all(|s| s["done"] == false));
        // Original completed task keeps its subtask done state
        assert_eq!(tasks[0]["subtasks"][0]["done"], true);

        // Calling complete again on already-completed task must NOT create another clone
        let (_, root_repeat) =
            apply_reminder_action_to(&path, "t_daily", "complete", base_daily).unwrap();
        assert_eq!(root_repeat["tasks"].as_array().unwrap().len(), 3);

        // Monthly Jan 31 -> Feb 28 (non-leap year 2026)
        let base_monthly = Utc.with_ymd_and_hms(2026, 1, 31, 12, 0, 0).unwrap();
        let (_, root_after_monthly) =
            apply_reminder_action_to(&path, "t_monthly", "complete", base_monthly).unwrap();
        let tasks_m = root_after_monthly["tasks"].as_array().unwrap();
        assert_eq!(tasks_m.len(), 4);
        assert_eq!(tasks_m[3]["due"], "2026-02-28");
        assert_eq!(tasks_m[3]["subtasks"][0]["done"], false);

        // Verify leap-year clamping & weekdays directly via compute_next_due
        assert_eq!(
            crate::storage::compute_next_due(
                "2024-01-31",
                "monthly",
                NaiveDate::from_ymd_opt(2024, 1, 31).unwrap()
            ),
            Some(NaiveDate::from_ymd_opt(2024, 2, 29).unwrap())
        );
        // Friday 2026-12-25 -> Monday 2026-12-28
        assert_eq!(
            crate::storage::compute_next_due(
                "2026-12-25",
                "weekdays",
                NaiveDate::from_ymd_opt(2026, 12, 25).unwrap()
            ),
            Some(NaiveDate::from_ymd_opt(2026, 12, 28).unwrap())
        );

        cleanup_temp(&path);
    }

    #[test]
    fn compare_semver_handles_prefixes_prerelease_and_invalid_strings() {
        use crate::updater::compare_semver;

        assert!(compare_semver("0.1.0", "v0.1.1"));
        assert!(compare_semver("0.1.0", "V0.2.0"));
        assert!(compare_semver("0.1.0", "1.0.0"));
        assert!(compare_semver("0.1.0", "v0.1.1-beta.1"));
        assert!(compare_semver("0.1.0-alpha", "0.1.1"));

        assert!(!compare_semver("0.1.0", "v0.1.0"));
        assert!(!compare_semver("0.1.0", "0.1.0"));
        assert!(!compare_semver("0.1.0", "v0.0.9"));
        assert!(!compare_semver("0.1.0", "v0.1.0-rc.1"));

        assert!(!compare_semver("0.1.0", "invalid"));
        assert!(!compare_semver("0.1.0", "v0.1"));
        assert!(!compare_semver("0.1.0", "v0.1.2.3"));
        assert!(!compare_semver("bad", "v0.2.0"));
        assert!(!compare_semver("", ""));
    }

    #[test]
    fn is_allowed_release_url_blocks_spoofed_prefixes_and_schemes() {
        use crate::updater::is_allowed_release_url;

        assert!(is_allowed_release_url("https://github.com/CenkerSipahi/WillDo"));
        assert!(is_allowed_release_url("https://github.com/CenkerSipahi/WillDo/releases"));
        assert!(is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases/tag/v0.2.0"
        ));

        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo.evil.com"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo-fake/releases"
        ));
        assert!(!is_allowed_release_url(
            "http://github.com/CenkerSipahi/WillDo/releases"
        ));
        assert!(!is_allowed_release_url("javascript:alert(1)"));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases?x=1 2"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases\n"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo@evil.com/releases"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo\\evil"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases/../other"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/./releases"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases/%2e%2e/other"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases?return_to=https://evil.com"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases#fragment"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/CenkerSipahi/WillDo/releases/sürüm"
        ));
        assert!(!is_allowed_release_url(""));
    }

    #[test]
    fn window_state_roundtrip_and_clamp_recovers_offscreen_windows() {
        use crate::window_state::{
            clamp_window_rect, load_window_state_from, save_window_state_to,
            window_state_path_for, MonitorRect, WindowState, MIN_HEIGHT, MIN_WIDTH,
        };

        let data_path = temp_data_path("win_state");
        let ws_path = window_state_path_for(&data_path);
        assert_eq!(ws_path.file_name().unwrap(), "window-state.json");

        let state = WindowState {
            width: 1080,
            height: 720,
            x: 120,
            y: 80,
            maximized: true,
            always_on_top: true,
        };
        save_window_state_to(&ws_path, &state).unwrap();
        let loaded = load_window_state_from(&ws_path).unwrap();
        assert_eq!(loaded, state);

        // Verify camelCase JSON shape
        let raw_json: Value = serde_json::from_str(&fs::read_to_string(&ws_path).unwrap()).unwrap();
        assert_eq!(raw_json["alwaysOnTop"], true);
        assert_eq!(raw_json["maximized"], true);

        let primary = MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let secondary = MonitorRect {
            x: 1920,
            y: 0,
            width: 1280,
            height: 720,
        };

        // Completely off-screen window gets pulled back onto primary monitor
        let offscreen = WindowState {
            width: 900,
            height: 600,
            x: 5000,
            y: -2000,
            maximized: false,
            always_on_top: false,
        };
        let recovered = clamp_window_rect(&offscreen, &[primary]);
        assert!(recovered.x >= 0 && recovered.x + recovered.width as i32 <= 1920);
        assert!(recovered.y >= 0 && recovered.y + recovered.height as i32 <= 1080);

        // Too-small window enforces minimum 420x560
        let tiny = WindowState {
            width: 100,
            height: 200,
            x: 50,
            y: 50,
            maximized: false,
            always_on_top: true,
        };
        let clamped_tiny = clamp_window_rect(&tiny, &[primary]);
        assert_eq!(clamped_tiny.width, MIN_WIDTH);
        assert_eq!(clamped_tiny.height, MIN_HEIGHT);
        assert!(clamped_tiny.always_on_top);

        // Window on secondary monitor stays on secondary monitor
        let on_second = WindowState {
            width: 1400,
            height: 800,
            x: 2000,
            y: 100,
            maximized: false,
            always_on_top: false,
        };
        let clamped_second = clamp_window_rect(&on_second, &[primary, secondary]);
        assert_eq!(clamped_second.width, 1280);
        assert_eq!(clamped_second.height, 720);
        assert_eq!(clamped_second.x, 1920);
        assert_eq!(clamped_second.y, 0);

        cleanup_temp(&data_path);
    }

    #[test]
    fn add_quick_task_accepts_priority_and_recurrence_and_validates() {
        let path = temp_data_path("quick_add_ext");
        atomic_write_json_to(&path, &default_v2_document()).unwrap();

        let (task, _) = add_quick_task_to(
            &path,
            QuickTaskInput {
                title: "Haftalık toplantı".to_string(),
                list_id: Some("work".to_string()),
                due: Some("2026-12-30".to_string()),
                due_time: Some("09:30".to_string()),
                tags: Some(vec!["ekip".to_string()]),
                priority: Some("high".to_string()),
                recurrence: Some("weekly".to_string()),
                estimate_min: None,
            },
        )
        .unwrap();
        assert_eq!(task["priority"], "high");
        assert_eq!(task["recurrence"], "weekly");

        // Invalid priority rejected
        assert!(add_quick_task_to(
            &path,
            QuickTaskInput {
                title: "Hatalı".to_string(),
                list_id: None,
                due: None,
                due_time: None,
                tags: None,
                priority: Some("urgent".to_string()),
                recurrence: None,
                estimate_min: None,
            },
        )
        .is_err());

        // Invalid recurrence rejected
        assert!(add_quick_task_to(
            &path,
            QuickTaskInput {
                title: "Hatalı".to_string(),
                list_id: None,
                due: None,
                due_time: None,
                tags: None,
                priority: None,
                recurrence: Some("yearly".to_string()),
                estimate_min: None,
            },
        )
        .is_err());

        // Default checkUpdatesOnStartup present and strict bool validated
        let doc = default_v2_document();
        assert_eq!(doc["settings"]["checkUpdatesOnStartup"], true);
        let bad_doc = serde_json::json!({
            "schemaVersion": 2,
            "settings": { "checkUpdatesOnStartup": "yes" }
        });
        assert!(validate_data_payload(&bad_doc).is_err());

        let v2_without_flag = serde_json::json!({
            "schemaVersion": 2,
            "settings": { "pomodoroMinutes": 25 }
        });
        let (filled, did_migrate) = ensure_v2_defaults(v2_without_flag);
        assert!(!did_migrate);
        assert_eq!(filled["settings"]["checkUpdatesOnStartup"], true);

        cleanup_temp(&path);
    }

    #[test]
    fn extended_settings_defaults_and_strict_validation() {
        let doc = default_v2_document();
        assert_eq!(doc["settings"]["skin"], "apple-hig");
        assert_eq!(doc["settings"]["density"], "comfortable");
        assert_eq!(doc["settings"]["dailyCapacityMin"], 360);
        assert_eq!(doc["settings"]["focusQuietMode"], true);
        assert_eq!(doc["settings"]["focusProfile"], "25-5");
        assert_eq!(doc["templates"], serde_json::json!([]));
        assert!(validate_data_payload(&doc).is_ok());

        // Partial v2 doc gets all new defaults without setting migrated_from_v1
        let partial_v2 = serde_json::json!({
            "schemaVersion": 2,
            "settings": { "pomodoroMinutes": 25 }
        });
        let (filled, did_migrate) = ensure_v2_defaults(partial_v2);
        assert!(!did_migrate);
        assert_eq!(filled["settings"]["skin"], "apple-hig");
        assert_eq!(filled["settings"]["density"], "comfortable");
        assert_eq!(filled["settings"]["dailyCapacityMin"], 360);
        assert_eq!(filled["settings"]["focusQuietMode"], true);
        assert_eq!(filled["settings"]["focusProfile"], "25-5");
        assert_eq!(filled["templates"], serde_json::json!([]));
        assert!(validate_data_payload(&filled).is_ok());

        // Valid allowlisted values pass
        for skin in ["apple-hig", "windows-fluent", "paper-ink"] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "skin": skin }
            }))
            .is_ok());
        }
        for density in ["comfortable", "compact"] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "density": density }
            }))
            .is_ok());
        }
        for profile in ["25-5", "50-10", "15-3", "custom"] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "focusProfile": profile }
            }))
            .is_ok());
        }
        for cap in [30, 360, 960] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "dailyCapacityMin": cap }
            }))
            .is_ok());
        }
        for qm in [true, false] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "focusQuietMode": qm }
            }))
            .is_ok());
        }

        // Invalid values rejected
        for bad_skin in [serde_json::json!("material"), serde_json::json!(123), serde_json::json!(null)] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "skin": bad_skin }
            }))
            .is_err());
        }
        for bad_density in [serde_json::json!("spacious"), serde_json::json!(false)] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "density": bad_density }
            }))
            .is_err());
        }
        for bad_cap in [
            serde_json::json!(29),
            serde_json::json!(961),
            serde_json::json!(-60),
            serde_json::json!(120.5),
            serde_json::json!("360"),
            serde_json::json!(null),
        ] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "dailyCapacityMin": bad_cap }
            }))
            .is_err());
        }
        for bad_qm in [serde_json::json!("true"), serde_json::json!(1), serde_json::json!(null)] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "focusQuietMode": bad_qm }
            }))
            .is_err());
        }
        for bad_profile in [serde_json::json!("45-15"), serde_json::json!(25), serde_json::json!(null)] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "focusProfile": bad_profile }
            }))
            .is_err());
        }
    }

    #[test]
    fn estimate_min_validation_and_add_quick_task_roundtrip() {
        // Valid task estimateMin values
        for valid in [serde_json::json!(null), serde_json::json!(1), serde_json::json!(45), serde_json::json!(1440)] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "tasks": [{ "id": "t1", "title": "Görev", "estimateMin": valid }]
            }))
            .is_ok());
        }
        // Invalid task estimateMin values
        for invalid in [
            serde_json::json!(0),
            serde_json::json!(1441),
            serde_json::json!(-10),
            serde_json::json!(15.5),
            serde_json::json!("30"),
            serde_json::json!(true),
        ] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "tasks": [{ "id": "t1", "title": "Görev", "estimateMin": invalid }]
            }))
            .is_err());
        }

        let path = temp_data_path("quick_add_estimate");
        atomic_write_json_to(&path, &default_v2_document()).unwrap();

        let (with_est, _) = add_quick_task_to(
            &path,
            QuickTaskInput {
                title: "Derin çalışma".to_string(),
                list_id: None,
                due: None,
                due_time: None,
                tags: None,
                priority: None,
                recurrence: None,
                estimate_min: Some(90),
            },
        )
        .unwrap();
        assert_eq!(with_est["estimateMin"], 90);

        let (without_est, _) = add_quick_task_to(
            &path,
            QuickTaskInput {
                title: "Hızlı not".to_string(),
                list_id: None,
                due: None,
                due_time: None,
                tags: None,
                priority: None,
                recurrence: None,
                estimate_min: None,
            },
        )
        .unwrap();
        assert!(without_est.get("estimateMin").unwrap().is_null());

        for bad_est in [Some(0), Some(1441)] {
            assert!(add_quick_task_to(
                &path,
                QuickTaskInput {
                    title: "Hatalı süre".to_string(),
                    list_id: None,
                    due: None,
                    due_time: None,
                    tags: None,
                    priority: None,
                    recurrence: None,
                    estimate_min: bad_est,
                },
            )
            .is_err());
        }

        let reloaded = load_data_from(&path).unwrap().data.unwrap();
        assert_eq!(reloaded["tasks"][0]["estimateMin"], 90);
        assert!(reloaded["tasks"][1]["estimateMin"].is_null());

        cleanup_temp(&path);
    }

    #[test]
    fn templates_validation_and_cap_enforcement() {
        let valid_templates = serde_json::json!({
            "schemaVersion": 2,
            "templates": [
                {
                    "id": "tpl_1",
                    "name": "Haftalık Kontrol",
                    "title": "Raporları gözden geçir",
                    "priority": "high",
                    "recurrence": "weekly",
                    "estimateMin": 60,
                    "tags": ["rapor", "ekip"],
                    "subtasks": ["Verileri topla", { "title": "Özet çıkar", "done": false }]
                },
                {
                    "id": "tpl_2",
                    "name": "Minimal",
                    "title": "Kısa görev"
                }
            ]
        });
        assert!(validate_data_payload(&valid_templates).is_ok());

        // Exactly 100 templates passes
        let exactly_100: Vec<Value> = (0..100)
            .map(|i| serde_json::json!({ "id": format!("tpl_{i}"), "name": format!("Şablon {i}"), "title": "Başlık" }))
            .collect();
        assert!(validate_data_payload(&serde_json::json!({
            "schemaVersion": 2,
            "templates": exactly_100
        }))
        .is_ok());

        // 101 templates rejected in both strict validation and import envelope
        let over_cap: Vec<Value> = (0..101)
            .map(|i| serde_json::json!({ "id": format!("tpl_{i}"), "name": format!("Şablon {i}"), "title": "Başlık" }))
            .collect();
        let over_cap_doc = serde_json::json!({
            "schemaVersion": 2,
            "templates": over_cap
        });
        assert!(validate_data_payload(&over_cap_doc).is_err());
        assert!(crate::schema::validate_import_envelope(&over_cap_doc).is_err());

        // Malformed templates rejected
        let bad_cases = vec![
            serde_json::json!("not-an-object"),
            serde_json::json!({ "id": "", "name": "Ad", "title": "Başlık" }),
            serde_json::json!({ "id": "tpl_x", "name": "   ", "title": "Başlık" }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "" }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "a".repeat(301) }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "Başlık", "priority": "urgent" }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "Başlık", "recurrence": "yearly" }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "Başlık", "estimateMin": 0 }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "Başlık", "tags": ["a".repeat(33)] }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "Başlık", "subtasks": "nope" }),
            serde_json::json!({ "id": "tpl_x", "name": "Ad", "title": "Başlık", "subtasks": [123] }),
        ];
        for tpl in bad_cases {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "templates": [tpl]
            }))
            .is_err());
        }
    }

    #[test]
    fn focus_quiet_mode_defers_reminders_and_resumes_cleanly() {
        use crate::scheduler::{collect_and_mark_due_reminders, should_defer_for_focus_quiet};

        assert!(should_defer_for_focus_quiet(true, true));
        assert!(!should_defer_for_focus_quiet(true, false));
        assert!(!should_defer_for_focus_quiet(false, true));
        assert!(!should_defer_for_focus_quiet(false, false));

        // AppState syncs focus_quiet_mode from settings without clobbering focus_quiet_active
        let state = AppState::new();
        assert!(!state.focus_quiet_active.load(Ordering::Relaxed));
        assert!(state.focus_quiet_mode.load(Ordering::Relaxed));

        state.focus_quiet_active.store(true, Ordering::Relaxed);
        state.sync_from_data(&serde_json::json!({
            "settings": { "focusQuietMode": false }
        }));
        assert!(state.focus_quiet_active.load(Ordering::Relaxed));
        assert!(!state.focus_quiet_mode.load(Ordering::Relaxed));
        assert!(!should_defer_for_focus_quiet(
            state.focus_quiet_active.load(Ordering::Relaxed),
            state.focus_quiet_mode.load(Ordering::Relaxed),
        ));

        state.sync_from_data(&serde_json::json!({
            "settings": { "focusQuietMode": true }
        }));
        assert!(should_defer_for_focus_quiet(
            state.focus_quiet_active.load(Ordering::Relaxed),
            state.focus_quiet_mode.load(Ordering::Relaxed),
        ));

        // Deferred task stays un-notified until quiet mode stops, then fires on next tick
        let path = temp_data_path("quiet_defer");
        let mut doc = default_v2_document();
        doc["tasks"] = serde_json::json!([
            {
                "id": "t_quiet",
                "title": "Toplantı",
                "due": "2026-12-29",
                "dueTime": "12:00",
                "snoozedUntil": null,
                "notifiedAt": null,
                "completed": false
            }
        ]);
        atomic_write_json_to(&path, &doc).unwrap();

        let now_utc = Utc.with_ymd_and_hms(2026, 12, 29, 10, 0, 0).unwrap();
        let now_local = NaiveDate::from_ymd_opt(2026, 12, 29)
            .unwrap()
            .and_time(NaiveTime::from_hms_opt(12, 30, 0).unwrap());

        // While deferred, scheduler skips collect_and_mark_due_reminders -> task remains un-notified
        if !should_defer_for_focus_quiet(true, true) {
            let _ = collect_and_mark_due_reminders(&path, now_utc, now_local);
        }
        let still_pending = load_data_from(&path).unwrap().data.unwrap();
        assert!(still_pending["tasks"][0]["notifiedAt"].is_null());

        // Once focus ends/pauses or enters break, next tick collects & marks it notified
        assert!(!should_defer_for_focus_quiet(false, true));
        let due = collect_and_mark_due_reminders(&path, now_utc, now_local);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].task_id, "t_quiet");
        let after_resume = load_data_from(&path).unwrap().data.unwrap();
        assert!(after_resume["tasks"][0]["notifiedAt"].as_str().is_some());

        cleanup_temp(&path);
    }

    #[test]
    fn schema_sync_fields_validation_and_defaults() {
        let doc = default_v2_document();
        assert_eq!(doc["settingsUpdatedAt"], 0);
        assert_eq!(
            doc["tombstones"],
            serde_json::json!({ "tasks": {}, "lists": {}, "templates": {} })
        );
        assert!(validate_data_payload(&doc).is_ok());

        // Valid updatedAt / settingsUpdatedAt / tombstones
        let valid = serde_json::json!({
            "schemaVersion": 2,
            "settingsUpdatedAt": 1700000000000i64,
            "lists": [{ "id": "l1", "name": "L", "color": "accent", "updatedAt": 100 }],
            "tasks": [{ "id": "t1", "title": "G", "updatedAt": 0 }],
            "templates": [{ "id": "tpl1", "name": "N", "title": "T", "updatedAt": 500 }],
            "tombstones": {
                "tasks": { "t_old": 12345 },
                "lists": {},
                "templates": { "tpl_old": 0 }
            }
        });
        assert!(validate_data_payload(&valid).is_ok());

        // Invalid timestamps / unknown buckets / negative values rejected
        let bad_cases = vec![
            serde_json::json!({ "schemaVersion": 2, "settingsUpdatedAt": -1 }),
            serde_json::json!({ "schemaVersion": 2, "settingsUpdatedAt": "100" }),
            serde_json::json!({ "schemaVersion": 2, "tasks": [{ "id": "t1", "title": "G", "updatedAt": -5 }] }),
            serde_json::json!({ "schemaVersion": 2, "lists": [{ "id": "l1", "name": "L", "color": "accent", "updatedAt": 1.5 }] }),
            serde_json::json!({ "schemaVersion": 2, "templates": [{ "id": "tpl1", "name": "N", "title": "T", "updatedAt": false }] }),
            serde_json::json!({ "schemaVersion": 2, "tombstones": { "unknown": {} } }),
            serde_json::json!({ "schemaVersion": 2, "tombstones": { "tasks": { "": 1 } } }),
            serde_json::json!({ "schemaVersion": 2, "tombstones": { "tasks": { "t1": -1 } } }),
            serde_json::json!({ "schemaVersion": 2, "tombstones": "bad" }),
        ];
        for bad in bad_cases {
            assert!(validate_data_payload(&bad).is_err(), "expected error for {bad}");
        }

        // Tombstone bucket cap (> MAX_TOMBSTONES = 5000) rejected
        let mut huge_bucket = serde_json::Map::new();
        for i in 0..=crate::schema::MAX_TOMBSTONES {
            huge_bucket.insert(format!("t_{i}"), Value::from(100));
        }
        let over_cap = serde_json::json!({
            "schemaVersion": 2,
            "tombstones": { "tasks": Value::Object(huge_bucket) }
        });
        assert!(validate_data_payload(&over_cap).is_err());

        // Legacy v2 doc without sync fields gets defaults cleanly without migration flag
        let legacy_v2 = serde_json::json!({
            "schemaVersion": 2,
            "settings": { "pomodoroMinutes": 25 }
        });
        let (filled, migrated) = ensure_v2_defaults(legacy_v2);
        assert!(!migrated);
        assert_eq!(filled["settingsUpdatedAt"], 0);
        assert_eq!(
            filled["tombstones"],
            serde_json::json!({ "tasks": {}, "lists": {}, "templates": {} })
        );
    }

    #[test]
    fn sync_interval_mode_and_extended_task_fields_validation() {
        let doc = default_v2_document();
        assert_eq!(doc["settings"]["syncIntervalMode"], "balanced");
        assert!(validate_data_payload(&doc).is_ok());

        // ensure_v2_defaults fills syncIntervalMode and new task fields without migrating flag
        let partial_v2 = serde_json::json!({
            "schemaVersion": 2,
            "settings": { "pomodoroMinutes": 25 },
            "tasks": [{ "id": "t_old", "title": "Eski görev" }]
        });
        let (filled, migrated) = ensure_v2_defaults(partial_v2);
        assert!(!migrated);
        assert_eq!(filled["settings"]["syncIntervalMode"], "balanced");
        assert!(filled["tasks"][0]["dependsOn"].is_null());
        assert_eq!(filled["tasks"][0]["bucket"], "active");
        assert!(filled["tasks"][0]["timeBlock"].is_null());
        assert_eq!(filled["tasks"][0]["streakCount"], 0);
        assert!(filled["tasks"][0]["lastStreakDate"].is_null());
        assert!(validate_data_payload(&filled).is_ok());

        // syncIntervalMode allowlist
        for valid_mode in ["balanced", "fast", "manual"] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "syncIntervalMode": valid_mode }
            }))
            .is_ok());
        }
        for bad_mode in [
            serde_json::json!("realtime"),
            serde_json::json!(60),
            serde_json::json!(null),
        ] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "syncIntervalMode": bad_mode }
            }))
            .is_err());
        }

        // Valid extended task fields
        let valid_task = serde_json::json!({
            "schemaVersion": 2,
            "tasks": [{
                "id": "t_ext",
                "title": "Uzun görev",
                "dependsOn": "t_other",
                "bucket": "fridge",
                "timeBlock": { "startMin": 0, "durationMin": 15 },
                "streakCount": 100_000,
                "lastStreakDate": "2026-12-29"
            }, {
                "id": "t_ext_max",
                "title": "Maks blok",
                "dependsOn": null,
                "bucket": "active",
                "timeBlock": { "startMin": 1410, "durationMin": 480 },
                "streakCount": 0,
                "lastStreakDate": null
            }]
        });
        assert!(validate_data_payload(&valid_task).is_ok());

        // Invalid extended task fields (including self-dependency and timeBlock bounds)
        let bad_tasks = vec![
            serde_json::json!({ "id": "t_self", "title": "X", "dependsOn": "t_self" }),
            serde_json::json!({ "id": "t_self_ws", "title": "X", "dependsOn": " t_self_ws " }),
            serde_json::json!({ "id": "t_empty_dep", "title": "X", "dependsOn": "   " }),
            serde_json::json!({ "id": "t_num_dep", "title": "X", "dependsOn": 42 }),
            serde_json::json!({ "id": "t_bad_bucket", "title": "X", "bucket": "archive" }),
            serde_json::json!({ "id": "t_null_bucket", "title": "X", "bucket": null }),
            serde_json::json!({ "id": "t_tb_str", "title": "X", "timeBlock": "09:00" }),
            serde_json::json!({ "id": "t_tb_start_hi", "title": "X", "timeBlock": { "startMin": 1411, "durationMin": 30 } }),
            serde_json::json!({ "id": "t_tb_start_neg", "title": "X", "timeBlock": { "startMin": -1, "durationMin": 30 } }),
            serde_json::json!({ "id": "t_tb_dur_lo", "title": "X", "timeBlock": { "startMin": 60, "durationMin": 14 } }),
            serde_json::json!({ "id": "t_tb_dur_hi", "title": "X", "timeBlock": { "startMin": 60, "durationMin": 481 } }),
            serde_json::json!({ "id": "t_tb_missing", "title": "X", "timeBlock": { "startMin": 60 } }),
            serde_json::json!({ "id": "t_streak_neg", "title": "X", "streakCount": -1 }),
            serde_json::json!({ "id": "t_streak_hi", "title": "X", "streakCount": 100_001 }),
            serde_json::json!({ "id": "t_streak_str", "title": "X", "streakCount": "3" }),
            serde_json::json!({ "id": "t_date_empty", "title": "X", "lastStreakDate": "" }),
            serde_json::json!({ "id": "t_date_bad", "title": "X", "lastStreakDate": "2026-02-30" }),
            serde_json::json!({ "id": "t_date_num", "title": "X", "lastStreakDate": 20261229 }),
        ];
        for bad_task in bad_tasks {
            assert!(
                validate_data_payload(&serde_json::json!({
                    "schemaVersion": 2,
                    "tasks": [bad_task]
                }))
                .is_err(),
                "expected error for task {bad_task}"
            );
        }
    }

    #[test]
    fn quick_task_defaults_and_recurring_streak_and_clone_behavior() {
        use chrono::Local;

        let path = temp_data_path("streak_clone");
        atomic_write_json_to(&path, &default_v2_document()).unwrap();

        let (qt, _) = add_quick_task_to(
            &path,
            QuickTaskInput {
                title: "Yeni v0.1.3 görev".to_string(),
                list_id: None,
                due: None,
                due_time: None,
                tags: None,
                priority: None,
                recurrence: None,
                estimate_min: None,
            },
        )
        .unwrap();
        assert!(qt["dependsOn"].is_null());
        assert_eq!(qt["bucket"], "active");
        assert!(qt["timeBlock"].is_null());
        assert_eq!(qt["streakCount"], 0);
        assert!(qt["lastStreakDate"].is_null());

        let base = Utc.with_ymd_and_hms(2026, 12, 29, 10, 0, 0).unwrap();
        let today_iso = base
            .with_timezone(&Local)
            .date_naive()
            .format("%Y-%m-%d")
            .to_string();

        let mut doc = default_v2_document();
        doc["tasks"] = serde_json::json!([
            {
                "id": "t_rec_streak",
                "title": "Günlük okuma",
                "due": today_iso,
                "dueTime": "09:00",
                "completed": false,
                "recurrence": "daily",
                "dependsOn": "t_blocker",
                "bucket": "fridge",
                "timeBlock": { "startMin": 540, "durationMin": 45 },
                "streakCount": 4,
                "lastStreakDate": "2026-12-28"
            },
            {
                "id": "t_rec_same_day",
                "title": "Aynı gün tekrar",
                "due": today_iso,
                "dueTime": "11:00",
                "completed": false,
                "recurrence": "daily",
                "dependsOn": null,
                "bucket": "active",
                "timeBlock": null,
                "streakCount": 5,
                "lastStreakDate": today_iso
            }
        ]);
        atomic_write_json_to(&path, &doc).unwrap();

        let (done_task, root_after) =
            apply_reminder_action_to(&path, "t_rec_streak", "complete", base).unwrap();
        assert_eq!(done_task["streakCount"], 5);
        assert_eq!(done_task["lastStreakDate"], today_iso);

        let tasks = root_after["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 3);
        let clone = &tasks[2];
        assert_eq!(clone["streakCount"], 5);
        assert_eq!(clone["lastStreakDate"], today_iso);
        assert_eq!(clone["bucket"], "fridge");
        assert_eq!(
            clone["timeBlock"],
            serde_json::json!({ "startMin": 540, "durationMin": 45 })
        );
        assert!(clone["dependsOn"].is_null());

        // Same-day completion must NOT double-increment streakCount
        let (done_same_day, root_after_same) =
            apply_reminder_action_to(&path, "t_rec_same_day", "complete", base).unwrap();
        assert_eq!(done_same_day["streakCount"], 5);
        assert_eq!(done_same_day["lastStreakDate"], today_iso);
        let clone_same = &root_after_same["tasks"].as_array().unwrap()[3];
        assert_eq!(clone_same["streakCount"], 5);
        assert_eq!(clone_same["lastStreakDate"], today_iso);

        cleanup_temp(&path);
    }

    #[test]
    fn theme_mode_defaults_normalization_and_validation() {
        let doc = default_v2_document();
        assert_eq!(doc["settings"]["themeMode"], "system");
        assert!(validate_data_payload(&doc).is_ok());

        for mode in ["system", "light", "dark"] {
            assert!(validate_data_payload(&serde_json::json!({
                "schemaVersion": 2,
                "settings": { "themeMode": mode }
            }))
            .is_ok());
        }

        for bad in [
            serde_json::json!("sepia"),
            serde_json::json!(""),
            serde_json::json!(123),
            serde_json::json!(true),
            serde_json::json!(null),
        ] {
            assert!(
                validate_data_payload(&serde_json::json!({
                    "schemaVersion": 2,
                    "settings": { "themeMode": bad }
                }))
                .is_err(),
                "expected error for themeMode {bad}"
            );
        }

        // ensure_v2_defaults fills missing, invalid, and non-string themeMode with "system"
        for case in [
            serde_json::json!({ "schemaVersion": 2, "settings": {} }),
            serde_json::json!({ "schemaVersion": 2, "settings": { "themeMode": "invalid" } }),
            serde_json::json!({ "schemaVersion": 2, "settings": { "themeMode": 42 } }),
        ] {
            let (filled, migrated) = ensure_v2_defaults(case);
            assert!(!migrated);
            assert_eq!(filled["settings"]["themeMode"], "system");
            assert!(validate_data_payload(&filled).is_ok());
        }

        // Existing valid value is preserved
        let (kept, _) = ensure_v2_defaults(serde_json::json!({
            "schemaVersion": 2,
            "settings": { "themeMode": "dark" }
        }));
        assert_eq!(kept["settings"]["themeMode"], "dark");
    }
}
