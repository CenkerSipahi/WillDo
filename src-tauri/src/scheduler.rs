use crate::schema::AppState;
use crate::storage::{atomic_write_json_to, load_data_from};
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

const CHECK_INTERVAL_SECS: u64 = 30;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DueReminder {
    pub task_id: String,
    pub title: String,
    pub due: String,
    pub due_time: String,
}

#[derive(Debug, Clone, Serialize)]
struct DataUpdatedPayload {
    source: &'static str,
}

fn parse_rfc3339_utc(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

/// Pure, deterministic reminder eligibility check used by the 30s background loop and unit tests.
pub fn is_reminder_due(
    task: &Value,
    now_utc: DateTime<Utc>,
    now_local: NaiveDateTime,
) -> Option<DueReminder> {
    if task.get("completed").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    if task.get("bucket").and_then(Value::as_str) == Some("fridge") {
        return None;
    }

    let task_id = task.get("id").and_then(Value::as_str)?.trim();
    if task_id.is_empty() {
        return None;
    }

    let title = task
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Görev")
        .trim()
        .to_string();
    let due = task
        .get("due")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let due_time = task
        .get("dueTime")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    let notified_at = task
        .get("notifiedAt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    // Priority 1: explicit snooze timestamp
    if let Some(snooze_str) = task
        .get("snoozedUntil")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let snoozed_at = parse_rfc3339_utc(snooze_str)?;
        if now_utc < snoozed_at {
            return None;
        }
        if let Some(notif_str) = notified_at {
            if let Some(notif_dt) = parse_rfc3339_utc(notif_str) {
                if notif_dt >= snoozed_at {
                    return None;
                }
            }
        }
        return Some(DueReminder {
            task_id: task_id.to_string(),
            title,
            due,
            due_time,
        });
    }

    // Priority 2: scheduled local due date + dueTime (never notify when dueTime is empty)
    if due.is_empty() || due_time.is_empty() {
        return None;
    }
    if notified_at.is_some() {
        return None;
    }

    let date = NaiveDate::parse_from_str(&due, "%Y-%m-%d").ok()?;
    let time = NaiveTime::parse_from_str(&due_time, "%H:%M").ok()?;
    let scheduled_local = date.and_time(time);

    if now_local >= scheduled_local {
        return Some(DueReminder {
            task_id: task_id.to_string(),
            title,
            due,
            due_time,
        });
    }

    None
}

/// Returns true when focus quiet mode should defer reminders instead of notifying or marking `notifiedAt`.
pub fn should_defer_for_focus_quiet(focus_quiet_active: bool, focus_quiet_mode: bool) -> bool {
    focus_quiet_active && focus_quiet_mode
}

/// Scans `data.json`, atomically marks due tasks as notified (`notifiedAt` + clear `snoozedUntil`),
/// and returns reminders to dispatch outside the file lock.
pub fn collect_and_mark_due_reminders(
    data_path: &PathBuf,
    now_utc: DateTime<Utc>,
    now_local: NaiveDateTime,
) -> Vec<DueReminder> {
    let Ok(res) = load_data_from(data_path) else {
        return Vec::new();
    };
    let Some(mut root) = res.data else {
        return Vec::new();
    };

    let enabled = root
        .get("settings")
        .and_then(|s| s.get("notificationsEnabled"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if !enabled {
        return Vec::new();
    }

    let mut due_list = Vec::new();
    let now_iso = now_utc.to_rfc3339();

    if let Some(tasks) = root.get_mut("tasks").and_then(Value::as_array_mut) {
        for task in tasks.iter_mut() {
            if let Some(reminder) = is_reminder_due(task, now_utc, now_local) {
                if let Some(obj) = task.as_object_mut() {
                    obj.insert("notifiedAt".to_string(), Value::from(now_iso.clone()));
                    obj.insert("snoozedUntil".to_string(), Value::Null);
                }
                due_list.push(reminder);
            }
        }
    }

    if !due_list.is_empty() && atomic_write_json_to(data_path, &root).is_err() {
        return Vec::new();
    }

    due_list
}

/// Starts the dedicated 30s background reminder thread (unaffected by hidden WebView2 throttling).
pub fn spawn_scheduler(app: AppHandle, data_path: PathBuf) {
    let _ = thread::Builder::new()
        .name("willdo-scheduler".to_string())
        .spawn(move || loop {
            thread::sleep(Duration::from_secs(CHECK_INTERVAL_SECS));

            let state = app.state::<AppState>();
            if !state.notifications_enabled.load(Ordering::Relaxed) {
                continue;
            }
            if should_defer_for_focus_quiet(
                state.focus_quiet_active.load(Ordering::Relaxed),
                state.focus_quiet_mode.load(Ordering::Relaxed),
            ) {
                continue;
            }

            let due_items = {
                let Ok(_guard) = state.file_lock.lock() else {
                    continue;
                };
                let now_utc = Utc::now();
                let now_local = Local::now().naive_local();
                collect_and_mark_due_reminders(&data_path, now_utc, now_local)
            };

            if due_items.is_empty() {
                continue;
            }

            for item in &due_items {
                let body = if item.due_time.is_empty() {
                    item.title.clone()
                } else {
                    format!("{} ({})", item.title, item.due_time)
                };

                let _ = app
                    .notification()
                    .builder()
                    .title("WillDo Hatırlatma")
                    .body(body)
                    .show();

                // Guaranteed in-app fallback snooze/complete banner event
                let _ = app.emit("reminder:due", item);
            }

            let _ = app.emit("data:updated", DataUpdatedPayload { source: "scheduler" });
        });
}

#[cfg(test)]
mod tests {
    use super::is_reminder_due;
    use chrono::{NaiveDate, NaiveTime, TimeZone, Utc};
    use serde_json::json;

    #[test]
    fn fridge_bucket_tasks_never_trigger_reminders() {
        let now_utc = Utc.with_ymd_and_hms(2026, 12, 29, 10, 0, 0).unwrap();
        let now_local = NaiveDate::from_ymd_opt(2026, 12, 29)
            .unwrap()
            .and_time(NaiveTime::from_hms_opt(13, 0, 0).unwrap());

        let fridge_past_due = json!({
            "id": "t_fridge_due",
            "title": "Bekleyen görev",
            "bucket": "fridge",
            "due": "2026-12-29",
            "dueTime": "12:30",
            "completed": false,
            "snoozedUntil": null,
            "notifiedAt": null
        });
        assert!(is_reminder_due(&fridge_past_due, now_utc, now_local).is_none());

        let fridge_past_snooze = json!({
            "id": "t_fridge_snooze",
            "title": "Ertelenmiş bekleyen görev",
            "bucket": "fridge",
            "due": "2026-12-29",
            "dueTime": "12:00",
            "completed": false,
            "snoozedUntil": "2026-12-29T09:59:00Z",
            "notifiedAt": null
        });
        assert!(is_reminder_due(&fridge_past_snooze, now_utc, now_local).is_none());

        let active_past_due = json!({
            "id": "t_active_due",
            "title": "Aktif görev",
            "bucket": "active",
            "due": "2026-12-29",
            "dueTime": "12:30",
            "completed": false,
            "snoozedUntil": null,
            "notifiedAt": null
        });
        assert_eq!(
            is_reminder_due(&active_past_due, now_utc, now_local)
                .unwrap()
                .task_id,
            "t_active_due"
        );
    }
}
