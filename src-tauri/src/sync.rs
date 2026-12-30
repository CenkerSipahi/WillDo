use crate::schema::{
    default_v2_document, ensure_v2_defaults, normalize_data_fields, truncate_chars,
    validate_data_payload, MAX_DATA_BYTES,
};
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;
use uuid::Uuid;

pub const GITHUB_API_BASE: &str = "https://api.github.com";
pub const GIST_FILENAME: &str = "willdo-sync-v1.json";
pub const TOKEN_CREATION_URL: &str =
    "https://github.com/settings/tokens/new?scopes=gist&description=WillDo+Sync";
pub const TOMBSTONE_MAX_AGE_MS: i64 = 30 * 24 * 60 * 60 * 1000;
pub const SHARED_SETTING_KEYS: &[&str] = &[
    "skin",
    "density",
    "dailyCapacityMin",
    "pomodoroMinutes",
    "breakMinutes",
    "focusProfile",
    "focusQuietMode",
    "syncIntervalMode",
];
const SYNC_TASK_KEYS: &[&str] = &[
    "id",
    "title",
    "notes",
    "due",
    "dueTime",
    "snoozedUntil",
    "notifiedAt",
    "priority",
    "flagged",
    "listId",
    "completed",
    "completedAt",
    "recurrence",
    "tags",
    "estimateMin",
    "order",
    "subtasks",
    "createdAt",
    "updatedAt",
    "dependsOn",
    "bucket",
    "timeBlock",
    "streakCount",
    "lastStreakDate",
];
#[allow(dead_code)]
pub const LOCAL_SETTING_KEYS: &[&str] = &[
    "autostart",
    "minimizeToTray",
    "globalShortcut",
    "notificationsEnabled",
    "checkUpdatesOnStartup",
    "themeMode",
];

const SYNC_CREDENTIALS_FILENAME: &str = "sync-credentials.json";
const REQUEST_TIMEOUT_SECS: u64 = 10;
const RENAME_RETRIES: usize = 2;
const RENAME_RETRY_DELAY_MS: u64 = 50;
const TOMBSTONE_BUCKETS: &[&str] = &["tasks", "lists", "templates"];

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncCredentials {
    pub token: String,
    pub gist_id: String,
    pub github_login: String,
    pub last_sync_at: Option<String>,
    pub last_etag: Option<String>,
    pub device_id: String,
}

impl fmt::Debug for SyncCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SyncCredentials")
            .field("token", &mask_token(&self.token))
            .field("gist_id", &self.gist_id)
            .field("github_login", &self.github_login)
            .field("last_sync_at", &self.last_sync_at)
            .field("last_etag", &self.last_etag)
            .field("device_id", &self.device_id)
            .finish()
    }
}

#[derive(Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PairingPayload {
    pub token: String,
    pub gist_id: String,
}

impl fmt::Debug for PairingPayload {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PairingPayload")
            .field("token", &mask_token(&self.token))
            .field("gist_id", &self.gist_id)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub connected: bool,
    pub github_login: Option<String>,
    pub gist_id: Option<String>,
    pub last_sync_at: Option<String>,
    pub masked_token: Option<String>,
}

impl SyncStatus {
    pub fn disconnected() -> Self {
        Self {
            connected: false,
            github_login: None,
            gist_id: None,
            last_sync_at: None,
            masked_token: None,
        }
    }

    pub fn from_credentials(creds: &SyncCredentials) -> Self {
        Self {
            connected: true,
            github_login: Some(creds.github_login.clone()),
            gist_id: Some(creds.gist_id.clone()),
            last_sync_at: creds.last_sync_at.clone(),
            masked_token: Some(mask_token(&creds.token)),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MergedSummary {
    pub tasks_added: usize,
    pub tasks_updated: usize,
    pub tasks_deleted: usize,
    pub lists_merged: usize,
    pub templates_merged: usize,
    pub sessions_added: usize,
    pub pushed: bool,
    pub pulled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncConnectStrategy {
    MergeClean,
    ReplaceLocal,
    ReplaceRemote,
}

impl SyncConnectStrategy {
    pub fn from_str_opt(raw: Option<&str>) -> Result<Self, String> {
        match raw.map(str::trim).filter(|s| !s.is_empty()) {
            None | Some("merge_clean") => Ok(Self::MergeClean),
            Some("replace_local") => Ok(Self::ReplaceLocal),
            Some("replace_remote") => Ok(Self::ReplaceRemote),
            Some(_) => Err(
                "Geçersiz eşitleme stratejisi. Geçerli değerler: merge_clean, replace_local, replace_remote."
                    .to_string(),
            ),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncInspectResponse {
    pub github_login: String,
    pub has_remote_gist: bool,
    pub gist_id: Option<String>,
    pub remote_task_count: usize,
    pub remote_list_count: usize,
    pub local_task_count: usize,
    pub local_sample_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConnectResponse {
    pub status: SyncStatus,
    pub data: Value,
    pub merged_summary: MergedSummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncNowResponse {
    pub status: SyncStatus,
    pub up_to_date: bool,
    pub merged_summary: MergedSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

pub enum FetchGistResult {
    NotModified,
    Content { doc: Value, etag: Option<String> },
}

pub struct MergeOutcome {
    pub doc: Value,
    pub local_changed: bool,
    pub remote_changed: bool,
    pub summary: MergedSummary,
}

pub fn sync_credentials_path_for(data_path: &Path) -> PathBuf {
    data_path.with_file_name(SYNC_CREDENTIALS_FILENAME)
}

fn temp_path_for(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_else(|| SYNC_CREDENTIALS_FILENAME.into());
    name.push(".tmp");
    path.with_file_name(name)
}

/// Masks a personal access token for safe display (e.g. `"ghp_••••1234"` or `"••••"`).
pub fn mask_token(token: &str) -> String {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "••••".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    if let Some(prefix) = ["github_pat_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_"]
        .iter()
        .copied()
        .find(|p| trimmed.starts_with(p))
    {
        return format!("{prefix}••••{tail}");
    }
    format!("••••{tail}")
}

/// Strictly validates GitHub token shape (ASCII, no whitespace/control characters).
pub fn validate_token(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("GitHub erişim belirteci (token) boş olamaz.".to_string());
    }
    if trimmed.len() > 256
        || trimmed
            .chars()
            .any(|c| !c.is_ascii() || c.is_control() || c.is_whitespace())
    {
        return Err("Geçersiz token biçimi.".to_string());
    }
    Ok(trimmed.to_string())
}

/// Strictly validates a Gist ID (ASCII alphanumeric only, prevents path traversal).
pub fn validate_gist_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Gist kimliği boş olamaz.".to_string());
    }
    if trimmed.len() > 64 || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("Geçersiz Gist kimliği biçimi. Yalnızca harf ve rakam içermelidir.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn generate_device_id() -> String {
    let suffix: String = Uuid::new_v4().simple().to_string().chars().take(12).collect();
    format!("dev_{suffix}")
}

/// Atomically writes `sync-credentials.json` (`.tmp` + `sync_all` + rename).
/// Credentials are NEVER placed inside `data.json` or uploaded to GitHub.
pub fn save_credentials(path: &Path, creds: &SyncCredentials) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(creds)
        .map_err(|_| "Eşitleme bilgileri JSON biçimine dönüştürülemedi.".to_string())?;

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Eşitleme klasörü oluşturulamadı.".to_string())?;
    }

    let tmp_path = temp_path_for(path);
    {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp_path)
                .map_err(|_| "Geçici eşitleme dosyası oluşturulamadı.".to_string())?
        };
        #[cfg(not(unix))]
        let mut file = fs::File::create(&tmp_path)
            .map_err(|_| "Geçici eşitleme dosyası oluşturulamadı.".to_string())?;
        if file.write_all(serialized.as_bytes()).is_err() || file.sync_all().is_err() {
            let _ = fs::remove_file(&tmp_path);
            return Err("Eşitleme bilgileri dosyaya yazılamadı.".to_string());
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
    Err("Eşitleme bilgileri güncellenemedi.".to_string())
}

pub fn load_credentials(path: &Path) -> Result<Option<SyncCredentials>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let meta = fs::metadata(path).map_err(|_| "Eşitleme bilgileri okunamadı.".to_string())?;
    if meta.len() > 64 * 1024 {
        return Err("Eşitleme bilgileri dosyası beklenenden büyük.".to_string());
    }
    let raw = fs::read_to_string(path).map_err(|_| "Eşitleme bilgileri okunamadı.".to_string())?;
    let creds: SyncCredentials = serde_json::from_str(&raw)
        .map_err(|_| "Eşitleme bilgileri dosyası bozulmuş. Lütfen yeniden bağlanın.".to_string())?;
    if creds.token.trim().is_empty() || creds.gist_id.trim().is_empty() {
        return Err("Eşitleme bilgileri eksik. Lütfen yeniden bağlanın.".to_string());
    }
    validate_gist_id(&creds.gist_id)?;
    Ok(Some(creds))
}

pub fn delete_credentials(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    fs::remove_file(path).map_err(|_| "Eşitleme bağlantısı silinemedi.".to_string())
}

/// Reads validated pairing credentials (`token`, `gistId`) for QR/device pairing.
/// Only succeeds when connected with a non-empty valid token and Gist ID.
pub fn read_pairing_payload(path: &Path) -> Result<PairingPayload, String> {
    let creds = load_credentials(path)?
        .ok_or_else(|| "GitHub eşitleme bağlantısı bulunamadı. Önce bağlantı kurun.".to_string())?;
    let token = validate_token(&creds.token)?;
    let gist_id = validate_gist_id(&creds.gist_id)?;
    Ok(PairingPayload { token, gist_id })
}

/// Builds a sanitized document safe to upload to the user's secret GitHub Gist.
/// Includes ONLY schema v2 task/list/template/session/tombstone fields, `onboarding.userName`,
/// and `SHARED_SETTING_KEYS`. Device-local OS settings and credentials are strictly excluded.
pub fn sanitize_for_sync(doc: &Value) -> Result<Value, String> {
    let (mut normalized, _) = ensure_v2_defaults(doc.clone());
    normalize_data_fields(&mut normalized);
    validate_data_payload(&normalized)?;

    let mut out = Map::new();
    out.insert(
        "schemaVersion".to_string(),
        normalized
            .get("schemaVersion")
            .cloned()
            .unwrap_or_else(|| Value::from(2)),
    );

    let mut onboarding_out = Map::new();
    if let Some(ob) = normalized.get("onboarding").and_then(Value::as_object) {
        if let Some(completed) = ob.get("completed").and_then(Value::as_bool) {
            onboarding_out.insert("completed".to_string(), Value::from(completed));
        }
        if let Some(user_name) = ob.get("userName").and_then(Value::as_str) {
            onboarding_out.insert("userName".to_string(), Value::from(user_name));
        }
    }
    out.insert("onboarding".to_string(), Value::Object(onboarding_out));

    let mut shared_settings = Map::new();
    if let Some(settings) = normalized.get("settings").and_then(Value::as_object) {
        for &key in SHARED_SETTING_KEYS {
            if let Some(val) = settings.get(key) {
                shared_settings.insert(key.to_string(), val.clone());
            }
        }
    }
    out.insert("settings".to_string(), Value::Object(shared_settings));

    out.insert(
        "settingsUpdatedAt".to_string(),
        Value::from(
            normalized
                .get("settingsUpdatedAt")
                .and_then(Value::as_i64)
                .unwrap_or(0),
        ),
    );
    out.insert(
        "lists".to_string(),
        normalized
            .get("lists")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([])),
    );
    let sanitized_tasks: Vec<Value> = normalized
        .get("tasks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|task| {
                    let obj = task.as_object()?;
                    let mut filtered = Map::new();
                    for &key in SYNC_TASK_KEYS {
                        if let Some(val) = obj.get(key) {
                            if key == "timeBlock" {
                                if let Some(tb) = val.as_object() {
                                    let mut clean_tb = Map::new();
                                    for &tb_key in &["startMin", "durationMin"] {
                                        if let Some(tb_val) = tb.get(tb_key) {
                                            clean_tb.insert(tb_key.to_string(), tb_val.clone());
                                        }
                                    }
                                    filtered.insert(key.to_string(), Value::Object(clean_tb));
                                    continue;
                                }
                            }
                            filtered.insert(key.to_string(), val.clone());
                        }
                    }
                    Some(Value::Object(filtered))
                })
                .collect()
        })
        .unwrap_or_default();
    out.insert("tasks".to_string(), Value::Array(sanitized_tasks));
    out.insert(
        "templates".to_string(),
        normalized
            .get("templates")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([])),
    );
    out.insert(
        "focusSessions".to_string(),
        normalized
            .get("focusSessions")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([])),
    );
    out.insert(
        "tombstones".to_string(),
        normalized
            .get("tombstones")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({ "tasks": {}, "lists": {}, "templates": {} })),
    );

    let payload = Value::Object(out);
    validate_data_payload(&payload)?;
    Ok(payload)
}

fn read_tombstone_bucket(doc: &Value, bucket: &str) -> BTreeMap<String, i64> {
    let mut map = BTreeMap::new();
    if let Some(obj) = doc
        .get("tombstones")
        .and_then(|t| t.get(bucket))
        .and_then(Value::as_object)
    {
        for (id, ts_val) in obj {
            let trimmed = id.trim();
            if !trimmed.is_empty() {
                if let Some(ts) = ts_val.as_i64().filter(|n| *n >= 0) {
                    map.insert(trimmed.to_string(), ts);
                }
            }
        }
    }
    map
}

fn read_item_map(doc: &Value, key: &str) -> (Vec<String>, BTreeMap<String, Value>) {
    let mut order = Vec::new();
    let mut map = BTreeMap::new();
    if let Some(arr) = doc.get(key).and_then(Value::as_array) {
        for item in arr {
            if let Some(id) = item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let id_str = id.to_string();
                if !map.contains_key(&id_str) {
                    order.push(id_str.clone());
                }
                map.insert(id_str, item.clone());
            }
        }
    }
    (order, map)
}

fn item_updated_at(item: &Value) -> i64 {
    item.get("updatedAt")
        .and_then(Value::as_i64)
        .filter(|n| *n >= 0)
        .unwrap_or(0)
}

fn canonical_json(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_default()
}

fn deterministic_pick(a: &Value, b: &Value) -> Value {
    if canonical_json(b) > canonical_json(a) {
        b.clone()
    } else {
        a.clone()
    }
}

fn item_sort_key(item: &Value) -> (i64, String) {
    let order = item.get("order").and_then(Value::as_i64).unwrap_or(0);
    let id = item
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    (order, id)
}

struct CollectionMergeResult {
    items: Vec<Value>,
    tombstones: BTreeMap<String, i64>,
    local_changed: bool,
    remote_changed: bool,
    added_from_remote: usize,
    updated_from_remote: usize,
    deleted_locally: usize,
}

fn merge_collection(
    local: &Value,
    remote: &Value,
    bucket: &str,
    now_ms: i64,
) -> CollectionMergeResult {
    let (local_order, local_map) = read_item_map(local, bucket);
    let (_remote_order, remote_map) = read_item_map(remote, bucket);
    let local_tombs = read_tombstone_bucket(local, bucket);
    let remote_tombs = read_tombstone_bucket(remote, bucket);

    // Combine tombstones (max timestamp per id) and prune entries older than 30 days.
    let mut merged_tombs = BTreeMap::new();
    let mut all_tomb_ids = BTreeSet::new();
    all_tomb_ids.extend(local_tombs.keys().cloned());
    all_tomb_ids.extend(remote_tombs.keys().cloned());
    for id in all_tomb_ids {
        let l_ts = local_tombs.get(&id).copied();
        let r_ts = remote_tombs.get(&id).copied();
        let max_ts = match (l_ts, r_ts) {
            (Some(a), Some(b)) => a.max(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => continue,
        };
        if now_ms.saturating_sub(max_ts) <= TOMBSTONE_MAX_AGE_MS {
            merged_tombs.insert(id, max_ts);
        }
    }

    let mut all_item_ids = BTreeSet::new();
    all_item_ids.extend(local_map.keys().cloned());
    all_item_ids.extend(remote_map.keys().cloned());

    let mut winners: BTreeMap<String, Value> = BTreeMap::new();
    let mut local_changed = false;
    let mut remote_changed = false;
    let mut added_from_remote = 0usize;
    let mut updated_from_remote = 0usize;
    let mut deleted_locally = 0usize;

    for id in all_item_ids {
        let tomb_ts = merged_tombs.get(&id).copied();
        match (local_map.get(&id), remote_map.get(&id)) {
            (Some(l_item), Some(r_item)) => {
                let l_ts = item_updated_at(l_item);
                let r_ts = item_updated_at(r_item);
                let max_ts = l_ts.max(r_ts);

                if let Some(t_ts) = tomb_ts {
                    if t_ts >= max_ts {
                        local_changed = true;
                        remote_changed = true;
                        deleted_locally += 1;
                        continue;
                    }
                    // Newer edit / Undo resurrection beats older tombstone.
                    merged_tombs.remove(&id);
                }

                let winner = if r_ts > l_ts {
                    r_item.clone()
                } else if l_ts > r_ts {
                    l_item.clone()
                } else {
                    deterministic_pick(l_item, r_item)
                };

                if &winner != l_item {
                    local_changed = true;
                    updated_from_remote += 1;
                }
                if &winner != r_item {
                    remote_changed = true;
                }
                winners.insert(id, winner);
            }
            (Some(l_item), None) => {
                let l_ts = item_updated_at(l_item);
                if let Some(t_ts) = tomb_ts {
                    if t_ts >= l_ts {
                        local_changed = true;
                        deleted_locally += 1;
                        continue;
                    }
                    merged_tombs.remove(&id);
                }
                remote_changed = true;
                winners.insert(id, l_item.clone());
            }
            (None, Some(r_item)) => {
                let r_ts = item_updated_at(r_item);
                if let Some(t_ts) = tomb_ts {
                    if t_ts >= r_ts {
                        remote_changed = true;
                        continue;
                    }
                    merged_tombs.remove(&id);
                }
                local_changed = true;
                added_from_remote += 1;
                winners.insert(id, r_item.clone());
            }
            (None, None) => unreachable!(),
        }
    }

    // Propagate non-expired tombstones across sides.
    for (id, ts) in &merged_tombs {
        match local_tombs.get(id).copied() {
            Some(l_ts) if l_ts >= *ts => {}
            _ => local_changed = true,
        }
        match remote_tombs.get(id).copied() {
            Some(r_ts) if r_ts >= *ts => {}
            _ => remote_changed = true,
        }
    }

    // Preserve local order for retained items, then append new remote items deterministically.
    let mut items = Vec::with_capacity(winners.len());
    for id in local_order {
        if let Some(item) = winners.remove(&id) {
            items.push(item);
        }
    }
    let mut extra_remote: Vec<Value> = winners.into_values().collect();
    extra_remote.sort_by_key(item_sort_key);
    items.extend(extra_remote);

    CollectionMergeResult {
        items,
        tombstones: merged_tombs,
        local_changed,
        remote_changed,
        added_from_remote,
        updated_from_remote,
        deleted_locally,
    }
}

fn session_started_key(session: &Value) -> (i64, String) {
    match session.get("startedAt") {
        Some(Value::Number(n)) => (n.as_i64().unwrap_or(0), String::new()),
        Some(Value::String(s)) => {
            if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
                (dt.timestamp_millis(), s.clone())
            } else {
                (0, s.clone())
            }
        }
        _ => (0, String::new()),
    }
}

fn merge_focus_sessions(local: &Value, remote: &Value) -> (Vec<Value>, bool, bool, usize) {
    let mut local_keys = BTreeSet::new();
    let mut remote_keys = BTreeSet::new();
    let mut map: BTreeMap<String, Value> = BTreeMap::new();

    if let Some(arr) = local.get("focusSessions").and_then(Value::as_array) {
        for s in arr {
            let key = s
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|k| !k.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("_anon_{}", canonical_json(s)));
            local_keys.insert(key.clone());
            map.insert(key, s.clone());
        }
    }

    let mut added_from_remote = 0usize;
    if let Some(arr) = remote.get("focusSessions").and_then(Value::as_array) {
        for s in arr {
            let key = s
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|k| !k.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("_anon_{}", canonical_json(s)));
            remote_keys.insert(key.clone());
            if !map.contains_key(&key) {
                added_from_remote += 1;
                map.insert(key, s.clone());
            }
        }
    }

    let local_changed = added_from_remote > 0;
    let remote_changed = local_keys.iter().any(|k| !remote_keys.contains(k));

    let mut sessions: Vec<Value> = map.into_values().collect();
    sessions.sort_by_key(session_started_key);

    (sessions, local_changed, remote_changed, added_from_remote)
}

/// Returns `true` for onboarding sample tasks whose `id` begins with `"t_sample_"`.
pub fn is_sample_task(task: &Value) -> bool {
    task.get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(|id| id.starts_with("t_sample_"))
        .unwrap_or(false)
}

/// Removes onboarding sample tasks (`t_sample_*`) from the `tasks` array without creating
/// tombstones, so remote user data is never polluted or marked deleted.
pub fn strip_sample_tasks(doc: &Value) -> Value {
    let mut out = doc.clone();
    if let Some(tasks) = out.get_mut("tasks").and_then(Value::as_array_mut) {
        tasks.retain(|t| !is_sample_task(t));
    }
    out
}

/// Builds a valid v2 document adopting remote synced data (`lists`, `tasks`, `templates`,
/// `focusSessions`, `tombstones`, `settingsUpdatedAt`, allowlisted `onboarding`, and
/// `SHARED_SETTING_KEYS`), while preserving `local`'s `LOCAL_SETTING_KEYS` and completed
/// onboarding state.
pub fn replace_local_with_remote(local: &Value, remote: &Value) -> Value {
    let (local_v2, _) = ensure_v2_defaults(local.clone());
    let (remote_v2, _) = ensure_v2_defaults(remote.clone());
    let defaults = default_v2_document();

    let mut settings = defaults["settings"].as_object().cloned().unwrap_or_default();
    if let Some(r_settings) = remote_v2.get("settings").and_then(Value::as_object) {
        for &key in SHARED_SETTING_KEYS {
            if let Some(val) = r_settings.get(key) {
                settings.insert(key.to_string(), val.clone());
            }
        }
    }
    if let Some(l_settings) = local_v2.get("settings").and_then(Value::as_object) {
        for &key in LOCAL_SETTING_KEYS {
            if let Some(val) = l_settings.get(key) {
                settings.insert(key.to_string(), val.clone());
            }
        }
    }

    let local_ob = local_v2.get("onboarding").and_then(Value::as_object);
    let remote_ob = remote_v2.get("onboarding").and_then(Value::as_object);
    let local_completed = local_ob
        .and_then(|o| o.get("completed"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let remote_completed = remote_ob
        .and_then(|o| o.get("completed"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let user_name = remote_ob
        .and_then(|o| o.get("userName"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(s, 60))
        .unwrap_or_else(|| {
            local_ob
                .and_then(|o| o.get("userName"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        });
    let onboarding = serde_json::json!({
        "completed": local_completed || remote_completed,
        "userName": user_name,
    });

    let lists = remote_v2
        .get("lists")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .cloned()
        .unwrap_or_else(|| defaults["lists"].as_array().cloned().unwrap_or_default());

    let mut out = serde_json::json!({
        "schemaVersion": 2,
        "onboarding": onboarding,
        "settings": Value::Object(settings),
        "settingsUpdatedAt": remote_v2
            .get("settingsUpdatedAt")
            .and_then(Value::as_i64)
            .filter(|n| *n >= 0)
            .unwrap_or(0),
        "lists": Value::Array(lists),
        "tasks": remote_v2
            .get("tasks")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([])),
        "templates": remote_v2
            .get("templates")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([])),
        "focusSessions": remote_v2
            .get("focusSessions")
            .cloned()
            .unwrap_or_else(|| serde_json::json!([])),
        "tombstones": remote_v2
            .get("tombstones")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({ "tasks": {}, "lists": {}, "templates": {} })),
    });

    let (mut normalized, _) = ensure_v2_defaults(std::mem::take(&mut out));
    normalize_data_fields(&mut normalized);
    normalized
}

/// Pure, deterministic CRDT-like merge of `local` and `remote` WillDo schema v2 documents.
/// - `tasks`, `lists`, `templates`: item-level union by `id` with `updatedAt` LWW and 30-day tombstones.
/// - `focusSessions`: deduplicated union by `id`, sorted by `startedAt`.
/// - Shared settings + `onboarding.userName`: merged by `settingsUpdatedAt` LWW.
/// - Device-local OS settings (`autostart`, `minimizeToTray`, `globalShortcut`, `notificationsEnabled`,
///   `checkUpdatesOnStartup`, `themeMode`) are strictly preserved from `local`.
pub fn merge_documents_detailed(local: &Value, remote: &Value, now_ms: i64) -> MergeOutcome {
    let (local_v2, _) = ensure_v2_defaults(local.clone());
    let (remote_v2, _) = ensure_v2_defaults(remote.clone());

    let mut local_changed = false;
    let mut remote_changed = false;

    let mut lists_res = merge_collection(&local_v2, &remote_v2, "lists", now_ms);
    if lists_res.items.is_empty() {
        let fallback_lists = default_v2_document()["lists"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        lists_res.items = fallback_lists;
        lists_res.local_changed = true;
        lists_res.remote_changed = true;
    }

    let tasks_res = merge_collection(&local_v2, &remote_v2, "tasks", now_ms);
    let templates_res = merge_collection(&local_v2, &remote_v2, "templates", now_ms);
    let (sessions, sess_local_changed, sess_remote_changed, sessions_added) =
        merge_focus_sessions(&local_v2, &remote_v2);

    local_changed |= lists_res.local_changed
        || tasks_res.local_changed
        || templates_res.local_changed
        || sess_local_changed;
    remote_changed |= lists_res.remote_changed
        || tasks_res.remote_changed
        || templates_res.remote_changed
        || sess_remote_changed;

    // Merge shared settings and onboarding.userName by settingsUpdatedAt LWW.
    let local_s_ts = local_v2
        .get("settingsUpdatedAt")
        .and_then(Value::as_i64)
        .filter(|n| *n >= 0)
        .unwrap_or(0);
    let remote_s_ts = remote_v2
        .get("settingsUpdatedAt")
        .and_then(Value::as_i64)
        .filter(|n| *n >= 0)
        .unwrap_or(0);

    let mut merged_settings = local_v2
        .get("settings")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let remote_settings = remote_v2.get("settings").and_then(Value::as_object);

    let mut merged_onboarding = local_v2
        .get("onboarding")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let remote_onboarding = remote_v2.get("onboarding").and_then(Value::as_object);

    let merged_settings_updated_at = if remote_s_ts > local_s_ts {
        if let Some(r_settings) = remote_settings {
            for &key in SHARED_SETTING_KEYS {
                if let Some(r_val) = r_settings.get(key) {
                    if merged_settings.get(key) != Some(r_val) {
                        merged_settings.insert(key.to_string(), r_val.clone());
                    }
                }
            }
        }
        if let Some(r_ob) = remote_onboarding {
            if let Some(r_name) = r_ob.get("userName").and_then(Value::as_str) {
                merged_onboarding.insert("userName".to_string(), Value::from(r_name));
            }
        }
        local_changed = true;
        remote_s_ts
    } else if local_s_ts > remote_s_ts {
        remote_changed = true;
        local_s_ts
    } else {
        // Exact tie: preserve local values, only push if remote is missing a shared key.
        if let Some(r_settings) = remote_settings {
            if SHARED_SETTING_KEYS
                .iter()
                .any(|&k| merged_settings.contains_key(k) && !r_settings.contains_key(k))
            {
                remote_changed = true;
            }
        }
        local_s_ts
    };

    let mut tombstones_obj = Map::new();
    for (name, map) in [
        ("tasks", tasks_res.tombstones),
        ("lists", lists_res.tombstones),
        ("templates", templates_res.tombstones),
    ] {
        let mut bucket = Map::new();
        for (id, ts) in map {
            bucket.insert(id, Value::from(ts));
        }
        tombstones_obj.insert(name.to_string(), Value::Object(bucket));
    }

    let mut out = local_v2.as_object().cloned().unwrap_or_default();
    out.insert("schemaVersion".to_string(), Value::from(2));
    out.insert("onboarding".to_string(), Value::Object(merged_onboarding));
    out.insert("settings".to_string(), Value::Object(merged_settings));
    out.insert(
        "settingsUpdatedAt".to_string(),
        Value::from(merged_settings_updated_at),
    );
    out.insert("lists".to_string(), Value::Array(lists_res.items));
    out.insert("tasks".to_string(), Value::Array(tasks_res.items));
    out.insert("templates".to_string(), Value::Array(templates_res.items));
    out.insert("focusSessions".to_string(), Value::Array(sessions));
    out.insert("tombstones".to_string(), Value::Object(tombstones_obj));

    let summary = MergedSummary {
        tasks_added: tasks_res.added_from_remote,
        tasks_updated: tasks_res.updated_from_remote,
        tasks_deleted: tasks_res.deleted_locally,
        lists_merged: lists_res.added_from_remote + lists_res.updated_from_remote + lists_res.deleted_locally,
        templates_merged: templates_res.added_from_remote
            + templates_res.updated_from_remote
            + templates_res.deleted_locally,
        sessions_added,
        pushed: remote_changed,
        pulled: local_changed,
    };

    MergeOutcome {
        doc: Value::Object(out),
        local_changed,
        remote_changed,
        summary,
    }
}

/// Convenience wrapper matching `(merged_doc, local_changed, remote_changed)`.
#[allow(dead_code)]
pub fn merge_documents(local: &Value, remote: &Value, now_ms: i64) -> (Value, bool, bool) {
    let outcome = merge_documents_detailed(local, remote, now_ms);
    (outcome.doc, outcome.local_changed, outcome.remote_changed)
}

fn value_timestamp_ms(v: Option<&Value>) -> Option<i64> {
    match v {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(s)) => DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|dt| dt.timestamp_millis()),
        _ => None,
    }
}

/// Checks whether `local` contains any edit/tombstone/session newer than `last_sync_ms`.
/// Used on HTTP `304 Not Modified` so local edits are still pushed even when remote is unchanged.
pub fn has_local_changes_since(local: &Value, last_sync_ms: Option<i64>) -> bool {
    let Some(since) = last_sync_ms else {
        return true;
    };

    if let Some(s_ts) = value_timestamp_ms(local.get("settingsUpdatedAt")) {
        if s_ts > since {
            return true;
        }
    }

    for &bucket in TOMBSTONE_BUCKETS {
        if let Some(arr) = local.get(bucket).and_then(Value::as_array) {
            for item in arr {
                if let Some(ts) = value_timestamp_ms(item.get("updatedAt")) {
                    if ts > since {
                        return true;
                    }
                }
                if let Some(ts) = value_timestamp_ms(item.get("createdAt")) {
                    if ts > since {
                        return true;
                    }
                }
            }
        }
        if let Some(obj) = local
            .get("tombstones")
            .and_then(|t| t.get(bucket))
            .and_then(Value::as_object)
        {
            for ts_val in obj.values() {
                if let Some(ts) = ts_val.as_i64() {
                    if ts > since {
                        return true;
                    }
                }
            }
        }
    }

    if let Some(sessions) = local.get("focusSessions").and_then(Value::as_array) {
        for s in sessions {
            if let Some(ts) = value_timestamp_ms(s.get("endedAt"))
                .or_else(|| value_timestamp_ms(s.get("startedAt")))
            {
                if ts > since {
                    return true;
                }
            }
        }
    }

    false
}

fn build_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .redirects(0)
        .build()
}

fn user_agent() -> String {
    format!("WillDo/{}", env!("CARGO_PKG_VERSION"))
}

fn apply_github_headers(req: ureq::Request, token: &str) -> ureq::Request {
    req.set("Authorization", &format!("Bearer {token}"))
        .set("User-Agent", &user_agent())
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28")
}

fn map_http_error(err: ureq::Error, not_found_msg: &str) -> String {
    match err {
        ureq::Error::Status(401, _) => {
            "GitHub token geçersiz veya süresi dolmuş. Lütfen yeni bir token girin.".to_string()
        }
        ureq::Error::Status(403, _) => {
            "GitHub erişim izni yetersiz veya istek sınırına ulaşıldı. Token'ın 'gist' yetkisini kontrol edin.".to_string()
        }
        ureq::Error::Status(404, _) => not_found_msg.to_string(),
        ureq::Error::Status(422, _) => {
            "GitHub isteği doğrulanamadı. Gist içeriğini veya kimliğini kontrol edin.".to_string()
        }
        ureq::Error::Status(429, _) => {
            "GitHub istek sınırına ulaşıldı. Lütfen biraz sonra tekrar deneyin.".to_string()
        }
        ureq::Error::Status(code, _) => {
            format!("GitHub sunucusundan beklenmeyen yanıt alındı (HTTP {code}).")
        }
        ureq::Error::Transport(_) => {
            "GitHub'a bağlanılamadı. İnternet bağlantınızı kontrol edin.".to_string()
        }
    }
}

fn extract_etag(resp: &ureq::Response) -> Option<String> {
    resp.header("ETag")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

/// Verifies the token against `GET /user` and returns the GitHub login name.
/// For classic PATs (`X-OAuth-Scopes` header present), verifies the `"gist"` scope exists.
/// Fine-grained PATs omit `X-OAuth-Scopes`, so they are allowed through.
pub fn verify_github_user(token: &str) -> Result<String, String> {
    let agent = build_agent();
    let url = format!("{GITHUB_API_BASE}/user");
    let resp = apply_github_headers(agent.get(&url), token)
        .call()
        .map_err(|e| map_http_error(e, "GitHub kullanıcı bilgisi alınamadı."))?;

    if let Some(scopes_header) = resp.header("X-OAuth-Scopes") {
        let has_gist = scopes_header
            .split(',')
            .map(str::trim)
            .any(|scope| scope == "gist");
        if !has_gist {
            return Err(
                "Bu token 'gist' yetkisine sahip değil. Lütfen 'gist' kapsamlı bir token oluşturun."
                    .to_string(),
            );
        }
    }

    let body: Value = resp
        .into_json()
        .map_err(|_| "GitHub kullanıcı yanıtı okunamadı.".to_string())?;
    let login = body
        .get("login")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub kullanıcı adı okunamadı.".to_string())?;

    Ok(login.to_string())
}

/// Searches the user's first 100 gists for an existing secret Gist containing `willdo-sync-v1.json`.
pub fn find_existing_gist(token: &str) -> Result<Option<String>, String> {
    let agent = build_agent();
    let url = format!("{GITHUB_API_BASE}/gists?per_page=100");
    let resp = apply_github_headers(agent.get(&url), token)
        .call()
        .map_err(|e| map_http_error(e, "GitHub Gist listesi alınamadı."))?;

    let gists: Value = resp
        .into_json()
        .map_err(|_| "GitHub Gist listesi okunamadı.".to_string())?;
    let Some(arr) = gists.as_array() else {
        return Ok(None);
    };

    for gist in arr {
        let is_public = gist.get("public").and_then(Value::as_bool).unwrap_or(true);
        if is_public {
            continue;
        }
        let has_file = gist
            .get("files")
            .and_then(Value::as_object)
            .map(|files| files.contains_key(GIST_FILENAME))
            .unwrap_or(false);
        if has_file {
            if let Some(id_raw) = gist.get("id").and_then(Value::as_str) {
                if let Ok(valid_id) = validate_gist_id(id_raw) {
                    return Ok(Some(valid_id));
                }
            }
        }
    }

    Ok(None)
}

/// Creates a new secret Gist (`public: false`) with sanitized WillDo sync data.
pub fn create_secret_gist(token: &str, doc: &Value) -> Result<(String, Option<String>), String> {
    let sanitized = sanitize_for_sync(doc)?;
    let content = serde_json::to_string_pretty(&sanitized)
        .map_err(|_| "Eşitleme verisi hazırlanamadı.".to_string())?;
    if content.len() > MAX_DATA_BYTES {
        return Err("Eşitlenecek veri 10 MiB sınırını aşıyor.".to_string());
    }

    let payload = serde_json::json!({
        "description": "WillDo Sync Data",
        "public": false,
        "files": {
            GIST_FILENAME: {
                "content": content
            }
        }
    });

    let agent = build_agent();
    let url = format!("{GITHUB_API_BASE}/gists");
    let resp = apply_github_headers(agent.post(&url), token)
        .send_json(payload)
        .map_err(|e| map_http_error(e, "Gizli Gist oluşturulamadı."))?;

    let etag = extract_etag(&resp);
    let body: Value = resp
        .into_json()
        .map_err(|_| "Oluşturulan Gist yanıtı okunamadı.".to_string())?;
    let id_raw = body
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Oluşturulan Gist kimliği alınamadı.".to_string())?;
    let id = validate_gist_id(id_raw)?;

    Ok((id, etag))
}

/// Fetches a secret Gist with optional `If-None-Match` ETag header.
pub fn fetch_gist(
    token: &str,
    gist_id: &str,
    etag: Option<&str>,
) -> Result<FetchGistResult, String> {
    let valid_id = validate_gist_id(gist_id)?;
    let agent = build_agent();
    let url = format!("{GITHUB_API_BASE}/gists/{valid_id}");
    let mut req = apply_github_headers(agent.get(&url), token);
    if let Some(tag) = etag.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.set("If-None-Match", tag);
    }

    let resp = req
        .call()
        .map_err(|e| map_http_error(e, "Belirtilen gizli Gist bulunamadı."))?;

    if resp.status() == 304 {
        return Ok(FetchGistResult::NotModified);
    }

    let new_etag = extract_etag(&resp);
    let body: Value = resp
        .into_json()
        .map_err(|_| "Gist içeriği okunamadı.".to_string())?;

    if body.get("public").and_then(Value::as_bool) != Some(false) {
        return Err(
            "Güvenlik nedeniyle yalnızca gizli (secret) Gist kullanılabilir.".to_string(),
        );
    }

    let file_obj = body
        .get("files")
        .and_then(Value::as_object)
        .and_then(|files| files.get(GIST_FILENAME))
        .and_then(Value::as_object)
        .ok_or_else(|| {
            format!("Gist içinde '{GIST_FILENAME}' eşitleme dosyası bulunamadı.")
        })?;

    if file_obj.get("truncated").and_then(Value::as_bool) == Some(true) {
        return Err(
            "Gist dosyası GitHub boyut sınırını aştığı için kesilmiş; eşitleme durduruldu."
                .to_string(),
        );
    }

    let content_str = file_obj
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| "Gist eşitleme dosyası içeriği boş veya okunamıyor.".to_string())?;

    if content_str.len() > MAX_DATA_BYTES {
        return Err("Uzak eşitleme verisi 10 MiB sınırını aşıyor.".to_string());
    }

    let parsed: Value = serde_json::from_str(content_str)
        .map_err(|_| "Uzak eşitleme dosyası geçerli bir JSON biçiminde değil.".to_string())?;
    let (mut doc, _) = ensure_v2_defaults(parsed);
    normalize_data_fields(&mut doc);
    validate_data_payload(&doc)?;

    Ok(FetchGistResult::Content {
        doc,
        etag: new_etag,
    })
}

/// Updates an existing secret Gist with sanitized WillDo sync data.
pub fn update_secret_gist(
    token: &str,
    gist_id: &str,
    doc: &Value,
) -> Result<Option<String>, String> {
    let valid_id = validate_gist_id(gist_id)?;
    let sanitized = sanitize_for_sync(doc)?;
    let content = serde_json::to_string_pretty(&sanitized)
        .map_err(|_| "Eşitleme verisi hazırlanamadı.".to_string())?;
    if content.len() > MAX_DATA_BYTES {
        return Err("Eşitlenecek veri 10 MiB sınırını aşıyor.".to_string());
    }

    let payload = serde_json::json!({
        "files": {
            GIST_FILENAME: {
                "content": content
            }
        }
    });

    let agent = build_agent();
    let url = format!("{GITHUB_API_BASE}/gists/{valid_id}");
    let resp = apply_github_headers(agent.patch(&url), token)
        .send_json(payload)
        .map_err(|e| map_http_error(e, "Gizli Gist güncellenemedi."))?;

    Ok(extract_etag(&resp))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::default_v2_document;
    use chrono::Utc;

    fn temp_creds_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "willdo_sync_test_{}_{}",
            name,
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.join(SYNC_CREDENTIALS_FILENAME)
    }

    fn cleanup_temp(path: &Path) {
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    fn task(id: &str, title: &str, updated_at: i64) -> Value {
        serde_json::json!({
            "id": id,
            "title": title,
            "notes": "",
            "due": "",
            "dueTime": "",
            "priority": "none",
            "flagged": false,
            "listId": "personal",
            "completed": false,
            "recurrence": "none",
            "tags": [],
            "order": 0,
            "subtasks": [],
            "updatedAt": updated_at
        })
    }

    #[test]
    fn merge_parallel_additions_from_pc_and_android() {
        let mut local = default_v2_document();
        local["tasks"] = serde_json::json!([task("t_pc", "PC görevi", 1000)]);

        let mut remote = default_v2_document();
        remote["tasks"] = serde_json::json!([task("t_and", "Android görevi", 1100)]);

        let res = merge_documents_detailed(&local, &remote, 2000);
        assert!(res.local_changed);
        assert!(res.remote_changed);
        assert_eq!(res.summary.tasks_added, 1);

        let ids: BTreeSet<&str> = res.doc["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap())
            .collect();
        assert!(ids.contains("t_pc"));
        assert!(ids.contains("t_and"));
    }

    #[test]
    fn merge_updated_at_conflict_newer_wins_and_tie_is_deterministic() {
        let mut local = default_v2_document();
        local["tasks"] = serde_json::json!([task("t1", "Eski", 1000)]);

        let mut remote = default_v2_document();
        remote["tasks"] = serde_json::json!([task("t1", "Yeni", 2000)]);

        let res1 = merge_documents_detailed(&local, &remote, 3000);
        assert_eq!(res1.doc["tasks"][0]["title"], "Yeni");
        assert!(res1.local_changed);
        assert!(!res1.remote_changed);
        assert_eq!(res1.summary.tasks_updated, 1);

        // Reverse arguments -> identical winner
        let res2 = merge_documents_detailed(&remote, &local, 3000);
        assert_eq!(res2.doc["tasks"][0]["title"], "Yeni");
        assert!(!res2.local_changed);
        assert!(res2.remote_changed);

        // Equal updatedAt tie-break is commutative (same winner regardless of side)
        let mut a = default_v2_document();
        a["tasks"] = serde_json::json!([task("t_tie", "Alfa", 5000)]);
        let mut b = default_v2_document();
        b["tasks"] = serde_json::json!([task("t_tie", "Beta", 5000)]);
        let ab = merge_documents_detailed(&a, &b, 6000);
        let ba = merge_documents_detailed(&b, &a, 6000);
        assert_eq!(ab.doc["tasks"][0]["title"], ba.doc["tasks"][0]["title"]);
    }

    #[test]
    fn merge_tombstone_wins_over_older_item_and_newer_resurrection_wins() {
        let now = 10_000_000;
        let mut local = default_v2_document();
        local["tasks"] = serde_json::json!([
            task("t_del", "Silinecek", 1000),
            task("t_revive", "Geri gelen", 5000),
        ]);

        let mut remote = default_v2_document();
        remote["tombstones"]["tasks"] = serde_json::json!({
            "t_del": 2000,
            "t_revive": 3000,
        });

        let res = merge_documents_detailed(&local, &remote, now);
        let tasks = res.doc["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0]["id"], "t_revive");
        assert_eq!(res.summary.tasks_deleted, 1);
        assert!(res.local_changed);
        assert!(res.remote_changed);

        // Resurrected tombstone should be removed; deletion tombstone retained.
        let tombs = res.doc["tombstones"]["tasks"].as_object().unwrap();
        assert_eq!(tombs.get("t_del").and_then(Value::as_i64), Some(2000));
        assert!(!tombs.contains_key("t_revive"));
    }

    #[test]
    fn merge_prunes_tombstones_older_than_30_days() {
        let now = 100 * 24 * 60 * 60 * 1000;
        let expired_ts = now - TOMBSTONE_MAX_AGE_MS - 1;
        let fresh_ts = now - TOMBSTONE_MAX_AGE_MS + 1000;

        let mut local = default_v2_document();
        local["tombstones"]["tasks"] = serde_json::json!({
            "t_old": expired_ts,
            "t_fresh": fresh_ts,
        });
        let remote = default_v2_document();

        let (merged, _, _) = merge_documents(&local, &remote, now);
        let tombs = merged["tombstones"]["tasks"].as_object().unwrap();
        assert!(!tombs.contains_key("t_old"));
        assert_eq!(tombs.get("t_fresh").and_then(Value::as_i64), Some(fresh_ts));
    }

    #[test]
    fn merge_preserves_device_local_settings_and_syncs_shared_settings() {
        let mut local = default_v2_document();
        local["settings"]["autostart"] = Value::from(true);
        local["settings"]["minimizeToTray"] = Value::from(false);
        local["settings"]["globalShortcut"] = Value::from("Control+Alt+W");
        local["settings"]["notificationsEnabled"] = Value::from(false);
        local["settings"]["checkUpdatesOnStartup"] = Value::from(false);
        local["settings"]["skin"] = Value::from("apple-hig");
        local["settings"]["pomodoroMinutes"] = Value::from(25);
        local["onboarding"]["userName"] = Value::from("Eski Ad");
        local["settingsUpdatedAt"] = Value::from(1000);

        let mut remote = default_v2_document();
        remote["settings"]["autostart"] = Value::from(false);
        remote["settings"]["minimizeToTray"] = Value::from(true);
        remote["settings"]["globalShortcut"] = Value::from("CommandOrControl+Shift+Space");
        remote["settings"]["notificationsEnabled"] = Value::from(true);
        remote["settings"]["checkUpdatesOnStartup"] = Value::from(true);
        remote["settings"]["skin"] = Value::from("paper-ink");
        remote["settings"]["density"] = Value::from("compact");
        remote["settings"]["pomodoroMinutes"] = Value::from(50);
        remote["settings"]["breakMinutes"] = Value::from(10);
        remote["settings"]["focusProfile"] = Value::from("50-10");
        remote["settings"]["dailyCapacityMin"] = Value::from(480);
        remote["settings"]["focusQuietMode"] = Value::from(false);
        remote["onboarding"]["userName"] = Value::from("Cenker");
        remote["settingsUpdatedAt"] = Value::from(5000);

        let (merged, local_changed, remote_changed) = merge_documents(&local, &remote, 6000);
        assert!(local_changed);
        assert!(!remote_changed);

        // Shared settings synced from newer remote
        assert_eq!(merged["settings"]["skin"], "paper-ink");
        assert_eq!(merged["settings"]["density"], "compact");
        assert_eq!(merged["settings"]["pomodoroMinutes"], 50);
        assert_eq!(merged["settings"]["breakMinutes"], 10);
        assert_eq!(merged["settings"]["focusProfile"], "50-10");
        assert_eq!(merged["settings"]["dailyCapacityMin"], 480);
        assert_eq!(merged["settings"]["focusQuietMode"], false);
        assert_eq!(merged["onboarding"]["userName"], "Cenker");
        assert_eq!(merged["settingsUpdatedAt"], 5000);

        // Device-local settings strictly preserved from local
        assert_eq!(merged["settings"]["autostart"], true);
        assert_eq!(merged["settings"]["minimizeToTray"], false);
        assert_eq!(merged["settings"]["globalShortcut"], "Control+Alt+W");
        assert_eq!(merged["settings"]["notificationsEnabled"], false);
        assert_eq!(merged["settings"]["checkUpdatesOnStartup"], false);
    }

    #[test]
    fn merge_focus_sessions_dedup_union_and_sort_by_started_at() {
        let mut local = default_v2_document();
        local["focusSessions"] = serde_json::json!([
            { "id": "fs_2", "startedAt": 2000, "durationMin": 25 },
            { "id": "fs_1", "startedAt": 1000, "durationMin": 25 },
        ]);

        let mut remote = default_v2_document();
        remote["focusSessions"] = serde_json::json!([
            { "id": "fs_2", "startedAt": 2000, "durationMin": 25 },
            { "id": "fs_3", "startedAt": 1500, "durationMin": 50 },
        ]);

        let res = merge_documents_detailed(&local, &remote, 5000);
        assert!(res.local_changed);
        assert!(res.remote_changed);
        assert_eq!(res.summary.sessions_added, 1);

        let ids: Vec<&str> = res.doc["focusSessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["fs_1", "fs_3", "fs_2"]);
    }

    #[test]
    fn merge_never_leaves_lists_empty() {
        let mut local = default_v2_document();
        local["lists"] = serde_json::json!([{ "id": "l1", "name": "Tek", "color": "accent", "order": 0, "updatedAt": 100 }]);
        local["tombstones"]["lists"] = serde_json::json!({ "l1": 200 });
        let mut remote = default_v2_document();
        remote["lists"] = serde_json::json!([]);

        let (merged, _, _) = merge_documents(&local, &remote, 300);
        assert!(!merged["lists"].as_array().unwrap().is_empty());
    }

    #[test]
    fn sanitize_for_sync_excludes_local_settings_and_credentials() {
        let mut doc = default_v2_document();
        doc["settings"]["autostart"] = Value::from(true);
        doc["settings"]["globalShortcut"] = Value::from("Alt+Space");
        doc["syncToken"] = Value::from("ghp_should_never_leak");

        let sanitized = sanitize_for_sync(&doc).unwrap();
        assert!(sanitized.get("syncToken").is_none());
        let settings = sanitized["settings"].as_object().unwrap();
        for local_key in LOCAL_SETTING_KEYS {
            assert!(!settings.contains_key(*local_key));
        }
        assert!(settings.contains_key("skin"));
        assert!(settings.contains_key("pomodoroMinutes"));
    }

    #[test]
    fn credentials_atomic_save_load_delete_and_mask_token() {
        let path = temp_creds_path("roundtrip");
        assert!(load_credentials(&path).unwrap().is_none());

        let creds = SyncCredentials {
            token: "ghp_1234567890abcdef1234".to_string(),
            gist_id: "a1b2c3d4e5f6".to_string(),
            github_login: "cenker".to_string(),
            last_sync_at: Some(Utc::now().to_rfc3339()),
            last_etag: Some("\"etag-1\"".to_string()),
            device_id: generate_device_id(),
        };
        save_credentials(&path, &creds).unwrap();
        assert!(path.exists());

        let loaded = load_credentials(&path).unwrap().unwrap();
        assert_eq!(loaded, creds);

        let dbg = format!("{creds:?}");
        assert!(!dbg.contains("ghp_1234567890abcdef1234"));
        assert!(dbg.contains("ghp_••••1234"));

        delete_credentials(&path).unwrap();
        assert!(!path.exists());
        // Deleting again is a clean no-op
        delete_credentials(&path).unwrap();

        cleanup_temp(&path);

        assert_eq!(mask_token("ghp_1234567890abcdef1234"), "ghp_••••1234");
        assert_eq!(
            mask_token("github_pat_11ABCDEF0000WXYZ"),
            "github_pat_••••WXYZ"
        );
        assert_eq!(mask_token("short"), "••••");
        assert_eq!(mask_token("abcdefgh1234"), "••••1234");
        assert_eq!(mask_token(""), "");
    }

    #[test]
    fn validate_gist_id_blocks_path_traversal_and_special_chars() {
        assert_eq!(validate_gist_id("abc123DEF456").unwrap(), "abc123DEF456");
        assert_eq!(validate_gist_id("  a1b2c3  ").unwrap(), "a1b2c3");

        for bad in [
            "",
            "   ",
            "../users",
            "abc/def",
            "abc?per_page=1",
            "abc#frag",
            "abc_def",
            "abc-def",
            "abc def",
            "abc\\def",
            "ğüşıöç",
        ] {
            assert!(validate_gist_id(bad).is_err(), "expected error for {bad:?}");
        }
        assert!(validate_gist_id(&"a".repeat(65)).is_err());
    }

    #[test]
    fn sanitize_for_sync_preserves_new_task_fields_and_drops_unknown_keys() {
        let mut doc = default_v2_document();
        doc["settings"]["syncIntervalMode"] = Value::from("fast");
        doc["tasks"] = serde_json::json!([
            {
                "id": "t_sync_ext",
                "title": "Planlı görev",
                "notes": "Detay",
                "due": "2026-12-30",
                "dueTime": "09:30",
                "snoozedUntil": null,
                "notifiedAt": null,
                "priority": "high",
                "flagged": true,
                "listId": "personal",
                "completed": false,
                "completedAt": null,
                "recurrence": "daily",
                "tags": ["plan"],
                "estimateMin": 45,
                "order": 10,
                "subtasks": [],
                "createdAt": 1000,
                "updatedAt": 2000,
                "dependsOn": "t_prereq",
                "bucket": "fridge",
                "timeBlock": { "startMin": 540, "durationMin": 60, "secretExtra": "drop-me" },
                "streakCount": 7,
                "lastStreakDate": "2026-12-29",
                "unknownLocalField": "must-not-upload"
            }
        ]);

        let sanitized = sanitize_for_sync(&doc).unwrap();
        assert_eq!(sanitized["settings"]["syncIntervalMode"], "fast");

        let synced_task = &sanitized["tasks"][0];
        assert_eq!(synced_task["dependsOn"], "t_prereq");
        assert_eq!(synced_task["bucket"], "fridge");
        assert_eq!(
            synced_task["timeBlock"],
            serde_json::json!({ "startMin": 540, "durationMin": 60 })
        );
        assert_eq!(synced_task["streakCount"], 7);
        assert_eq!(synced_task["lastStreakDate"], "2026-12-29");
        assert!(synced_task.get("unknownLocalField").is_none());
        assert!(synced_task["timeBlock"].get("secretExtra").is_none());
    }

    #[test]
    fn pairing_payload_reads_connected_creds_and_masks_debug_output() {
        let path = temp_creds_path("pairing");
        assert!(read_pairing_payload(&path).is_err());

        let raw_token = "ghp_ABCDEF1234567890wxyz";
        let creds = SyncCredentials {
            token: raw_token.to_string(),
            gist_id: "deadbeef1234".to_string(),
            github_login: "cenker".to_string(),
            last_sync_at: None,
            last_etag: None,
            device_id: generate_device_id(),
        };
        save_credentials(&path, &creds).unwrap();

        let payload = read_pairing_payload(&path).unwrap();
        assert_eq!(payload.token, raw_token);
        assert_eq!(payload.gist_id, "deadbeef1234");

        let dbg = format!("{payload:?}");
        assert!(!dbg.contains(raw_token));
        assert!(dbg.contains("ghp_••••wxyz"));
        assert!(dbg.contains("deadbeef1234"));

        // Verify JSON serialization uses camelCase keys (token, gistId)
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["token"], raw_token);
        assert_eq!(json["gistId"], "deadbeef1234");

        // Invalid token in credentials file must fail
        let bad_creds = SyncCredentials {
            token: "bad token with space".to_string(),
            ..creds
        };
        save_credentials(&path, &bad_creds).unwrap();
        assert!(read_pairing_payload(&path).is_err());

        cleanup_temp(&path);
    }

    #[test]
    fn sample_task_detection_and_strip_remove_only_samples_without_tombstones() {
        assert!(is_sample_task(&task("t_sample_1", "Örnek 1", 100)));
        assert!(is_sample_task(&task("t_sample_4", "Örnek 4", 100)));
        assert!(is_sample_task(&task("  t_sample_custom ", "Örnek", 100)));
        assert!(!is_sample_task(&task("t_real_1", "Gerçek", 100)));
        assert!(!is_sample_task(&task("sample_1", "Öneksiz", 100)));
        assert!(!is_sample_task(&serde_json::json!({ "title": "Kimliksiz" })));

        let mut doc = default_v2_document();
        doc["tasks"] = serde_json::json!([
            task("t_sample_1", "Örnek 1", 100),
            task("t_user_1", "Kullanıcı 1", 200),
            task("t_sample_2", "Örnek 2", 100),
            task("t_sample_3", "Örnek 3", 100),
            task("t_sample_4", "Örnek 4", 100),
            task("t_user_2", "Kullanıcı 2", 300),
        ]);

        let stripped = strip_sample_tasks(&doc);
        let ids: Vec<&str> = stripped["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["t_user_1", "t_user_2"]);
        assert!(stripped["tombstones"]["tasks"]
            .as_object()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn merge_clean_prevents_sample_tasks_from_polluting_remote() {
        let mut local = default_v2_document();
        local["tasks"] = serde_json::json!([
            task("t_sample_1", "Hoş geldin", 5000),
            task("t_sample_2", "İpucu", 5000),
            task("t_local_real", "Yerel gerçek", 2000),
        ]);

        let mut remote = default_v2_document();
        remote["tasks"] = serde_json::json!([task("t_remote_real", "Uzak gerçek", 1000)]);

        let cleaned = strip_sample_tasks(&local);
        let outcome = merge_documents_detailed(&cleaned, &remote, 6000);
        let ids: BTreeSet<&str> = outcome.doc["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids.len(), 2);
        assert!(ids.contains("t_local_real"));
        assert!(ids.contains("t_remote_real"));
        assert!(!ids.contains("t_sample_1"));
        assert!(!ids.contains("t_sample_2"));
        assert!(outcome.doc["tombstones"]["tasks"]
            .as_object()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn replace_local_with_remote_adopts_remote_data_and_preserves_local_settings() {
        let mut local = default_v2_document();
        local["tasks"] = serde_json::json!([
            task("t_local_only", "Yerel görev", 9999),
            task("t_sample_1", "Örnek", 9999),
        ]);
        local["lists"] = serde_json::json!([
            { "id": "local_list", "name": "Yerel Liste", "color": "orange", "order": 0 }
        ]);
        local["templates"] = serde_json::json!([
            { "id": "tpl_local", "name": "Yerel", "title": "Yerel şablon" }
        ]);
        local["focusSessions"] = serde_json::json!([
            { "id": "fs_local", "startedAt": 1000, "durationMin": 25 }
        ]);
        local["onboarding"]["userName"] = Value::from("Yerel Kullanıcı");
        local["settingsUpdatedAt"] = Value::from(9999);
        local["settings"]["autostart"] = Value::from(true);
        local["settings"]["minimizeToTray"] = Value::from(false);
        local["settings"]["globalShortcut"] = Value::from("Control+Alt+W");
        local["settings"]["notificationsEnabled"] = Value::from(false);
        local["settings"]["checkUpdatesOnStartup"] = Value::from(false);
        local["settings"]["themeMode"] = Value::from("dark");
        local["settings"]["skin"] = Value::from("apple-hig");

        let mut remote = default_v2_document();
        remote["tasks"] = serde_json::json!([task("t_remote", "Uzak görev", 100)]);
        remote["lists"] = serde_json::json!([
            { "id": "remote_list", "name": "Uzak Liste", "color": "green", "order": 0 }
        ]);
        remote["templates"] = serde_json::json!([
            { "id": "tpl_remote", "name": "Uzak", "title": "Uzak şablon" }
        ]);
        remote["focusSessions"] = serde_json::json!([
            { "id": "fs_remote", "startedAt": 2000, "durationMin": 50 }
        ]);
        remote["tombstones"]["tasks"] = serde_json::json!({ "t_deleted": 500 });
        remote["onboarding"]["userName"] = Value::from("Uzak Kullanıcı");
        remote["onboarding"]["completed"] = Value::from(true);
        remote["settingsUpdatedAt"] = Value::from(42);
        remote["settings"]["skin"] = Value::from("paper-ink");
        remote["settings"]["density"] = Value::from("compact");
        remote["settings"]["themeMode"] = Value::from("light");
        remote["settings"]["autostart"] = Value::from(false);
        remote["settings"]["minimizeToTray"] = Value::from(true);
        remote["settings"]["globalShortcut"] = Value::from("CommandOrControl+Shift+Space");
        remote["settings"]["notificationsEnabled"] = Value::from(true);
        remote["settings"]["checkUpdatesOnStartup"] = Value::from(true);

        let replaced = replace_local_with_remote(&local, &remote);
        assert!(validate_data_payload(&replaced).is_ok());

        // Remote data adopted even though local had newer timestamps
        assert_eq!(replaced["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(replaced["tasks"][0]["id"], "t_remote");
        assert_eq!(replaced["lists"][0]["id"], "remote_list");
        assert_eq!(replaced["templates"][0]["id"], "tpl_remote");
        assert_eq!(replaced["focusSessions"][0]["id"], "fs_remote");
        assert_eq!(replaced["tombstones"]["tasks"]["t_deleted"], 500);
        assert_eq!(replaced["onboarding"]["userName"], "Uzak Kullanıcı");
        assert_eq!(replaced["onboarding"]["completed"], true);
        assert_eq!(replaced["settingsUpdatedAt"], 42);
        assert_eq!(replaced["settings"]["skin"], "paper-ink");
        assert_eq!(replaced["settings"]["density"], "compact");

        // Device-local OS settings and themeMode strictly preserved from local
        assert_eq!(replaced["settings"]["autostart"], true);
        assert_eq!(replaced["settings"]["minimizeToTray"], false);
        assert_eq!(replaced["settings"]["globalShortcut"], "Control+Alt+W");
        assert_eq!(replaced["settings"]["notificationsEnabled"], false);
        assert_eq!(replaced["settings"]["checkUpdatesOnStartup"], false);
        assert_eq!(replaced["settings"]["themeMode"], "dark");
    }

    #[test]
    fn replace_local_with_remote_allowlists_onboarding_and_preserves_completed() {
        let mut local = default_v2_document();
        local["onboarding"] = serde_json::json!({
            "completed": true,
            "userName": "Yerel İsim"
        });

        // Case 1: remote sets completed = false, adds unexpected key, and has padded long userName
        let long_name = format!("  {}  ", "Ç".repeat(75));
        let mut remote = default_v2_document();
        remote["onboarding"] = serde_json::json!({
            "completed": false,
            "userName": long_name,
            "unexpected": "drop-me",
            "isAdmin": true
        });

        let replaced = replace_local_with_remote(&local, &remote);
        assert!(validate_data_payload(&replaced).is_ok());
        let ob = replaced["onboarding"].as_object().unwrap();
        assert_eq!(ob.len(), 2);
        assert_eq!(ob.get("completed").and_then(Value::as_bool), Some(true));
        let expected_name = "Ç".repeat(60);
        assert_eq!(
            ob.get("userName").and_then(Value::as_str),
            Some(expected_name.as_str())
        );
        assert!(!ob.contains_key("unexpected"));
        assert!(!ob.contains_key("isAdmin"));

        // Case 2: remote omits completed and leaves userName blank -> preserves local values
        let mut remote2 = default_v2_document();
        remote2["onboarding"] = serde_json::json!({
            "userName": "   ",
            "extra": 123
        });
        let replaced2 = replace_local_with_remote(&local, &remote2);
        let ob2 = replaced2["onboarding"].as_object().unwrap();
        assert_eq!(ob2.len(), 2);
        assert_eq!(ob2.get("completed").and_then(Value::as_bool), Some(true));
        assert_eq!(ob2.get("userName").and_then(Value::as_str), Some("Yerel İsim"));
        assert!(!ob2.contains_key("extra"));
    }

    #[test]
    fn sync_connect_strategy_parses_defaults_valid_values_and_rejects_unknown() {
        assert_eq!(
            SyncConnectStrategy::from_str_opt(None).unwrap(),
            SyncConnectStrategy::MergeClean
        );
        assert_eq!(
            SyncConnectStrategy::from_str_opt(Some("")).unwrap(),
            SyncConnectStrategy::MergeClean
        );
        assert_eq!(
            SyncConnectStrategy::from_str_opt(Some("   ")).unwrap(),
            SyncConnectStrategy::MergeClean
        );
        assert_eq!(
            SyncConnectStrategy::from_str_opt(Some("merge_clean")).unwrap(),
            SyncConnectStrategy::MergeClean
        );
        assert_eq!(
            SyncConnectStrategy::from_str_opt(Some("replace_local")).unwrap(),
            SyncConnectStrategy::ReplaceLocal
        );
        assert_eq!(
            SyncConnectStrategy::from_str_opt(Some(" replace_remote ")).unwrap(),
            SyncConnectStrategy::ReplaceRemote
        );
        let err = SyncConnectStrategy::from_str_opt(Some("force_wipe")).unwrap_err();
        assert_eq!(
            err,
            "Geçersiz eşitleme stratejisi. Geçerli değerler: merge_clean, replace_local, replace_remote."
        );
        assert!(!err.contains("force_wipe"));
    }

    #[test]
    fn sanitize_for_sync_excludes_theme_mode() {
        let mut doc = default_v2_document();
        doc["settings"]["themeMode"] = Value::from("dark");
        let sanitized = sanitize_for_sync(&doc).unwrap();
        assert!(sanitized["settings"].get("themeMode").is_none());
        assert!(LOCAL_SETTING_KEYS.contains(&"themeMode"));
    }
}
