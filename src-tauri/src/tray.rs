use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray.png");

pub fn show_main_window_impl(app: &AppHandle, section: Option<&str>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    if section == Some("focus") {
        let _ = app.emit("nav:open-focus", serde_json::json!({}));
    }
}

pub fn open_quick_add_impl(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("quick-add") {
        let _ = win.center();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("quick-add:focus-input", serde_json::json!({}));
    }
}

pub fn hide_quick_add_impl(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("quick-add") {
        let _ = win.hide();
    }
}

pub fn toggle_quick_add_impl(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("quick-add") {
        let visible = win.is_visible().unwrap_or(false);
        if visible {
            let _ = win.hide();
        } else {
            let _ = win.center();
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("quick-add:focus-input", serde_json::json!({}));
        }
    }
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let icon = Image::from_bytes(TRAY_ICON_BYTES)
        .map_err(|_| "Tepsi simgesi yüklenemedi.".to_string())?;

    let open_item = MenuItem::with_id(app, "open", "Aç", true, None::<&str>)
        .map_err(|_| "Tepsi menüsü oluşturulamadı.".to_string())?;
    let quick_add_item =
        MenuItem::with_id(app, "quick_add", "Hızlı Görev Ekle", true, None::<&str>)
            .map_err(|_| "Tepsi menüsü oluşturulamadı.".to_string())?;
    let focus_item = MenuItem::with_id(app, "focus", "Odak Sayacı", true, None::<&str>)
        .map_err(|_| "Tepsi menüsü oluşturulamadı.".to_string())?;
    let sep = PredefinedMenuItem::separator(app)
        .map_err(|_| "Tepsi menüsü oluşturulamadı.".to_string())?;
    let quit_item = MenuItem::with_id(app, "quit", "Çıkış", true, None::<&str>)
        .map_err(|_| "Tepsi menüsü oluşturulamadı.".to_string())?;

    let menu = Menu::with_items(app, &[&open_item, &quick_add_item, &focus_item, &sep, &quit_item])
        .map_err(|_| "Tepsi menüsü oluşturulamadı.".to_string())?;

    TrayIconBuilder::with_id("willdo-tray")
        .icon(icon)
        .tooltip("WillDo — Görevler")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main_window_impl(app, None),
            "quick_add" => open_quick_add_impl(app),
            "focus" => show_main_window_impl(app, Some("focus")),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window_impl(tray.app_handle(), None);
            }
        })
        .build(app)
        .map_err(|_| "Sistem tepsisi başlatılamadı.".to_string())?;

    Ok(())
}
