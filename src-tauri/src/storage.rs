use crate::schema::{
    default_v2_document, is_valid_due_date, is_valid_due_time, normalize_tags, truncate_chars,
    validate_data_payload, validate_estimate_min_opt, ALLOWED_PRIORITIES, ALLOWED_RECURRENCES,
    MAX_DATA_BYTES, MAX_STREAK_COUNT, MAX_TITLE_CHARS,
};
#[cfg(desktop)]
use crate::schema::validate_import_envelope;
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, Utc, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::thread;
use uuid::Uuid;

const RENAME_RETRIES: usize = 2;
const RENAME_RETRY_DELAY_MS: u64 = 50;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadDataResponse {
    pub exists: bool,
    pub data: Option<Value>,
    pub recovered_from_backup: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickTaskInput {
    pub title: String,
    pub list_id: Option<String>,
    pub due: Option<String>,
    pub due_time: Option<String>,
    pub tags: Option<Vec<String>>,
    pub priority: Option<String>,
    pub recurrence: Option<String>,
    pub estimate_min: Option<u64>,
}

/// Resolves fixed `%APPDATA%\WillDo\data.json` on Windows so changing the bundle
/// identifier never orphans user data. Falls back to `app_data_fallback` if needed.
pub fn resolve_data_file(app_data_fallback: Option<PathBuf>) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let base = PathBuf::from(appdata);
        if !base.as_os_str().is_empty() {
            return Ok(base.join("WillDo").join("data.json"));
        }
    }

    if let Some(dir) = app_data_fallback {
        return Ok(dir.join("data.json"));
    }

    Err("Uygulama veri dizini belirlenemedi.".to_string())
}

pub fn backup_path_for(data_path: &Path) -> PathBuf {
    let mut name = data_path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_else(|| "data.json".into());
    name.push(".bak");
    data_path.with_file_name(name)
}

fn temp_path_for(data_path: &Path) -> PathBuf {
    let mut name = data_path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_else(|| "data.json".into());
    name.push(".tmp");
    data_path.with_file_name(name)
}

/// Validates and parses a JSON file, enforcing size limit and strict root schema rules.
pub fn read_validated_json_file(path: &Path) -> Result<Value, String> {
    let value = read_json_with_size_limit(path)?;
    validate_data_payload(&value)?;
    Ok(value)
}

/// Validates and parses a raw import JSON file (allowing missing `schemaVersion` so v1->v2 migration can run).
#[cfg(desktop)]
pub fn read_import_json_file(path: &Path) -> Result<Value, String> {
    let value = read_json_with_size_limit(path)?;
    validate_import_envelope(&value)?;
    Ok(value)
}

fn read_json_with_size_limit(path: &Path) -> Result<Value, String> {
    let meta = fs::metadata(path).map_err(|_| "Dosya okunamadı.".to_string())?;
    if meta.len() as usize > MAX_DATA_BYTES {
        return Err("Dosya boyutu 10 MiB sınırını aşıyor.".to_string());
    }
    let raw = fs::read_to_string(path).map_err(|_| "Dosya içeriği okunamadı.".to_string())?;
    if raw.len() > MAX_DATA_BYTES {
        return Err("Dosya boyutu 10 MiB sınırını aşıyor.".to_string());
    }
    serde_json::from_str(&raw).map_err(|_| "Dosya geçerli bir JSON biçiminde değil.".to_string())
}

/// Atomically writes validated JSON data to `path`:
/// 1. Validates size `<= 10 MiB` and schema constraints.
/// 2. Writes `data.json.tmp` and calls `sync_all()`.
/// 3. Copies existing valid `data.json` to `data.json.bak`.
/// 4. Renames `data.json.tmp` -> `data.json` with 2 retries (50 ms) for Windows locks.
pub fn atomic_write_json_to(path: &Path, value: &Value) -> Result<String, String> {
    validate_data_payload(value)?;

    let serialized = serde_json::to_string_pretty(value)
        .map_err(|_| "Veri JSON biçimine dönüştürülemedi.".to_string())?;
    if serialized.len() > MAX_DATA_BYTES {
        return Err("Kaydedilecek veri 10 MiB sınırını aşıyor.".to_string());
    }

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Veri klasörü oluşturulamadı.".to_string())?;
    }

    let tmp_path = temp_path_for(path);
    let bak_path = backup_path_for(path);

    // 1. Write temp file and fsync
    {
        let mut file = File::create(&tmp_path)
            .map_err(|_| "Geçici veri dosyası oluşturulamadı.".to_string())?;
        if file.write_all(serialized.as_bytes()).is_err() || file.sync_all().is_err() {
            let _ = fs::remove_file(&tmp_path);
            return Err("Veri dosyasına yazılamadı.".to_string());
        }
    }

    // 2. Preserve existing valid file as .bak before replacing
    if path.exists() && read_validated_json_file(path).is_ok() {
        let _ = fs::copy(path, &bak_path);
    }

    // 3. Atomic rename with Windows transient lock retry
    let mut last_err = None;
    for attempt in 0..=RENAME_RETRIES {
        match fs::rename(&tmp_path, path) {
            Ok(()) => {
                return Ok(Utc::now().to_rfc3339());
            }
            Err(err) => {
                last_err = Some(err);
                if attempt < RENAME_RETRIES {
                    thread::sleep(std::time::Duration::from_millis(RENAME_RETRY_DELAY_MS));
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    let _ = last_err;
    Err("Veri dosyası güncellenemedi. Lütfen tekrar deneyin.".to_string())
}

/// Loads `data.json` with automatic `.bak` recovery if primary file is corrupted.
pub fn load_data_from(path: &Path) -> Result<LoadDataResponse, String> {
    if !path.exists() {
        return Ok(LoadDataResponse {
            exists: false,
            data: None,
            recovered_from_backup: false,
        });
    }

    match read_validated_json_file(path) {
        Ok(data) => Ok(LoadDataResponse {
            exists: true,
            data: Some(data),
            recovered_from_backup: false,
        }),
        Err(_) => {
            let bak = backup_path_for(path);
            if bak.exists() {
                if let Ok(bak_data) = read_validated_json_file(&bak) {
                    return Ok(LoadDataResponse {
                        exists: true,
                        data: Some(bak_data),
                        recovered_from_backup: true,
                    });
                }
            }
            Err("Veri dosyası ve yedek kopya okunamadı.".to_string())
        }
    }
}

/// Safely appends a single task into `data.json` without overwriting unrelated tasks/settings.
/// Returns `(created_task, updated_root)`.
pub fn add_quick_task_to(path: &Path, input: QuickTaskInput) -> Result<(Value, Value), String> {
    let trimmed_title = input.title.trim();
    if trimmed_title.is_empty() {
        return Err("Görev başlığı boş olamaz.".to_string());
    }
    let title = truncate_chars(trimmed_title, MAX_TITLE_CHARS);

    let due = input.due.unwrap_or_default().trim().to_string();
    if !is_valid_due_date(&due) {
        return Err("Geçersiz tarih biçimi (YYYY-AA-GG bekleniyor).".to_string());
    }

    let due_time = input.due_time.unwrap_or_default().trim().to_string();
    if !is_valid_due_time(&due_time) {
        return Err("Geçersiz saat biçimi (SS:DD bekleniyor).".to_string());
    }

    let tags = normalize_tags(input.tags);

    let priority = match input.priority.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) if ALLOWED_PRIORITIES.contains(&raw) => raw,
        Some(_) => return Err("Geçersiz görev önceliği.".to_string()),
        None => "none",
    };

    let recurrence = match input.recurrence.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) if ALLOWED_RECURRENCES.contains(&raw) => raw,
        Some(_) => return Err("Geçersiz tekrarlama sıklığı.".to_string()),
        None => "none",
    };

    validate_estimate_min_opt(input.estimate_min)?;

    let mut root = match load_data_from(path) {
        Ok(res) => res.data.unwrap_or_else(default_v2_document),
        Err(_) => return Err("Mevcut veri dosyası okunamadığı için görev eklenemedi.".to_string()),
    };

    let default_list_id = root
        .get("lists")
        .and_then(Value::as_array)
        .and_then(|lists| {
            let requested = input.list_id.as_deref().map(str::trim).unwrap_or("");
            if !requested.is_empty()
                && lists
                    .iter()
                    .any(|l| l.get("id").and_then(Value::as_str) == Some(requested))
            {
                return Some(requested.to_string());
            }
            lists
                .first()
                .and_then(|l| l.get("id").and_then(Value::as_str))
                .map(ToOwned::to_owned)
        })
        .unwrap_or_else(|| "personal".to_string());

    let next_order = root
        .get("tasks")
        .and_then(Value::as_array)
        .map(|tasks| {
            tasks
                .iter()
                .filter(|t| t.get("listId").and_then(Value::as_str) == Some(default_list_id.as_str()))
                .filter_map(|t| t.get("order").and_then(Value::as_i64))
                .max()
                .map(|m| m + 10)
                .unwrap_or(0)
        })
        .unwrap_or(0);

    let now_ms = Utc::now().timestamp_millis();
    let id_suffix: String = Uuid::new_v4().simple().to_string().chars().take(8).collect();
    let task = serde_json::json!({
        "id": format!("t_{id_suffix}"),
        "title": title,
        "notes": "",
        "due": due,
        "dueTime": due_time,
        "snoozedUntil": null,
        "notifiedAt": null,
        "priority": priority,
        "flagged": false,
        "listId": default_list_id,
        "completed": false,
        "completedAt": null,
        "recurrence": recurrence,
        "estimateMin": input.estimate_min,
        "tags": tags,
        "order": next_order,
        "subtasks": [],
        "dependsOn": null,
        "bucket": "active",
        "timeBlock": null,
        "streakCount": 0,
        "lastStreakDate": null,
        "createdAt": now_ms,
        "updatedAt": now_ms
    });

    if let Some(obj) = root.as_object_mut() {
        let tasks = obj
            .entry("tasks")
            .or_insert_with(|| serde_json::json!([]));
        let Some(arr) = tasks.as_array_mut() else {
            return Err("Görev listesi geçerli bir dizi değil.".to_string());
        };
        arr.push(task.clone());
    } else {
        return Err("Veri kökü geçerli bir JSON nesnesi değil.".to_string());
    }

    atomic_write_json_to(path, &root)?;
    Ok((task, root))
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

/// Computes the next local due date for a recurring task:
/// `base = if due.is_empty() || due < today { today } else { due }`.
/// - `daily`: +1 day
/// - `weekdays`: next weekday (Fri/Sat/Sun -> Mon)
/// - `weekly`: +7 days
/// - `monthly`: +1 month with month-end clamping (Jan 31 -> Feb 28/29)
pub fn compute_next_due(due: &str, recurrence: &str, today: NaiveDate) -> Option<NaiveDate> {
    if !matches!(recurrence, "daily" | "weekdays" | "weekly" | "monthly") {
        return None;
    }

    let parsed_due = if due.len() == 10 {
        NaiveDate::parse_from_str(due, "%Y-%m-%d").ok()
    } else {
        None
    };

    let base = match parsed_due {
        Some(d) if d >= today => d,
        _ => today,
    };

    match recurrence {
        "daily" => base.checked_add_signed(Duration::days(1)),
        "weekdays" => {
            let offset = match base.weekday() {
                Weekday::Fri => 3,
                Weekday::Sat => 2,
                Weekday::Sun => 1,
                _ => 1,
            };
            base.checked_add_signed(Duration::days(offset))
        }
        "weekly" => base.checked_add_signed(Duration::days(7)),
        "monthly" => {
            let (next_year, next_month) = if base.month() == 12 {
                (base.year() + 1, 1)
            } else {
                (base.year(), base.month() + 1)
            };
            let clamped_day = base.day().min(days_in_month(next_year, next_month));
            NaiveDate::from_ymd_opt(next_year, next_month, clamped_day)
        }
        _ => None,
    }
}

fn build_recurring_clone(
    source: &serde_json::Map<String, Value>,
    next_due: NaiveDate,
    now_ms: i64,
) -> Value {
    let id_suffix: String = Uuid::new_v4().simple().to_string().chars().take(8).collect();
    let subtasks: Vec<Value> = source
        .get("subtasks")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|s| {
                    let s_obj = s.as_object()?;
                    let title = s_obj.get("title")?.clone();
                    let st_suffix: String =
                        Uuid::new_v4().simple().to_string().chars().take(8).collect();
                    Some(serde_json::json!({
                        "id": format!("st_{st_suffix}"),
                        "title": title,
                        "done": false,
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    serde_json::json!({
        "id": format!("t_{id_suffix}"),
        "title": source.get("title").cloned().unwrap_or_else(|| Value::from("")),
        "notes": source.get("notes").cloned().unwrap_or_else(|| Value::from("")),
        "due": next_due.format("%Y-%m-%d").to_string(),
        "dueTime": source.get("dueTime").cloned().unwrap_or_else(|| Value::from("")),
        "snoozedUntil": null,
        "notifiedAt": null,
        "priority": source.get("priority").cloned().unwrap_or_else(|| Value::from("none")),
        "flagged": source.get("flagged").and_then(Value::as_bool).unwrap_or(false),
        "listId": source.get("listId").cloned().unwrap_or_else(|| Value::from("personal")),
        "completed": false,
        "completedAt": null,
        "recurrence": source.get("recurrence").cloned().unwrap_or_else(|| Value::from("none")),
        "estimateMin": source.get("estimateMin").cloned().unwrap_or(Value::Null),
        "tags": source.get("tags").cloned().unwrap_or_else(|| serde_json::json!([])),
        "order": source.get("order").cloned().unwrap_or_else(|| Value::from(0)),
        "subtasks": subtasks,
        "dependsOn": null,
        "bucket": source.get("bucket").cloned().unwrap_or_else(|| Value::from("active")),
        "timeBlock": source.get("timeBlock").cloned().unwrap_or(Value::Null),
        "streakCount": source.get("streakCount").cloned().unwrap_or_else(|| Value::from(0)),
        "lastStreakDate": source.get("lastStreakDate").cloned().unwrap_or(Value::Null),
        "createdAt": now_ms,
        "updatedAt": now_ms,
    })
}

/// Applies a reminder action (`snooze15`, `snooze60`, `complete`) atomically to a task.
/// When completing a previously uncompleted recurring task, appends a fresh active clone.
pub fn apply_reminder_action_to(
    path: &Path,
    task_id: &str,
    action: &str,
    now_utc: DateTime<Utc>,
) -> Result<(Value, Value), String> {
    if !matches!(action, "snooze15" | "snooze60" | "complete") {
        return Err("Geçersiz hatırlatıcı eylemi.".to_string());
    }

    let mut root = load_data_from(path)?
        .data
        .ok_or_else(|| "Kayıtlı veri dosyası bulunamadı.".to_string())?;

    let (updated_task, clone_to_append) = {
        let tasks = root
            .get_mut("tasks")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| "Görev listesi bulunamadı.".to_string())?;

        let target = tasks
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(task_id))
            .ok_or_else(|| "İlgili görev bulunamadı.".to_string())?;

        let obj = target
            .as_object_mut()
            .ok_or_else(|| "Görev kaydı geçersiz.".to_string())?;

        let mut clone_task = None;
        let now_ms = now_utc.timestamp_millis();
        match action {
            "snooze15" => {
                let until = (now_utc + Duration::minutes(15)).to_rfc3339();
                obj.insert("snoozedUntil".to_string(), Value::from(until));
                obj.insert("notifiedAt".to_string(), Value::Null);
                obj.insert("updatedAt".to_string(), Value::from(now_ms));
            }
            "snooze60" => {
                let until = (now_utc + Duration::minutes(60)).to_rfc3339();
                obj.insert("snoozedUntil".to_string(), Value::from(until));
                obj.insert("notifiedAt".to_string(), Value::Null);
                obj.insert("updatedAt".to_string(), Value::from(now_ms));
            }
            "complete" => {
                let was_completed = obj
                    .get("completed")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                obj.insert("completed".to_string(), Value::from(true));
                obj.insert("completedAt".to_string(), Value::from(now_utc.to_rfc3339()));
                obj.insert("snoozedUntil".to_string(), Value::Null);
                obj.insert("updatedAt".to_string(), Value::from(now_ms));

                if !was_completed {
                    let rec = obj
                        .get("recurrence")
                        .and_then(Value::as_str)
                        .unwrap_or("none");
                    let due = obj.get("due").and_then(Value::as_str).unwrap_or("");
                    let today_local = now_utc.with_timezone(&Local).date_naive();
                    if let Some(next_due) = compute_next_due(due, rec, today_local) {
                        let today_iso = today_local.format("%Y-%m-%d").to_string();
                        let prev_streak = obj
                            .get("streakCount")
                            .and_then(Value::as_u64)
                            .unwrap_or(0);
                        let last_streak_date =
                            obj.get("lastStreakDate").and_then(Value::as_str);
                        let next_streak = if last_streak_date == Some(today_iso.as_str()) {
                            prev_streak
                        } else {
                            prev_streak.saturating_add(1).min(MAX_STREAK_COUNT)
                        };
                        obj.insert("streakCount".to_string(), Value::from(next_streak));
                        obj.insert("lastStreakDate".to_string(), Value::from(today_iso));
                        clone_task = Some(build_recurring_clone(obj, next_due, now_ms));
                    }
                }
            }
            _ => unreachable!(),
        }

        (target.clone(), clone_task)
    };

    if let Some(clone) = clone_to_append {
        if let Some(tasks) = root.get_mut("tasks").and_then(Value::as_array_mut) {
            tasks.push(clone);
        }
    }

    atomic_write_json_to(path, &root)?;
    Ok((updated_task, root))
}

/// Copies the current valid `data.json` to a user-selected export destination.
#[cfg(desktop)]
pub fn export_data_copy(src: &Path, dest: &Path) -> Result<(), String> {
    if !src.exists() {
        return Err("Dışa aktarılacak kayıtlı veri bulunamadı.".to_string());
    }
    let data = read_validated_json_file(src)?;
    let serialized = serde_json::to_string_pretty(&data)
        .map_err(|_| "Veri dışa aktarım için hazırlanamadı.".to_string())?;
    fs::write(dest, serialized.as_bytes())
        .map_err(|_| "Seçilen konuma yedek dosyası yazılamadı.".to_string())?;
    Ok(())
}
