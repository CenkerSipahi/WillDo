use chrono::{NaiveDate, NaiveTime};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

pub const MAX_DATA_BYTES: usize = 10 * 1024 * 1024; // 10 MiB
pub const SCHEMA_VERSION: u64 = 2;
pub const DEFAULT_GLOBAL_SHORTCUT: &str = "CommandOrControl+Shift+Space";
pub const MAX_LISTS: usize = 200;
pub const MAX_TASKS: usize = 10_000;
pub const MAX_FOCUS_SESSIONS: usize = 50_000;
pub const MAX_TAGS: usize = 12;
pub const MAX_TAG_CHARS: usize = 32;
pub const MAX_TITLE_CHARS: usize = 300;
pub const MAX_TEMPLATES: usize = 100;
pub const MAX_TOMBSTONES: usize = 5_000;
pub const MAX_STREAK_COUNT: u64 = 100_000;

pub const ALLOWED_LIST_COLORS: &[&str] = &["accent", "green", "orange", "red", "gray"];
pub const ALLOWED_PRIORITIES: &[&str] = &["none", "low", "medium", "high"];
pub const ALLOWED_RECURRENCES: &[&str] = &["none", "daily", "weekdays", "weekly", "monthly"];
pub const ALLOWED_SKINS: &[&str] = &["apple-hig", "windows-fluent", "paper-ink"];
pub const ALLOWED_THEME_MODES: &[&str] = &["system", "light", "dark"];
pub const ALLOWED_DENSITIES: &[&str] = &["comfortable", "compact"];
pub const ALLOWED_FOCUS_PROFILES: &[&str] = &["25-5", "50-10", "15-3", "custom"];
pub const ALLOWED_SYNC_INTERVAL_MODES: &[&str] = &["balanced", "fast", "manual"];
pub const ALLOWED_BUCKETS: &[&str] = &["active", "fridge"];

/// Shared runtime state synchronized across IPC commands, tray events, and scheduler.
pub struct AppState {
    /// Serializes all disk writes (single-writer model).
    pub file_lock: Mutex<()>,
    pub minimize_to_tray: AtomicBool,
    pub notifications_enabled: AtomicBool,
    pub focus_quiet_active: AtomicBool,
    pub focus_quiet_mode: AtomicBool,
    pub active_shortcut: Mutex<String>,
    pub test_notif_gen: AtomicU64,
    pub update_in_progress: AtomicBool,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            file_lock: Mutex::new(()),
            minimize_to_tray: AtomicBool::new(true),
            notifications_enabled: AtomicBool::new(true),
            focus_quiet_active: AtomicBool::new(false),
            focus_quiet_mode: AtomicBool::new(true),
            active_shortcut: Mutex::new(String::new()),
            test_notif_gen: AtomicU64::new(0),
            update_in_progress: AtomicBool::new(false),
        }
    }

    pub fn sync_from_data(&self, data: &Value) {
        if let Some(settings) = data.get("settings").and_then(Value::as_object) {
            if let Some(min_to_tray) = settings.get("minimizeToTray").and_then(Value::as_bool) {
                self.minimize_to_tray.store(min_to_tray, Ordering::Relaxed);
            }
            if let Some(notif) = settings.get("notificationsEnabled").and_then(Value::as_bool) {
                self.notifications_enabled.store(notif, Ordering::Relaxed);
            }
            if let Some(quiet_mode) = settings.get("focusQuietMode").and_then(Value::as_bool) {
                self.focus_quiet_mode.store(quiet_mode, Ordering::Relaxed);
            }
        }
    }

    pub fn read_saved_shortcut(data: &Value) -> Option<String> {
        data.get("settings")
            .and_then(|s| s.get("globalShortcut"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

/// Validates optional `YYYY-MM-DD` local calendar date string (empty string is allowed).
pub fn is_valid_due_date(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    s.len() == 10 && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
}

/// Validates optional `HH:MM` 24-hour local time string (empty string is allowed).
pub fn is_valid_due_time(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    s.len() == 5 && NaiveTime::parse_from_str(s, "%H:%M").is_ok()
}

pub fn is_valid_list_color(color: &str) -> bool {
    ALLOWED_LIST_COLORS.contains(&color)
}

pub fn normalize_priority(raw: &str) -> &'static str {
    ALLOWED_PRIORITIES
        .iter()
        .copied()
        .find(|p| *p == raw)
        .unwrap_or("none")
}

pub fn normalize_recurrence(raw: &str) -> &'static str {
    ALLOWED_RECURRENCES
        .iter()
        .copied()
        .find(|r| *r == raw)
        .unwrap_or("none")
}

/// Unicode-safe truncation by character count (never panics on multi-byte UTF-8).
pub fn truncate_chars(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

/// Turkish-aware Unicode lowercasing (`'I' => 'ı'`, `'İ' => 'i'`).
pub fn turkish_to_lowercase(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            'I' => out.push('ı'),
            'İ' => out.push('i'),
            _ => out.extend(ch.to_lowercase()),
        }
    }
    out
}

/// Cleans leading `#`, trims whitespace, lowercases with Turkish rules,
/// strips characters outside alphanumeric/`_`/`-`, deduplicates,
/// and enforces max 12 tags × max 32 chars.
pub fn normalize_tags(raw: Option<Vec<String>>) -> Vec<String> {
    let Some(items) = raw else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let cleaned_prefix = item.trim().trim_start_matches('#').trim();
        if cleaned_prefix.is_empty() {
            continue;
        }
        let lower = turkish_to_lowercase(cleaned_prefix);
        let stripped: String = lower
            .chars()
            .filter(|&ch| ch.is_alphanumeric() || ch == '_' || ch == '-')
            .collect();
        let bounded = truncate_chars(&stripped, MAX_TAG_CHARS);
        if bounded.is_empty() {
            continue;
        }
        if seen.insert(bounded.clone()) {
            out.push(bounded);
            if out.len() >= MAX_TAGS {
                break;
            }
        }
    }
    out
}

/// Normalizes benign task string fields (`id`, `title`, `tags`) before strict validation/write.
/// Leaves invalid types untouched so `validate_data_payload` can reject them.
pub fn normalize_data_fields(value: &mut Value) {
    let Some(tasks) = value.get_mut("tasks").and_then(Value::as_array_mut) else {
        return;
    };
    for task in tasks.iter_mut() {
        let Some(t) = task.as_object_mut() else {
            continue;
        };
        if let Some(id) = t.get("id").and_then(Value::as_str).map(|s| s.trim().to_string()) {
            t.insert("id".to_string(), Value::from(id));
        }
        if let Some(title) = t
            .get("title")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s.trim(), MAX_TITLE_CHARS))
        {
            t.insert("title".to_string(), Value::from(title));
        }
        let maybe_tags = t.get("tags").and_then(Value::as_array).and_then(|arr| {
            let mut strs = Vec::with_capacity(arr.len());
            for item in arr {
                strs.push(item.as_str()?.to_string());
            }
            Some(strs)
        });
        if let Some(raw_tags) = maybe_tags {
            let normalized = normalize_tags(Some(raw_tags));
            t.insert("tags".to_string(), serde_json::json!(normalized));
        }
    }
}

/// Validates optional task/template duration estimate (`1..=1440` minutes).
pub fn validate_estimate_min_opt(val: Option<u64>) -> Result<(), String> {
    if let Some(mins) = val {
        if !(1..=1440).contains(&mins) {
            return Err("Tahmini süre 1 ile 1440 dakika arasında olmalıdır.".to_string());
        }
    }
    Ok(())
}

fn validate_estimate_min_value(val: &Value) -> Result<(), String> {
    if val.is_null() {
        return Ok(());
    }
    let Some(mins) = val.as_u64() else {
        return Err(
            "Veri biçimi geçersiz: tahmini süre (estimateMin) 1 ile 1440 arasında bir tam sayı veya null olmalıdır."
                .to_string(),
        );
    };
    validate_estimate_min_opt(Some(mins))
}

fn validate_depends_on_value(val: &Value, task_id: &str) -> Result<(), String> {
    if val.is_null() {
        return Ok(());
    }
    let Some(raw) = val.as_str() else {
        return Err(
            "Veri biçimi geçersiz: bağımlılık (dependsOn) geçerli bir görev kimliği veya null olmalıdır."
                .to_string(),
        );
    };
    let dep = raw.trim();
    if dep.is_empty() {
        return Err(
            "Veri biçimi geçersiz: bağımlılık (dependsOn) boş metin olamaz."
                .to_string(),
        );
    }
    if dep == task_id {
        return Err(
            "Veri biçimi geçersiz: bir görev kendisine bağımlı (dependsOn) olamaz."
                .to_string(),
        );
    }
    Ok(())
}

fn validate_bucket_value(val: &Value) -> Result<(), String> {
    let Some(bucket) = val.as_str() else {
        return Err("Veri biçimi geçersiz: görev kutusu (bucket) metin olmalıdır.".to_string());
    };
    if !ALLOWED_BUCKETS.contains(&bucket) {
        return Err("Veri biçimi geçersiz: desteklenmeyen görev kutusu (bucket).".to_string());
    }
    Ok(())
}

fn validate_time_block_value(val: &Value) -> Result<(), String> {
    if val.is_null() {
        return Ok(());
    }
    let Some(obj) = val.as_object() else {
        return Err(
            "Veri biçimi geçersiz: zaman bloğu (timeBlock) bir nesne veya null olmalıdır."
                .to_string(),
        );
    };
    let Some(start_min) = obj.get("startMin").and_then(Value::as_u64) else {
        return Err(
            "Veri biçimi geçersiz: timeBlock.startMin 0 ile 1410 arasında bir tam sayı olmalıdır."
                .to_string(),
        );
    };
    if start_min > 1410 {
        return Err(
            "Veri biçimi geçersiz: timeBlock.startMin 0 ile 1410 arasında olmalıdır."
                .to_string(),
        );
    }
    let Some(duration_min) = obj.get("durationMin").and_then(Value::as_u64) else {
        return Err(
            "Veri biçimi geçersiz: timeBlock.durationMin 15 ile 480 arasında bir tam sayı olmalıdır."
                .to_string(),
        );
    };
    if !(15..=480).contains(&duration_min) {
        return Err(
            "Veri biçimi geçersiz: timeBlock.durationMin 15 ile 480 arasında olmalıdır."
                .to_string(),
        );
    }
    Ok(())
}

fn validate_streak_count_value(val: &Value) -> Result<(), String> {
    let Some(count) = val.as_u64() else {
        return Err(
            "Veri biçimi geçersiz: seri sayısı (streakCount) 0 veya pozitif bir tam sayı olmalıdır."
                .to_string(),
        );
    };
    if count > MAX_STREAK_COUNT {
        return Err(format!(
            "Veri biçimi geçersiz: seri sayısı (streakCount) en fazla {MAX_STREAK_COUNT} olabilir."
        ));
    }
    Ok(())
}

fn validate_last_streak_date_value(val: &Value) -> Result<(), String> {
    if val.is_null() {
        return Ok(());
    }
    let Some(date_str) = val.as_str() else {
        return Err(
            "Veri biçimi geçersiz: son seri tarihi (lastStreakDate) YYYY-AA-GG metni veya null olmalıdır."
                .to_string(),
        );
    };
    if date_str.is_empty() || !is_valid_due_date(date_str) {
        return Err(
            "Veri biçimi geçersiz: son seri tarihi (lastStreakDate) YYYY-AA-GG biçiminde olmalıdır."
                .to_string(),
        );
    }
    Ok(())
}

fn validate_nonneg_timestamp(val: &Value, field_label: &str) -> Result<(), String> {
    let Some(ts) = val.as_i64() else {
        return Err(format!(
            "Veri biçimi geçersiz: {field_label} 0 veya pozitif bir tam sayı zaman damgası olmalıdır."
        ));
    };
    if ts < 0 {
        return Err(format!(
            "Veri biçimi geçersiz: {field_label} negatif olamaz."
        ));
    }
    Ok(())
}

fn validate_tombstones_object(val: &Value) -> Result<(), String> {
    let obj = val.as_object().ok_or_else(|| {
        "Veri biçimi geçersiz: tombstones bir JSON nesnesi olmalıdır.".to_string()
    })?;
    for (bucket_name, bucket_val) in obj {
        if !matches!(bucket_name.as_str(), "tasks" | "lists" | "templates") {
            return Err("Veri biçimi geçersiz: bilinmeyen tombstone kategorisi.".to_string());
        }
        let bucket = bucket_val.as_object().ok_or_else(|| {
            format!("Veri biçimi geçersiz: tombstones.{bucket_name} bir JSON nesnesi olmalıdır.")
        })?;
        if bucket.len() > MAX_TOMBSTONES {
            return Err(format!(
                "Veri biçimi geçersiz: tombstones.{bucket_name} en fazla {MAX_TOMBSTONES} kayıt içerebilir."
            ));
        }
        for (id, ts_val) in bucket {
            if id.trim().is_empty() {
                return Err(format!(
                    "Veri biçimi geçersiz: tombstones.{bucket_name} içinde boş kimlik kullanılamaz."
                ));
            }
            validate_nonneg_timestamp(ts_val, &format!("tombstones.{bucket_name}.{id}"))?;
        }
    }
    Ok(())
}

fn validate_tags_value(tags_val: &Value) -> Result<(), String> {
    let Some(tags) = tags_val.as_array() else {
        return Err("Veri biçimi geçersiz: etiketler bir dizi olmalıdır.".to_string());
    };
    if tags.len() > MAX_TAGS {
        return Err(format!("Veri biçimi geçersiz: bir görevde en fazla {MAX_TAGS} etiket olabilir."));
    }
    for tag in tags {
        let Some(s) = tag.as_str() else {
            return Err("Veri biçimi geçersiz: etiketler metin olmalıdır.".to_string());
        };
        if s.chars().count() > MAX_TAG_CHARS {
            return Err(format!(
                "Veri biçimi geçersiz: her etiket en fazla {MAX_TAG_CHARS} karakter olabilir."
            ));
        }
    }
    Ok(())
}

fn validate_template_object(tpl: &Value) -> Result<(), String> {
    let obj = tpl
        .as_object()
        .ok_or_else(|| "Veri biçimi geçersiz: her şablon bir JSON nesnesi olmalıdır.".to_string())?;

    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if id.is_empty() {
        return Err("Veri biçimi geçersiz: her şablonun geçerli bir kimliği (id) olmalıdır.".to_string());
    }

    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if name.is_empty() {
        return Err("Veri biçimi geçersiz: şablon adı (name) boş olamaz.".to_string());
    }

    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| "Veri biçimi geçersiz: şablon başlığı (title) metin olmalıdır.".to_string())?;
    if title.is_empty() {
        return Err("Veri biçimi geçersiz: şablon başlığı (title) boş olamaz.".to_string());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!(
            "Veri biçimi geçersiz: şablon başlığı en fazla {MAX_TITLE_CHARS} karakter olabilir."
        ));
    }

    if let Some(prio_val) = obj.get("priority") {
        let Some(prio) = prio_val.as_str() else {
            return Err("Veri biçimi geçersiz: şablon önceliği metin olmalıdır.".to_string());
        };
        if !ALLOWED_PRIORITIES.contains(&prio) {
            return Err("Veri biçimi geçersiz: desteklenmeyen şablon önceliği.".to_string());
        }
    }

    if let Some(rec_val) = obj.get("recurrence") {
        let Some(rec) = rec_val.as_str() else {
            return Err("Veri biçimi geçersiz: şablon tekrarlama sıklığı metin olmalıdır.".to_string());
        };
        if !ALLOWED_RECURRENCES.contains(&rec) {
            return Err("Veri biçimi geçersiz: desteklenmeyen şablon tekrarlama sıklığı.".to_string());
        }
    }

    if let Some(est_val) = obj.get("estimateMin") {
        validate_estimate_min_value(est_val)?;
    }

    if let Some(tags_val) = obj.get("tags") {
        validate_tags_value(tags_val)?;
    }

    if let Some(subtasks_val) = obj.get("subtasks") {
        let Some(subtasks) = subtasks_val.as_array() else {
            return Err("Veri biçimi geçersiz: şablon alt görevleri bir dizi olmalıdır.".to_string());
        };
        for sub in subtasks {
            if !sub.is_string() && !sub.is_object() {
                return Err(
                    "Veri biçimi geçersiz: şablon alt görevi metin veya nesne olmalıdır."
                        .to_string(),
                );
            }
        }
    }

    if let Some(updated_val) = obj.get("updatedAt") {
        validate_nonneg_timestamp(updated_val, "şablon updatedAt")?;
    }

    Ok(())
}

fn validate_task_object(task: &Value) -> Result<(), String> {
    let obj = task
        .as_object()
        .ok_or_else(|| "Veri biçimi geçersiz: her görev bir JSON nesnesi olmalıdır.".to_string())?;

    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if id.is_empty() {
        return Err("Veri biçimi geçersiz: her görevin geçerli bir kimliği (id) olmalıdır.".to_string());
    }

    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| "Veri biçimi geçersiz: görev başlığı metin olmalıdır.".to_string())?;
    if title.is_empty() {
        return Err("Veri biçimi geçersiz: görev başlığı boş olamaz.".to_string());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!(
            "Veri biçimi geçersiz: görev başlığı en fazla {MAX_TITLE_CHARS} karakter olabilir."
        ));
    }

    if let Some(due_val) = obj.get("due") {
        let Some(due) = due_val.as_str() else {
            return Err("Veri biçimi geçersiz: görev tarihi metin olmalıdır.".to_string());
        };
        if !is_valid_due_date(due) {
            return Err("Veri biçimi geçersiz: görev tarihi YYYY-AA-GG biçiminde olmalıdır.".to_string());
        }
    }

    if let Some(time_val) = obj.get("dueTime") {
        let Some(due_time) = time_val.as_str() else {
            return Err("Veri biçimi geçersiz: görev saati metin olmalıdır.".to_string());
        };
        if !is_valid_due_time(due_time) {
            return Err("Veri biçimi geçersiz: görev saati SS:DD biçiminde olmalıdır.".to_string());
        }
    }

    if let Some(prio_val) = obj.get("priority") {
        let Some(prio) = prio_val.as_str() else {
            return Err("Veri biçimi geçersiz: görev önceliği metin olmalıdır.".to_string());
        };
        if !ALLOWED_PRIORITIES.contains(&prio) {
            return Err("Veri biçimi geçersiz: desteklenmeyen görev önceliği.".to_string());
        }
    }

    if let Some(rec_val) = obj.get("recurrence") {
        let Some(rec) = rec_val.as_str() else {
            return Err("Veri biçimi geçersiz: tekrarlama sıklığı metin olmalıdır.".to_string());
        };
        if !ALLOWED_RECURRENCES.contains(&rec) {
            return Err("Veri biçimi geçersiz: desteklenmeyen tekrarlama sıklığı.".to_string());
        }
    }

    if let Some(est_val) = obj.get("estimateMin") {
        validate_estimate_min_value(est_val)?;
    }

    if let Some(tags_val) = obj.get("tags") {
        validate_tags_value(tags_val)?;
    }

    if let Some(updated_val) = obj.get("updatedAt") {
        validate_nonneg_timestamp(updated_val, "görev updatedAt")?;
    }

    if let Some(dep_val) = obj.get("dependsOn") {
        validate_depends_on_value(dep_val, id)?;
    }

    if let Some(bucket_val) = obj.get("bucket") {
        validate_bucket_value(bucket_val)?;
    }

    if let Some(tb_val) = obj.get("timeBlock") {
        validate_time_block_value(tb_val)?;
    }

    if let Some(streak_val) = obj.get("streakCount") {
        validate_streak_count_value(streak_val)?;
    }

    if let Some(last_streak_val) = obj.get("lastStreakDate") {
        validate_last_streak_date_value(last_streak_val)?;
    }

    Ok(())
}

/// Validates root envelope shape and collection caps for raw import files prior to v1->v2 migration.
#[cfg(any(desktop, test))]
pub fn validate_import_envelope(value: &Value) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "Veri biçimi geçersiz: kök değer bir JSON nesnesi olmalıdır.".to_string())?;

    if let Some(ver) = obj.get("schemaVersion") {
        let Some(v) = ver.as_u64() else {
            return Err("Veri biçimi geçersiz: schemaVersion bir tam sayı olmalıdır.".to_string());
        };
        if v == 0 || v > SCHEMA_VERSION {
            return Err(format!(
                "Desteklenmeyen veri şeması sürümü (en fazla sürüm {SCHEMA_VERSION} desteklenir)."
            ));
        }
    }

    if let Some(lists) = obj.get("lists") {
        let Some(arr) = lists.as_array() else {
            return Err("Veri biçimi geçersiz: listeler (lists) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_LISTS {
            return Err(format!("Veri biçimi geçersiz: en fazla {MAX_LISTS} liste desteklenir."));
        }
    }

    if let Some(tasks) = obj.get("tasks") {
        let Some(arr) = tasks.as_array() else {
            return Err("Veri biçimi geçersiz: görevler (tasks) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_TASKS {
            return Err(format!("Veri biçimi geçersiz: en fazla {MAX_TASKS} görev desteklenir."));
        }
    }

    if let Some(sessions) = obj.get("focusSessions") {
        let Some(arr) = sessions.as_array() else {
            return Err("Veri biçimi geçersiz: odak oturumları (focusSessions) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_FOCUS_SESSIONS {
            return Err(format!(
                "Veri biçimi geçersiz: en fazla {MAX_FOCUS_SESSIONS} odak oturumu desteklenir."
            ));
        }
    }

    if let Some(templates) = obj.get("templates") {
        let Some(arr) = templates.as_array() else {
            return Err("Veri biçimi geçersiz: şablonlar (templates) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_TEMPLATES {
            return Err(format!(
                "Veri biçimi geçersiz: en fazla {MAX_TEMPLATES} şablon desteklenir."
            ));
        }
    }

    if let Some(settings) = obj.get("settings") {
        if !settings.is_object() {
            return Err("Veri biçimi geçersiz: ayarlar (settings) bir nesne olmalıdır.".to_string());
        }
    }

    if let Some(settings_ts) = obj.get("settingsUpdatedAt") {
        validate_nonneg_timestamp(settings_ts, "settingsUpdatedAt")?;
    }

    if let Some(tombstones) = obj.get("tombstones") {
        validate_tombstones_object(tombstones)?;
    }

    Ok(())
}

/// Validates root JSON payload shape, required `schemaVersion`, caps, settings ranges,
/// list colors, and per-task fields before persisting.
pub fn validate_data_payload(value: &Value) -> Result<(), String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "Veri biçimi geçersiz: kök değer bir JSON nesnesi olmalıdır.".to_string())?;

    let ver = obj
        .get("schemaVersion")
        .ok_or_else(|| "Veri biçimi geçersiz: schemaVersion alanı zorunludur.".to_string())?;
    let Some(v) = ver.as_u64() else {
        return Err("Veri biçimi geçersiz: schemaVersion bir tam sayı olmalıdır.".to_string());
    };
    if v == 0 || v > SCHEMA_VERSION {
        return Err(format!(
            "Desteklenmeyen veri şeması sürümü (en fazla sürüm {SCHEMA_VERSION} desteklenir)."
        ));
    }

    if let Some(tasks) = obj.get("tasks") {
        let Some(arr) = tasks.as_array() else {
            return Err("Veri biçimi geçersiz: görevler (tasks) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_TASKS {
            return Err(format!("Veri biçimi geçersiz: en fazla {MAX_TASKS} görev desteklenir."));
        }
        for task in arr {
            validate_task_object(task)?;
        }
    }

    if let Some(lists) = obj.get("lists") {
        let Some(arr) = lists.as_array() else {
            return Err("Veri biçimi geçersiz: listeler (lists) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_LISTS {
            return Err(format!("Veri biçimi geçersiz: en fazla {MAX_LISTS} liste desteklenir."));
        }
        for list in arr {
            let Some(list_obj) = list.as_object() else {
                return Err("Veri biçimi geçersiz: her liste bir JSON nesnesi olmalıdır.".to_string());
            };
            let Some(color) = list_obj.get("color").and_then(Value::as_str) else {
                return Err("Veri biçimi geçersiz: liste rengi bir metin olmalıdır.".to_string());
            };
            if !is_valid_list_color(color) {
                return Err("Veri biçimi geçersiz: liste rengi desteklenmiyor.".to_string());
            }
            if let Some(updated_val) = list_obj.get("updatedAt") {
                validate_nonneg_timestamp(updated_val, "liste updatedAt")?;
            }
        }
    }

    if let Some(sessions) = obj.get("focusSessions") {
        let Some(arr) = sessions.as_array() else {
            return Err("Veri biçimi geçersiz: odak oturumları (focusSessions) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_FOCUS_SESSIONS {
            return Err(format!(
                "Veri biçimi geçersiz: en fazla {MAX_FOCUS_SESSIONS} odak oturumu desteklenir."
            ));
        }
    }

    if let Some(templates) = obj.get("templates") {
        let Some(arr) = templates.as_array() else {
            return Err("Veri biçimi geçersiz: şablonlar (templates) bir dizi olmalıdır.".to_string());
        };
        if arr.len() > MAX_TEMPLATES {
            return Err(format!(
                "Veri biçimi geçersiz: en fazla {MAX_TEMPLATES} şablon desteklenir."
            ));
        }
        for tpl in arr {
            validate_template_object(tpl)?;
        }
    }

    if let Some(onboarding) = obj.get("onboarding") {
        let Some(ob_obj) = onboarding.as_object() else {
            return Err("Veri biçimi geçersiz: onboarding bir nesne olmalıdır.".to_string());
        };
        if let Some(completed_val) = ob_obj.get("completed") {
            if !completed_val.is_boolean() {
                return Err(
                    "Veri biçimi geçersiz: onboarding.completed doğru/yanlış değeri olmalıdır."
                        .to_string(),
                );
            }
        }
        if let Some(user_name_val) = ob_obj.get("userName") {
            let Some(user_name) = user_name_val.as_str() else {
                return Err(
                    "Veri biçimi geçersiz: onboarding.userName metin olmalıdır.".to_string(),
                );
            };
            if user_name.chars().count() > 120 {
                return Err(
                    "Veri biçimi geçersiz: onboarding.userName en fazla 120 karakter olabilir."
                        .to_string(),
                );
            }
        }
    }

    if let Some(settings) = obj.get("settings") {
        let Some(settings_obj) = settings.as_object() else {
            return Err("Veri biçimi geçersiz: ayarlar (settings) bir nesne olmalıdır.".to_string());
        };
        if let Some(skin_val) = settings_obj.get("skin") {
            let Some(skin) = skin_val.as_str() else {
                return Err("Görünüm teması (skin) metin olmalıdır.".to_string());
            };
            if !ALLOWED_SKINS.contains(&skin) {
                return Err("Desteklenmeyen görünüm teması (skin).".to_string());
            }
        }
        if let Some(theme_mode_val) = settings_obj.get("themeMode") {
            let Some(theme_mode) = theme_mode_val.as_str() else {
                return Err("Tema modu (themeMode) metin olmalıdır.".to_string());
            };
            if !ALLOWED_THEME_MODES.contains(&theme_mode) {
                return Err("Desteklenmeyen tema modu (themeMode).".to_string());
            }
        }
        if let Some(density_val) = settings_obj.get("density") {
            let Some(density) = density_val.as_str() else {
                return Err("Görünüm yoğunluğu (density) metin olmalıdır.".to_string());
            };
            if !ALLOWED_DENSITIES.contains(&density) {
                return Err("Desteklenmeyen görünüm yoğunluğu (density).".to_string());
            }
        }
        if let Some(cap_val) = settings_obj.get("dailyCapacityMin") {
            let Some(cap) = cap_val.as_u64() else {
                return Err(
                    "Günlük kapasite (dailyCapacityMin) 30 ile 960 arasında bir tam sayı olmalıdır."
                        .to_string(),
                );
            };
            if !(30..=960).contains(&cap) {
                return Err("Günlük kapasite 30 ile 960 dakika arasında olmalıdır.".to_string());
            }
        }
        if let Some(quiet_val) = settings_obj.get("focusQuietMode") {
            if !quiet_val.is_boolean() {
                return Err(
                    "Odak sessiz mod ayarı (focusQuietMode) doğru/yanlış değeri olmalıdır."
                        .to_string(),
                );
            }
        }
        if let Some(profile_val) = settings_obj.get("focusProfile") {
            let Some(profile) = profile_val.as_str() else {
                return Err("Odak profili (focusProfile) metin olmalıdır.".to_string());
            };
            if !ALLOWED_FOCUS_PROFILES.contains(&profile) {
                return Err("Desteklenmeyen odak profili (focusProfile).".to_string());
            }
        }
        if let Some(p_val) = settings_obj.get("pomodoroMinutes") {
            let Some(p) = p_val.as_u64() else {
                return Err("Pomodoro süresi 5 ile 90 arasında bir tam sayı olmalıdır.".to_string());
            };
            if !(5..=90).contains(&p) {
                return Err("Pomodoro süresi 5 ile 90 dakika arasında olmalıdır.".to_string());
            }
        }
        if let Some(b_val) = settings_obj.get("breakMinutes") {
            let Some(b) = b_val.as_u64() else {
                return Err("Mola süresi 1 ile 30 arasında bir tam sayı olmalıdır.".to_string());
            };
            if !(1..=30).contains(&b) {
                return Err("Mola süresi 1 ile 30 dakika arasında olmalıdır.".to_string());
            }
        }
        if let Some(check_val) = settings_obj.get("checkUpdatesOnStartup") {
            if !check_val.is_boolean() {
                return Err(
                    "Güncelleme kontrol ayarı (checkUpdatesOnStartup) doğru/yanlış değeri olmalıdır."
                        .to_string(),
                );
            }
        }
        if let Some(sync_mode_val) = settings_obj.get("syncIntervalMode") {
            let Some(sync_mode) = sync_mode_val.as_str() else {
                return Err(
                    "Eşitleme sıklığı (syncIntervalMode) metin olmalıdır.".to_string(),
                );
            };
            if !ALLOWED_SYNC_INTERVAL_MODES.contains(&sync_mode) {
                return Err(
                    "Desteklenmeyen eşitleme sıklığı (syncIntervalMode).".to_string(),
                );
            }
        }
    }

    if let Some(settings_ts) = obj.get("settingsUpdatedAt") {
        validate_nonneg_timestamp(settings_ts, "settingsUpdatedAt")?;
    }

    if let Some(tombstones) = obj.get("tombstones") {
        validate_tombstones_object(tombstones)?;
    }

    Ok(())
}

/// Builds a minimal valid v2 document when initializing from scratch (e.g., quick-add before onboarding).
pub fn default_v2_document() -> Value {
    serde_json::json!({
        "schemaVersion": SCHEMA_VERSION,
        "onboarding": {
            "completed": false,
            "userName": ""
        },
        "settings": {
            "skin": "apple-hig",
            "themeMode": "system",
            "density": "comfortable",
            "dailyCapacityMin": 360,
            "focusQuietMode": true,
            "focusProfile": "25-5",
            "autostart": false,
            "minimizeToTray": true,
            "notificationsEnabled": true,
            "checkUpdatesOnStartup": true,
            "syncIntervalMode": "balanced",
            "globalShortcut": DEFAULT_GLOBAL_SHORTCUT,
            "pomodoroMinutes": 25,
            "breakMinutes": 5
        },
        "lists": [
            { "id": "personal", "name": "Kişisel", "color": "accent", "order": 0 },
            { "id": "work", "name": "İş ve Projeler", "color": "green", "order": 10 }
        ],
        "tasks": [],
        "templates": [],
        "focusSessions": [],
        "settingsUpdatedAt": 0,
        "tombstones": {
            "tasks": {},
            "lists": {},
            "templates": {}
        }
    })
}

/// Upgrades a missing or v1 schema object to schemaVersion 2 without losing user data.
/// Returns `(upgraded_value, migrated_from_v1)`.
pub fn ensure_v2_defaults(mut value: Value) -> (Value, bool) {
    let mut migrated = false;
    if let Some(obj) = value.as_object_mut() {
        let ver = obj.get("schemaVersion").and_then(Value::as_u64);
        if ver != Some(SCHEMA_VERSION) {
            migrated = true;
            obj.insert("schemaVersion".to_string(), Value::from(SCHEMA_VERSION));
        }
        obj.entry("onboarding")
            .or_insert_with(|| serde_json::json!({ "completed": true, "userName": "" }));
        obj.entry("settings").or_insert_with(|| {
            serde_json::json!({
                "skin": "apple-hig",
                "themeMode": "system",
                "density": "comfortable",
                "dailyCapacityMin": 360,
                "focusQuietMode": true,
                "focusProfile": "25-5",
                "autostart": false,
                "minimizeToTray": true,
                "notificationsEnabled": true,
                "checkUpdatesOnStartup": true,
                "syncIntervalMode": "balanced",
                "globalShortcut": DEFAULT_GLOBAL_SHORTCUT,
                "pomodoroMinutes": 25,
                "breakMinutes": 5
            })
        });
        if let Some(settings) = obj.get_mut("settings").and_then(Value::as_object_mut) {
            settings
                .entry("skin")
                .or_insert_with(|| Value::from("apple-hig"));
            let valid_theme_mode = settings
                .get("themeMode")
                .and_then(Value::as_str)
                .filter(|m| ALLOWED_THEME_MODES.contains(m))
                .is_some();
            if !valid_theme_mode {
                settings.insert("themeMode".to_string(), Value::from("system"));
            }
            settings
                .entry("density")
                .or_insert_with(|| Value::from("comfortable"));
            settings
                .entry("dailyCapacityMin")
                .or_insert_with(|| Value::from(360));
            settings
                .entry("focusQuietMode")
                .or_insert_with(|| Value::from(true));
            settings
                .entry("focusProfile")
                .or_insert_with(|| Value::from("25-5"));
            settings
                .entry("checkUpdatesOnStartup")
                .or_insert_with(|| Value::from(true));
            settings
                .entry("syncIntervalMode")
                .or_insert_with(|| Value::from("balanced"));
        }
        obj.entry("lists").or_insert_with(|| serde_json::json!([]));
        obj.entry("tasks").or_insert_with(|| serde_json::json!([]));
        obj.entry("templates").or_insert_with(|| serde_json::json!([]));
        obj.entry("focusSessions")
            .or_insert_with(|| serde_json::json!([]));
        obj.entry("settingsUpdatedAt").or_insert_with(|| Value::from(0));
        let tombstones_entry = obj
            .entry("tombstones")
            .or_insert_with(|| serde_json::json!({ "tasks": {}, "lists": {}, "templates": {} }));
        if let Some(t_obj) = tombstones_entry.as_object_mut() {
            t_obj.entry("tasks").or_insert_with(|| serde_json::json!({}));
            t_obj.entry("lists").or_insert_with(|| serde_json::json!({}));
            t_obj
                .entry("templates")
                .or_insert_with(|| serde_json::json!({}));
        }

        // Ensure optional v2 task extension fields exist when absent
        if let Some(tasks) = obj.get_mut("tasks").and_then(Value::as_array_mut) {
            for task in tasks.iter_mut() {
                if let Some(t) = task.as_object_mut() {
                    t.entry("dependsOn").or_insert(Value::Null);
                    t.entry("bucket").or_insert_with(|| Value::from("active"));
                    t.entry("timeBlock").or_insert(Value::Null);
                    t.entry("streakCount").or_insert_with(|| Value::from(0));
                    t.entry("lastStreakDate").or_insert(Value::Null);
                }
            }
        }

        // Normalize task v2 fields gently when migrating
        if migrated {
            if let Some(tasks) = obj.get_mut("tasks").and_then(Value::as_array_mut) {
                for (idx, task) in tasks.iter_mut().enumerate() {
                    if let Some(t) = task.as_object_mut() {
                        t.entry("dueTime").or_insert_with(|| Value::from(""));
                        t.entry("snoozedUntil").or_insert(Value::Null);
                        t.entry("notifiedAt").or_insert(Value::Null);
                        t.entry("completedAt").or_insert(Value::Null);
                        t.entry("recurrence").or_insert_with(|| Value::from("none"));
                        t.entry("tags").or_insert_with(|| serde_json::json!([]));
                        t.entry("order").or_insert_with(|| Value::from((idx as i64) * 10));
                        t.entry("subtasks").or_insert_with(|| serde_json::json!([]));
                        if let Some(due) = t.get("due").and_then(Value::as_str) {
                            if !is_valid_due_date(due) {
                                t.insert("due".to_string(), Value::from(""));
                            }
                        } else if t.contains_key("due") {
                            t.insert("due".to_string(), Value::from(""));
                        }
                        if let Some(due_time) = t.get("dueTime").and_then(Value::as_str) {
                            if !is_valid_due_time(due_time) {
                                t.insert("dueTime".to_string(), Value::from(""));
                            }
                        } else if t.contains_key("dueTime") {
                            t.insert("dueTime".to_string(), Value::from(""));
                        }
                        let prio = t
                            .get("priority")
                            .and_then(Value::as_str)
                            .unwrap_or("none");
                        let norm_prio = normalize_priority(prio);
                        t.insert("priority".to_string(), Value::from(norm_prio));
                        let rec = t
                            .get("recurrence")
                            .and_then(Value::as_str)
                            .unwrap_or("none");
                        let norm_rec = normalize_recurrence(rec);
                        t.insert("recurrence".to_string(), Value::from(norm_rec));
                    }
                }
            }
            if let Some(lists) = obj.get_mut("lists").and_then(Value::as_array_mut) {
                for (idx, list) in lists.iter_mut().enumerate() {
                    if let Some(l) = list.as_object_mut() {
                        l.entry("order").or_insert_with(|| Value::from((idx as i64) * 10));
                        let valid_color = l
                            .get("color")
                            .and_then(Value::as_str)
                            .filter(|c| is_valid_list_color(c))
                            .is_some();
                        if !valid_color {
                            l.insert("color".to_string(), Value::from("accent"));
                        }
                    }
                }
            }
        }
    }
    (value, migrated)
}
