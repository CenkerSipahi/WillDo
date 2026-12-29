# WillDo v0.1.0 — Masaüstü Mimari Şartnamesi (Tauri v2 / Windows / GPLv3)

> **Hedef:** Mevcut sıfır bağımlılıklı vanilla HTML/CSS/ES-module web uygulamasını **bundler/npm bloat olmadan** Tauri v2 kabuğuna almak; yerel, hızlı, erişilebilir ve güvenilir bir Windows NSIS (`.exe`) masaüstü uygulamasına dönüştürmek.
> **Sürüm:** `0.1.0` · **Lisans:** `GPL-3.0-or-later` (`LICENSE`) · **Tarih:** `2026-12-29`
> **Kaynak İlke (`workforce-ponytail`):** Gereksiz soyutlama/framework yok; her yeni parça gerçek bir kullanıcı gereksinimini veya güvenlik/veri bütünlüğü kapısını karşılar.

---

## 1. Proje Yerleşimi ve Paketleme (`tauri.conf.json`)

Bundler (Vite/Webpack/npm) **eklenmez** (`frontendDist: "../src"`, `withGlobalTauri: true`). Mevcut kök `index.html`, `styles.css`, `app.js` Faz 1 boyunca dokunulmadan korunur; Faz 2'de `src/` altına bölünerek taşınır.

```text
WillDo/
├── LICENSE                         # GPL-3.0-or-later
├── README.md                       # Güncel kullanım + build + doğrulama adımları
├── docs/
│   ├── architecture-v0.1.0.md      # Bu şartname
│   └── THIRD-PARTY-NOTICES.md      # Rust/Tauri MIT/Apache-2.0 bağımlılık notları
├── src/                            # Tauri frontendDist (sıfır bundler, vanilla ES modules)
│   ├── index.html                  # Ana pencere (main)
│   ├── quick-add.html              # Kompakt hızlı görev penceresi (quick-add)
│   ├── styles/
│   │   ├── base.css                # Reset, yerleşim grid, hit-target (>=44px), DnD/Timer/Wizard/Settings geometrisi
│   │   └── skins/
│   │       └── apple-hig.css       # Düz :root + dark token'lar (contrast.mjs %100 uyumlu), tipografi, .glass
│   └── js/
│       ├── app.js                  # Ana pencere orchestrator, view render, olay bağlama
│       ├── quick-add.js            # Mini pencere mantığı (tek komut: add_quick_task)
│       ├── schema.js               # Schema v2 defaultState, normalizeState, v1→v2 migrasyon
│       ├── storage.js              # Tauri IPC + tarayıcı localStorage yedek adaptörü
│       ├── tags.js                 # #etiket ayrıştırma, Unicode (tr) normalize, çip yardımcıları
│       ├── recurrence.js           # Tekrarlayan görev tarih hesabı + Undo/Redo atomik çift işlem
│       ├── dnd.js                  # Görev sıralama + kenar çubuğuna bırakma + Alt+↑/↓ klavye taşıma
│       ├── timer.js                # Pomodoro odak sayacı (hedef timestamp tabanlı, kaymasız)
│       ├── onboarding.js           # 3 adımlı, atlanabilir, yeniden açılabilir ilk kurulum sihirbazı
│       ├── settings.js             # Ayarlar sheet (Genel, Veri, Sistem, Görünüm, Kısayollar)
│       ├── reminders.js            # Uygulama içi erteleme bandı (15 dk / 1 saat / Tamamla) + browser fallback
│       └── skin.js                 # data-skin yönetimi + gelecekteki tema CSS yükleyici
└── src-tauri/
    ├── Cargo.toml
    ├── build.rs
    ├── tauri.conf.json
    ├── capabilities/
    │   ├── default.json            # Ana pencere (main) en az yetki matrisi
    │   └── quick-add.json          # Mini pencere (quick-add) dar yetki matrisi
    ├── icons/                      # 32x32.png, 128x128.png, 128x128@2x.png, icon.ico, tray.png
    └── src/
        ├── main.rs                 # Windows subsystem + lib::run()
        ├── lib.rs                  # Plugin init, single-instance, tray, CloseRequested, IPC handler
        ├── storage.rs              # Atomik %APPDATA%/WillDo/data.json + .bak + validasyon + export/import
        ├── schema.rs               # Serde v2 doğrulama (büyük dosya/sürüm koruması) + minimize/shortcut cache
        ├── scheduler.rs            # 30 sn Rust hatırlatıcı döngüsü (tepside/arka planda da güvenilir)
        └── tray.rs                 # TrayIconBuilder, menü, odak/aç/hızlı-ekle/çıkış yönlendirme
```

### `src-tauri/tauri.conf.json` Temel Ayarları (Windows NSIS `.exe`)

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "productName": "WillDo",
  "version": "0.1.0",
  "identifier": "io.github.willdo.desktop",
  "build": {
    "frontendDist": "../src"
  },
  "app": {
    "withGlobalTauri": true,
    "windows": [
      {
        "label": "main",
        "title": "WillDo — Görevler",
        "width": 1120,
        "height": 760,
        "minWidth": 420,
        "minHeight": 560,
        "visible": true,
        "center": true
      },
      {
        "label": "quick-add",
        "title": "Hızlı Görev Ekle",
        "url": "quick-add.html",
        "width": 460,
        "height": 188,
        "resizable": false,
        "decorations": false,
        "alwaysOnTop": true,
        "skipTaskbar": true,
        "center": true,
        "visible": false
      }
    ],
    "security": {
      "csp": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
    }
  },
  "bundle": {
    "active": true,
    "targets": ["nsis"],
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.ico"
    ],
    "windows": {
      "nsis": {
        "installMode": "currentUser",
        "compression": "lzma",
        "languages": ["Turkish", "English"],
        "displayLanguageSelector": false
      }
    }
  }
}
```

- **Not (`currentUser`):** Yönetici yetkisi gerektirmeden `%LOCALAPPDATA%` altına kurar; ilk sürümde en sürtünmesiz Windows deneyimidir. (`perMachine` istenirse bilinçli tercih olarak değiştirilebilir.)
- **Not (`--autostart`):** `tauri-plugin-autostart` argümanıyla (`--autostart`) başlatıldığında `settings.minimizeToTray == true` ise `main` penceresi açılışta gizlenip yalnızca sistem tepsisinde başlar.
- **Not (`desktop-pdf-engineering.md` sertleştirmeleri):** WebView2 içinde `<input>/<textarea>/[contenteditable]` dışında `contextmenu` engellenir; `F5` ve `Ctrl+R` yenileme kapatılır; `window` düzeyinde `dragover`/`drop` için `preventDefault()` çağrılarak yanlış dosya bırakmada gezinme önlenir.
- **Lisans notu:** `GPL-3.0-or-later` MIT/Apache-2.0 Rust crate'leriyle uyumludur; `docs/THIRD-PARTY-NOTICES.md` içinde listelenir.

---

## 2. Rust Backend, Tauri v2 Plugin'leri ve Güvenlik Matrisi

### Cargo Bağımlılıkları (`src-tauri/Cargo.toml`)

- `tauri = { version = "2", features = ["tray-icon", "image-png"] }`
- `tauri-plugin-single-instance = "2"` (**ilk** kaydedilen plugin olmalıdır!)
- `tauri-plugin-global-shortcut = "2"`
- `tauri-plugin-autostart = "2"`
- `tauri-plugin-notification = "2"`
- `tauri-plugin-dialog = "2"`
- `serde = { version = "1", features = ["derive"] }`, `serde_json = "1"`
- `chrono = { version = "0.4", features = ["serde"] }` (yerel tarih/saat ve `dueTime` karşılaştırması için tek tarih bağımlılığı)
- `uuid = { version = "1", features = ["v4"] }` (`add_quick_task` ve tekrar eden görev ID'leri için)

> `tauri-plugin-fs` **eklenmez**; tüm dosya I/O Rust içindeki doğrulanmış komutlardan geçer (en az yetki, sıfır keyfi dosya yolu erişimi).

### Atomik Kalıcılık (`%APPDATA%/WillDo/data.json`)

- Yol: `app.path().app_data_dir()` → Windows'ta `%APPDATA%\WillDo\data.json` (dizin yoksa `create_dir_all`).
  - Not: `resolve_data_file(app)` ile doğrudan `%APPDATA%\WillDo\data.json` sabitlenir (varsayılan `identifier` değişirse veri kaybolmaz).
- Yazma algoritması (`atomic_write_json`):
  1. Payload boyut sınırı: `<= 10 MiB`; `serde_json::from_str` ile geçerli JSON nesnesi ve `schemaVersion <= 2` doğrulaması.
  2. `data.json.tmp` dosyasına yaz → `file.sync_all()`.
  3. Mevcut `data.json` varsa ve geçerli JSON ise `data.json.bak` üzerine kopyala.
  4. `std::fs::rename(&tmp, &data_path)` (Windows antivirüs/indeksleyici anlık kilidi için `50 ms` arayla en fazla `2` yeniden deneme).
  5. Bellek içi `AppState` (Mutex) anlık görüntüsünü (`minimizeToTray`, `notificationsEnabled`, görev hatırlatma alanları) güncelle.
- Okuma & kurtarma (`load_data`):
  - `data.json` yoksa `{ exists: false, data: null }` döner (frontend `localStorage` `willdo_state_v1` migrasyonunu kontrol eder).
  - `data.json` bozuksa `data.json.bak` denenir; başarıda kullanıcıya tek satır Türkçe uyarı bayrağı (`recoveredFromBackup: true`) döner; ham hata yığını asla UI'a verilmez.
- **Tek Yazıcı Modeli:** `Mutex<()>` dosya kilidi tüm yazma işlemlerini (`save_data`, `add_quick_task`, `import_data_dialog`, `set_reminder_action`) serileştirir.

### Tauri IPC Komut Sözleşmesi

| Komut | Girdi | Çıktı | Not |
|---|---|---|---|
| `load_data` | — | `{ exists, data, recoveredFromBackup }` | `data.json` (yoksa `null`), bozuksa `.bak` kurtarma |
| `save_data` | `{ data: Value }` | `{ savedAt }` | Boyut/şema doğrulama + atomik yazma + `minimizeToTray` cache güncelleme |
| `add_quick_task` | `{ title, listId?, due?, dueTime?, tags? }` | `{ task }` | **Yalnızca `quick-add` ve `main` güvenli ekleme**; tam `data.json` ezmesini engeller; `data:updated` (`source: "quick-add"`) emit eder |
| `get_data_path` | — | `string` | Salt okunur yol gösterimi |
| `export_data_dialog` | — | `{ exported: bool, path?: string }` | Native Save dialog (`*.json`), mevcut `data.json` kopyalanır (frontend serbest yol göndermez) |
| `import_data_dialog` | — | `{ imported: bool, data?: Value, migratedFromV1?: bool }` | Native Open dialog (`*.json`), `<= 10 MiB` + JSON/şema doğrulama + `.bak` sonrası atomik yazma + `data:updated` |
| `sync_autostart` | `{ enabled: bool }` | `{ enabled: bool }` | `tauri-plugin-autostart` enable/disable; durum uyuşmazlığı hatasını sabit Türkçe mesaja çevirir |
| `sync_global_shortcut` | `{ accelerator: string }` | `{ ok: bool, activeShortcut: string, error?: string }` | Eski kısayolu çöz, yenisini kaydet; çakışmada eskiyi geri yükle ve açık hata mesajı döndür |
| `set_reminder_action` | `{ taskId, action: "snooze15" \| "snooze60" \| "complete" }` | `{ task }` | `snoozedUntil`/`completed`/`completedAt` atomik güncellenir + `data:updated` (`source: "scheduler"`) |
| `test_notification` | — | `{ sent: bool, error?: string }` | Onboarding ve Ayarlar test bildirimi |
| `open_quick_add` / `hide_quick_add` | — | `()` | Kompakt pencereyi göster/odakla veya gizle |
| `show_main_window` | `{ section?: "focus" }` | `()` | `unminimize` + `show` + `set_focus`; `section` varsa `nav:open-focus` emit |

**Olay Sözleşmesi (`app.emit`):**
- `data:updated`: `{ source: "quick-add" | "scheduler" | "import" | "main" }` (ana pencere `load_data` ile tazeler; kendi `save_data` kaynaklı ise yoksayar).
- `reminder:due`: `{ taskId, title, due, dueTime }` (ana pencere uygulama içi erteleme bandını açar).
- `nav:open-focus`: `{}` (tepsi `"Odak Sayacı"` seçildiğinde odak çubuğunu açıp odaklar).

### Sistem Tepsisi (`tray.rs`) ve `CloseRequested`

- Menü öğeleri:
  1. `open` — `Aç` (`main` pencereyi geri getir + odakla)
  2. `quick_add` — `Hızlı Görev Ekle` (`quick-add` penceresini aç + giriş kutusuna odakla)
  3. `focus` — `Odak Sayacı` (`main` aç + `nav:open-focus` emit)
  4. Ayırıcı
  5. `quit` — `Çıkış` (`app.exit(0)`)
- Sol tık (`MouseButtonState::Up`): `main` pencereyi göster/odakla.
- `WindowEvent::CloseRequested`: `label == "main"` ve `cached_minimize_to_tray.load(Ordering::Relaxed)` `true` ise `api.prevent_close(); window.hide();`. (`quick-add` için kapatma her zaman `prevent_close() + hide()` yapılır; pencere tekrar hızlı açılır.)
- `tauri-plugin-single-instance`: İkinci örnek başlatılırsa argümanlarda `--quick-add` yoksa `main` penceresini `unminimize + show + set_focus` yapar.

### Global Kısayol, Otomatik Başlatma ve Hatırlatıcı Zamanlayıcı

- **Global Kısayol:** Varsayılan `"CommandOrControl+Shift+Space"` (Windows UI'da `"Ctrl+Shift+Space"` gösterilir). Tetiklendiğinde `quick-add` görünürse gizler (`toggle`), gizliyse gösterir/odaklar (`quick-add:focus-input` emit).
- **Autostart:** `tauri_plugin_autostart::Builder::new().args(["--autostart"]).build()`. Ayar değiştikçe `sync_autostart` çağrılır; açılışta UI ile OS durumu `is_enabled()` ile uzlaştırılır.
- **Hatırlatıcı Zamanlayıcı (`scheduler.rs`):** `tauri::async_runtime::spawn` ile `30 sn` periyotlu tek döngü (WebView2 gizli/tepside olsa bile kısıtlanmaz):
  - `settings.notificationsEnabled == true` iken her açık (`!completed`) görev için:
    - Tetik zamanı: `snoozedUntil` varsa o ISO UTC anı; yoksa `due` + `dueTime` (`HH:MM` yerel saat). (`dueTime` boşsa görev tarih bildirimi otomatik atılmaz — gürültülü sürpriz bildirim gönderilmez.)
    - `now >= triggerAt` ve (`!notifiedAt` veya `snoozedUntil` sonrası henüz bildirilmemişse):
      - `notifiedAt = nowUtcIso`, `snoozedUntil = null` atomik yaz.
      - Native Windows toast gönder (`actionTypeId: "willdo-reminder"`, `15 dk Ertele` / `1 saat Ertele` / `Tamamla`).
      - Aynı anda `reminder:due` olayını emit et → **Windows `actionTypeId` / `onAction` kısıtlarına (yüklü AUMID zorunluluğu, Action Center'a düşen toast callback kaybı, issue `#2968`) karşı garantili yedek olarak** uygulama içi bildirim/erteleme bandı (`15 dk Ertele`, `1 saat Ertele`, `Tamamla`) her zaman çalışır.

### En Az Yetki Capability Matrisi

`src-tauri/capabilities/default.json` (`windows: ["main"]`):
```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "main-capability",
  "description": "WillDo ana pencere en az yetki matrisi",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "core:event:default",
    "core:window:allow-hide",
    "core:window:allow-show",
    "core:window:allow-unminimize",
    "core:window:allow-set-focus",
    "notification:default",
    "notification:allow-register-action-types",
    "notification:allow-register-listener"
  ]
}
```

`src-tauri/capabilities/quick-add.json` (`windows: ["quick-add"]`):
```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "quick-add-capability",
  "description": "Hızlı görev penceresi en dar yetki matrisi",
  "windows": ["quick-add"],
  "permissions": [
    "core:default",
    "core:event:default",
    "core:window:allow-hide"
  ]
}
```
> Not: `fs:*`, `shell:*`, `http:*`, `dialog:default`, `autostart:default`, `global-shortcut:default` webview'a **açılmaz**; hepsi Rust tarafında doğrulanmış komutlar içinde yürütülür.

---

## 3. Veri Şeması v2 (`%APPDATA%/WillDo/data.json`)

```json
{
  "schemaVersion": 2,
  "onboarding": {
    "completed": false,
    "userName": ""
  },
  "settings": {
    "skin": "apple-hig",
    "autostart": false,
    "minimizeToTray": true,
    "notificationsEnabled": true,
    "globalShortcut": "CommandOrControl+Shift+Space",
    "pomodoroMinutes": 25,
    "breakMinutes": 5
  },
  "lists": [
    { "id": "personal", "name": "Kişisel", "color": "accent", "order": 0 },
    { "id": "work", "name": "İş ve Projeler", "color": "green", "order": 10 }
  ],
  "tasks": [
    {
      "id": "t_a1b2c3d4",
      "title": "Haftalık planı gözden geçir",
      "notes": "Öncelikli üç hedefi belirle.",
      "due": "2026-12-29",
      "dueTime": "09:30",
      "snoozedUntil": null,
      "notifiedAt": null,
      "priority": "high",
      "flagged": true,
      "listId": "personal",
      "completed": false,
      "completedAt": null,
      "recurrence": "weekly",
      "tags": ["planlama", "haftalık"],
      "order": 0,
      "subtasks": [
        { "id": "st1", "title": "Önceki haftadan kalanları temizle", "done": true }
      ],
      "createdAt": 1798537000000
    }
  ],
  "focusSessions": [
    {
      "id": "fs_9f8e7d6c",
      "taskId": "t_a1b2c3d4",
      "startedAt": 1798537000000,
      "durationMin": 25,
      "completed": true
    }
  ]
}
```

### Alan Kısıtları ve Normalizasyon

- `due`: `YYYY-MM-DD` (yerel takvim) veya `""`.
- `dueTime`: `HH:MM` (24 saat) veya `""`.
- `snoozedUntil` / `notifiedAt` / `completedAt`: RFC-3339 / ISO-8601 UTC string veya `null`.
- `createdAt` / `startedAt`: Unix epoch ms sayısı.
- `priority`: `"none" | "low" | "medium" | "high"`.
- `recurrence`: `"none" | "daily" | "weekdays" | "weekly" | "monthly"`.
- `tags`: `#` öneki temizlenmiş, `toLocaleLowerCase('tr')`, trim'li, tekilleştirilmiş, en fazla `12` adet ve en fazla `32` karakter.
- `order`: Liste içi sıralama tam sayısı (`10` aralıklı: `0, 10, 20...`).
- `pomodoroMinutes`: `5..=90` tam sayı; `breakMinutes`: `1..=30` tam sayı.
- `lists[].color`: `"accent" | "green" | "orange" | "red" | "gray"`.

### `willdo_state_v1` → v2 Migrasyon Kuralı (İdempotent)

1. Uygulama açılışında `load_data()` çağrılır:
   - `data.json` **varsa** (`exists: true`): `localStorage`'a dokunulmaz, `data.json` tek doğruluk kaynağıdır.
   - `data.json` **yoksa** (`exists: false`): `localStorage.getItem('willdo_state_v1')` kontrol edilir:
     - Veri varsa: `normalizeV1ToV2(parsed)` uygulanır → `save_data` ile `data.json`'a yazılır. Orijinal `willdo_state_v1` anahtarı geri dönüş güvenliği için silinmez.
     - Veri de yoksa: Boş/temiz başlangıçla **İlk Kurulum Sihirbazı** açılır.
2. **Tarayıcı Önizleme Modu:** Tauri dışında (`!window.__TAURI__?.core?.invoke`), `storage.js` v2 verisini `willdo_state_v2` anahtarına yazar.

### Tekrarlama (`recurrence`) Kuralı ve Geri Al (`Undo`/`Redo`)

Bir görev tamamlandığında (`completed: false -> true`) `recurrence !== "none"` ise:
1. Orijinal görev **`completed: true, completedAt: nowIso`** yapılır (`Tamamlanan` geçmişinde kalır, istatistik bozulmaz).
2. Bir sonraki aktif tarih `baseDate = (!task.due || task.due < today) ? today : task.due` alınarak hesaplanır:
   - `daily`: `baseDate + 1 gün`
   - `weekdays`: sonraki iş günü (Cuma/Cmt/Paz → Pazartesi)
   - `weekly`: `baseDate + 7 gün`
   - `monthly`: `baseDate + 1 ay` (ay sonu kırpması: 31 Ocak → 28/29 Şubat)
3. Orijinalin aktif klonu oluşturulur: yeni `id`, `due = nextDue`, `dueTime` korunur, `completed: false`, `completedAt: null`, `snoozedUntil: null`, `notifiedAt: null`, `subtasks` içindeki tüm `done: false`, `order = task.order`.
4. **Atomik Geri Al / Yinele:** Tek history kaydında `undo()` klonu siler + orijinali açar; `redo()` orijinali kapatır + klonu yeniden ekler.
- Tekrarlayan görevin zaten `completed: true` iken yeniden açılması yeni klon üretmez.

---

## 4. İlk Çalıştırma Kurulum Sihirbazı (`onboarding.js`)

`<dialog id="onboarding-dialog" class="sheet-dialog">` olarak açılır; `Esc` veya `"Şimdi atla"` ile her adımda güvenle atlanabilir (`onboarding.completed = true` + varsayılanlar). **Ayarlar → Genel → "Kurulum sihirbazını yeniden aç"** ile tekrar erişilebilir.

1. **Adım 1 — Hoş geldiniz:** Hitap adı (`onboarding.userName`), başlangıç listesi şablonu (`Kişisel` / `İş ve Projeler` / `Okul` / `Boş`), `Örnek görevleri ekle` switch.
2. **Adım 2 — Windows Entegrasyonu:** `Windows açılışında otomatik başlat` (`autostart`), `Kapatınca sistem tepsisine küçült` (`minimizeToTray`), `Görev hatırlatma bildirimleri` (`notificationsEnabled`) + `"Test bildirimi gönder"`. Tarayıcı önizlemesinde masaüstü anahtarları `disabled` + açıklayıcı not gösterir.
3. **Adım 3 — Hazırsınız:** Seçilen özet, birincil **`Başla`**, ikincil `"Mevcut yedeği içe aktar"`.

---

## 5. CSS Skin Motoru (`data-skin="apple-hig"`)

### Dosya Ayrımı

- **`src/styles/base.css`:** Box-sizing, `[hidden]`, `.visually-hidden`, `.skip-link`, `.app`, `.split`, `.sidebar`, `.main-pane`, `.screen`, `.toolbar`, `.tabbar` iskelet yerleşimi, `>= 44px` hit-target kuralları, dialog/sheet kutu geometrisi, DnD göstergeleri, odak sayacı barı, sihirbaz adımları ve ayarlar sekme düzeni. (**Sabit renk hex değeri içermez; yalnızca semantik CSS değişkenleri kullanır.**)
- **`src/styles/skins/apple-hig.css`:** `tokens.md` içindeki **27 web token'ın tamamı**, yerel yüksek kontrastlı yardımcı değişkenler (`--badge-*`, `--checkbox-border`, `--switch-on-bg`, `--star-active-color`, `--scrim`), tipografi ölçeği, köşe yarıçapları, `.glass`, `.btn`, `.switch`, `.segmented`, gölgeler ve erişilebilirlik medya sorguları (`prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-contrast: more`, `forced-colors: active`).

### `contrast.mjs` %100 Uyum Kuralı

- `apple-hig.css` ışık token'larını **düz `:root`** içinde, koyu token'larını **`@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ... } }`** içinde, **`var()` alias olmadan literal değerlerle** tutar.
- `index.html` ve `quick-add.html` üzerinde `<html lang="tr" data-skin="apple-hig">` yazılır; `apple-hig.css` her zaman temel taban stil olarak yüklü kalır.
- Doğrulama komutu:
  ```bash
  node "d:\Projeler\Department of Agents\.agents\skills\apple-hig-design\scripts\contrast.mjs" "d:\Projeler\Department of Agents\Projeler\WillDo\src\styles\skins\apple-hig.css" --tokens "d:\Projeler\Department of Agents\.agents\skills\apple-hig-design\references\tokens.md"
  ```
- **Uygulama içi tema (açık/koyu) anahtarı yoktur:** `apple-hig` sistem görünümünü (`prefers-color-scheme`) otomatik takip eder.

### Gelecekteki Skin Eklenti Sözleşmesi

```js
export const SKINS = [
  { id: 'apple-hig', label: 'Apple HIG (Liquid Glass)', href: null },
  // Gelecekte eklenecek:
  // { id: 'fluent', label: 'Windows Fluent', href: './styles/skins/fluent.css' },
  // { id: 'paper', label: 'Kağıt & Mürekkep', href: './styles/skins/paper.css' },
  // { id: 'brutalist', label: 'Brutalist', href: './styles/skins/brutalist.css' },
];
```
Ek skin dosyası `:root[data-skin="<id>"]` ve koyu medya sorgusu ile yalnızca semantik değişkenleri ezer; `apple-hig.css` ve JS bileşenlerine dokunulmaz.

---

## 6. Özellik Mimarisi

- **Sürükle-Bırak (DnD) + WCAG Klavye Alternatifi (`dnd.js`):** HTML5 Drag & Drop (`application/x-willdo-task-id`), üst/alt çizgi göstergesi, kenar çubuğu drop hedefi, `Alt+ArrowUp`/`Alt+ArrowDown` klavye taşıma alternatifi ve `#sr-status` duyurusu.
- **`#tags` Ayrıştırma & Çoklu Filtre (`tags.js`):** Türkçe Unicode uyumlu `/(^|\s)#([\p{L}\p{N}_-]{1,32})(?=\s|$)/gu`, hızlı eklemeden otomatik çıkarma, `Task Sheet` çip düzenleyici, **AND** mantıklı çoklu filtre çubuğu.
- **Odak Sayacı / Pomodoro (`timer.js`):** Opak içerik katmanı (`.glass` kullanılmaz), görev bağlı/bağımsız çalışma ve mola fazları, hedef timestamp (`endsAt - Date.now()`) ile kaymasız sayaç, `focusSessions[]` + günlük/7 günlük özet istatistikleri.
- **Ayarlar Sheet (`settings.js`):** 5 erişilebilir sekme (`Genel`, `Veri ve Yedek`, `Sistem`, `Görünüm`, `Kısayollar`).
- **Mini Hızlı Görev Penceresi (`quick-add.html` + `quick-add.js`):** `460×188`, `alwaysOnTop`, `skipTaskbar`, `decorations: false`, yalnızca `add_quick_task` IPC komutu.
- **`storage.js` Adaptörü:** `isDesktop()` kontrolüyle Tauri IPC veya tarayıcı `localStorage` (`willdo_state_v2`) + Blob/File yedekleme yedeği.

---

## 7. Faz 2 Dosya Sahipliği ve Uygulama DAG'ı

| Ajan | Sahip Olduğu Dosyalar / Kapsam | Yetki |
|---|---|---|
| `backend-developer` | `src-tauri/**`, `LICENSE`, `docs/THIRD-PARTY-NOTICES.md` | Yazma |
| `frontend-developer` | `src/**`, `README.md` | Yazma |
| `cyber-security` | `capabilities/*.json`, CSP, `src-tauri/src/storage.rs`, IPC giriş doğrulama | Salt okunur denetim |
| `code-reviewer` | Tüm `src-tauri/` + `src/` diff ve tekrarlayan görev / Undo / yarış incelemesi | Salt okunur denetim |
| `ui-ux-designer` + `accessibility-specialist` | `apple-hig.css` + `contrast.mjs`, sihirbaz, odak sayacı, ayarlar, DnD klavye alternatifi | Denetim |
| `qa-testing` | Şema migrasyonu (`v1→v2`), tekrarlama, `#tag` Türkçe karakter, atomik yazma/`.bak`, NSIS duman testi | Test/Doğrulama |
| `quality-assurance` | Nihai sürüm kabul kapısı (`v0.1.0`) | Onay kapısı |

### Zorunlu Çıkış Kapıları (`v0.1.0` Release Öncesi)
1. `contrast.mjs` (`src/styles/skins/apple-hig.css` vs `tokens.md`) → çıkış kodu `0`.
2. `cargo test` (atomik yazma, `.bak` kurtarma, şema v1/v2, `dueTime`/`snoozedUntil` hesabı) yeşil.
3. `cargo tauri build` Windows NSIS `-setup.exe` üretir; tepsi, `Ctrl+Shift+Space`, `autostart`, bildirim + uygulama içi erteleme doğrulanır.
4. `willdo_state_v1` migrasyonu, tekrarlayan görev ay sonu + Undo/Redo, Türkçe `#etiket` ve `Alt+↑/↓` klavye taşıma testleri yeşil.
5. `cyber-security`, `code-reviewer`, `accessibility-specialist` ve `quality-assurance` kritik/yüksek bulgu olmadan onaylar; GitHub push öncesinde insan onayı alınır.
