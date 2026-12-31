# WillDo v0.2.3

**Apple Human Interface Guidelines** ilkeleriyle geliştirilmiş, **sıfır bundler / sıfır npm bağımlılıklı**, yerel çalışan (local-first) Türkçe görev yöneticisi — Tauri v2 (Windows NSIS & Android `.apk`) uygulaması ve tarayıcı önizlemesi.

**Lisans:** `GPL-3.0-or-later` (`LICENSE`) · Üçüncü taraf Rust/Tauri bildirimleri: `docs/THIRD-PARTY-NOTICES.md`.

## Özellikler (v0.2.3)

- **Uygulama İçi Güncelleyici (Android & Windows, SHA-256 Doğrulamalı):** Yeni sürüm algılandığında tarayıcıdan GitHub'a gitmeden doğrudan uygulama içinden tek dokunuşla indirip güncelleme. İndirilen `.apk` / `.exe` dosyası `SHA256SUMS.txt` ile doğrulanır, yalnızca `github.com` ve resmi GitHub CDN yönlendirmelerine izin verilir ve canlı ilerleme çubuğuyla gösterilir. Android'de ilk seferlik *"Bu kaynaktan izin ver"* izni istenir; sonraki güncellemeler tek dokunuşla mevcut verilerinizi koruyarak kurulur.

- **Ana Sayfa (Özet Paneli) & Akıllı Geri Gezinme:** Hem masaüstünde hem mobilde kök ekran olarak `Ana Sayfa` (`Bugün`, `Gecikmiş`, `Önemli` ve `Bu Hafta` KPI kartları, `Bugün Öncelikli` görevler, 2×2 mini Öncelik Matrisi ve `Listeler`). Android geri tuşu (ve masaüstünde `Alt+←`) açık pencereyi kapatır, geçmişten adım adım geri döner ve Ana Sayfa'da 2. basışta çıkış yapar (`H` kısayolu doğrudan Ana Sayfa'ya döner).
- **3 Seçenekli İlk Eşitleme Kontrolü:** Yeni bir cihazı mevcut bir GitHub gizli Gist hesabına bağlarken yer tutucu görevlerin istemeden karışmasını önlemek için **Örnekleri temizleyip birleştir**, **Bu cihazı sil, uzak cihazla eşleştir** ve **Uzak Gist'i bu cihazdakilerle değiştir** seçenekleri sunulur.
- **Aydınlık / Karanlık / Sistem Tema Seçici & Tekil Simgeler:** Masaüstünde sol kenar çubuğunun en altında tek bir tema düğmesi (`Sistem → Açık → Koyu`); üst araç çubuğundaki mükerrer Odak ve Ayarlar simgeleri masaüstünde kaldırılarak her kontrol tek yerde tutulur. Mobilde tema seçici `Ayarlar → Görünüm` sekmesinde yer alır.
- **Bildirim Simgesi, Sesi & Android 14 İzin Test Paneli:** `POST_NOTIFICATIONS` izni ve yüksek öncelikli `willdo_reminders_v1` kanalı; Android'de monokrom **Odak Halkası** bildirim simgesi (`ic_notification`) ve yumuşak çift notalı bildirim sesi (`willdo_chime.wav`), Windows'ta `Reminder` sesi ve uygulama içi bildirim zili; `Ayarlar → Sistem` altında canlı izin rozeti, **Anında test** ve arka plan bildirimini doğrulamak için **10 sn sonra test**.
- **Daha Geniş Masaüstü, Animasyonlar & Performans:** Masaüstü içerik genişliği `1120px`; `prefers-reduced-motion` uyumlu yumuşak görünüm/pencere/tamamlama geçişleri; `120 ms` arama debounce, tek geçişli `O(T)` sayaç hesabı, `150 ms` yazım birleştirme (eşitleme/kapatma öncesinde güvenli flush) ve mobilde hafifletilmiş cam efekti.
- **Birleşik Çerçevesiz Liquid Glass Başlık Çubuğu:** Masaüstünde tek satırlı şeffaf başlık çubuğu (`data-tauri-drag-region` sürükleme alanı, çift tıklama ile ekranı kaplama, ince SVG Windows pencere kontrolleri: küçült / kapla / geri yükle / kapat). Ekran kaplı değilken `1px` çerçeve sınırı görünür; kapatma tuşu `minimizeToTray` ayarını korur.
- **Her Zaman Üstte (Pin) & Pencere Durumu Kalıcılığı:** Araç çubuğundaki sabitleme düğmesi (`#btn-pin-window`) veya Komut Paleti üzerinden pencereyi diğer pencerelerin üstünde tutma. Pencere konumu, boyutu ve durumu masaüstü kabuğu tarafından kalıcı olarak saklanır.
- **Akıllı Türkçe Doğal Dil Hızlı Ekleme (`nlp.js`):** Hem ana görünümde hem `quick-add.html` mini penceresinde yazarken canlı önizleme çipleriyle ayrıştırma (`yarın 14:30 !yüksek #iş her hafta Raporu gönder`, `bugün 09:00 !o hafta içi Günlük kontrol`, `pazartesi !düşük her ay Kira öde #ev`, `25.12 18:15 Hediye al`, `gelecek hafta Toplantı`). Hızlı görev penceresinde elle seçilen tarih/saat alanları her zaman önceliklidir.
- **Komut Paleti (`Ctrl+K`):** Eylemler (`Yeni görev ekle`, `Odak sayacı`, `Her zaman üstte`, `Ayarlar`, `Yedek dışa aktar`, `Güncellemeleri kontrol et`, `Hızlı görev penceresi`), görünümler/listeler ve görevler arasında klavye destekli (`↑/↓`, `Enter`, `Esc`) hızlı geçiş. **`/`** tuşu doğrudan görev aramasına odaklanır.
- **Gizlilik Odaklı Güncelleme Denetleyicisi:** Kişisel veri/telemetri göndermeden Rust tarafında sürüm kontrolü yapar. Açılış kontrolü `Ayarlar → Sistem` sekmesinden kapatılabilir; yeni sürüm bulunduğunda kapatılabilir bir bildirim bandı, canlı indirme/doğrulama çubuğu, **`Güncelle`** düğmesi ve isteğe bağlı **`Releases`** bağlantısı gösterilir.
- **Akıllı ve Özel Listeler + `Buzdolabı`:** `Bugün`, `Planlı`, `Önemli`, `Matris`, `Tümü`, `Buzdolabı` ve `Tamamlanan` görünümleri ile renkli özel listeler. `Buzdolabı` konumundaki görevler `Bugün`, `Planlı`, `Önemli`, `Tümü` ve `Matris` görünümlerinden otomatik olarak hariç tutulur.
- **Eisenhower 2×2 Öncelik Matrisi (`matrix.js`):** Görevleri `Hemen Yap`, `Planla`, `Devret / Hızlandır` ve `Beklet / Ele` kadranlarına ayırır; sürükle-bırak ve erişilebilir seçim menüsüyle taşıma (Geri Al / Yinele destekli).
- **Görev Bağımlılıkları (`dependsOn`):** Görev penceresinde ön koşul seçimi (BFS/DFS döngü korumalı: `A → B → A` engellenir), açık ön koşulu olan görevlerde `Kilitli: …` rozeti, `Kilitlileri gizle` filtresi ve ön koşul tamamlandığında otomatik kilit açma bildirimi.
- **Saatlik Zaman Çizelgesi (`timeblock.js`):** Masaüstü `Bugün` görünümünde açılıp kapanan `07:00–23:00` zaman blokları; sürükle-bırak veya saat seçiciyle yerleştirme, tek tıkla Pomodoro + ortam sesi başlatma ve kaldırma.
- **Isı Haritası, Tekrar Serileri & Haftalık Karne (`analytics.js`):** `İstatistikler & Haftalık Karne` penceresinde (`Ctrl+K` veya odak çubuğu) 26 haftalık etkinlik ısı haritası, son 7 günün özeti (tamamlanan, odak süresi, geciken, öne çıkan etiketler, en güçlü seriler) ve tekrarlayan görev satırlarında `Seri: N` rozeti.
- **Türkçe Sesli Görev Diktesi (`voice.js`):** Ana hızlı ekleme ve `quick-add.html` mini penceresinde sıfır bağımlılıklı Web Speech API (`tr-TR`) mikrofon düğmesi; canlı metin ve otomatik NLP önizleme.
- **Android Yerel Deneyimi & Kaydırma Aksiyonları (`swipe.js`):** `Odak Halkası` uyarlanabilir uygulama simgesi, **Share Sheet** (`Paylaş → WillDo`) ile metin yakalama, **Quick Settings Tile** ile hızlı görev odağı, **Açık/Koyu tema uyumlu ana ekran widget'ı** ve mobilde sağa kaydırarak tamamlama / sola kaydırarak `Akşama`, `Yarına`, `Haftaya` erteleme (Geri Al destekli).
- **Adaptive `ETag` Canlı Eşitleme & QR Eşleştirme (`sync.js`, `qr.js`):** `Ayarlar → Eşitleme` altında `Dengeli (30 sn–5 dk)`, `Hızlı (15 sn–2 dk)` ve `Sadece odak ve manuel` izleme modları; uygulama gizliyken veya çevrimdışıyken sıfır istek / sıfır CPU. Bağlı cihazda **60 sn otomatik gizlemeli QR kodu**, bağlantısız cihazda kamera QR tarayıcı (`BarcodeDetector` destekli cihazlarda, yapıştırma yedeği her zaman açık).
- **Türkçe `#etiket` Desteği:** Görev eklerken (`Rapor #iş #acil`) otomatik ayrıştırma, görev sayfasında çip düzenleyici ve **AND** mantıklı çoklu etiket filtresi.
- **Tekrarlayan Görevler & Saatli Hatırlatıcı:** `Her gün`, `Hafta içi` (Cuma/Cmt/Paz → Pazartesi), `Her hafta` ve `Her ay` (ay sonu kırpmalı: 31 Ocak → 28/29 Şubat). Tamamlandığında orijinal görev geçmişte kalır, yeni aktif klon üretilir; **Geri Al / Yinele** tek adımda atomik çalışır.
- **Sürükle-Bırak + Klavye Sıralama:** Görev satırlarını sürükleyerek veya **`Alt + ↑ / ↓`** ile yeniden sıralama; kenar çubuğundaki listelere sürükleyip taşıma.
- **Çoklu Tema (3 Skin) ve Görünüm Yoğunluğu (`skin.js`):** `Ayarlar → Görünüm` sekmesinden veya `Ctrl+K` Komut Paleti üzerinden **Apple HIG (Liquid Glass)**, **Windows 11 Fluent** ve **Kağıt & Mürekkep** temaları arasında anında geçiş; ayrıca satır aralıklarını daraltan **Rahat / Kompakt** görünüm yoğunluğu. Seçim ana pencere ve hızlı görev mini penceresinde (`quick-add.html`) senkronize çalışır.
- **Süre Tahmini (`estimateMin`):** Doğal dil girdisinde (`~30dk`, `1.5sa`) veya görev penceresindeki `Tahmini süre (dk)` alanıyla görevlere süre atama.
- **Dünü Devret (Rollover):** `Bugün` görünümünde gecikmiş açık görevler olduğunda beliren bant ve `Planla` penceresi ile her görevi tek tıkla bugüne alma, yarına erteleme, tamamlama, silme veya tümünü bugüne taşıma (atomik Geri Al / Yinele destekli).
- **Pomodoro Odak Sayacı, HUD Mini Modu, Ortam Sesi & Sessiz Mod:** Kaymasız hedef-zaman damgalı sayaç; `25/5`, `50/10` ve `15/3` hazır odak profilleri; dikkat dağıtıcı öğeleri gizleyip alt görevleri gösteren **Odak HUD** mini modu; sıfır bağımlılıklı çevrimdışı Web Audio **Ortam Sesi Mikseri** (`Yağmur`, `Kahverengi gürültü`, `Kütüphane uğultusu`) ve odak fazı çalışırken gelen hatırlatmaları kuyrukta bekleten **Sessiz Odak Modu**.
- **Görev Şablonları & Çoklu Seçim:** Görev penceresinden `Şablon olarak kaydet` ve `Şablonlar` penceresinden tekrar kullanılabilir görev oluşturma (atomik Geri Al destekli); `Seç` modu, `Ctrl/Cmd+Tık` ve `Shift+Tık` aralık seçimiyle toplu tarih/liste/etiket/tamamlama/silme işlemleri.
- **Uygulama İçi Erteleme Bandı:** Windows bildirimiyle birlikte `15 dk ertele`, `1 saat ertele` ve `Tamamla` aksiyonları (`reminder:due` + tarayıcı fallback).
- **Mini Hızlı Görev Penceresi (`quick-add.html`):** Sistem tepsisi ve global kısayol (`Ctrl+Shift+Space`) ile açılan kompakt `460×188` pencere; yalnızca `add_quick_task` IPC komutu kullanır.
- **3 Adımlı Kurulum Sihirbazı & 5 Sekmeli Ayarlar:** Atlanabilir ve yeniden açılabilir kurulum sihirbazı; `Genel`, `Veri ve Yedek`, `Sistem`, `Görünüm` ve `Eşitleme` sekmeleri. (Yerel yedek dışa/içe aktarma masaüstü uygulamasında sunulur; mobilde `Eşitleme` sekmesindeki GitHub gizli Gist kullanılır.)
- **Android (`.apk`) & GitHub Gizli Gist Eşitleme:** Android güvenli alan (`safe-area-inset`) uyumlu mobil arayüz ve isteğe bağlı, yalnızca `gist` yetkili kişisel token ile PC ↔ Android görev/liste/şablon eşitlemesi (silme kayıtları 30 gün saklanan `tombstones` ile korunur).
- **Atomik Kalıcılık & v1→v2 Migrasyon:** Masaüstünde `%APPDATA%/WillDo/data.json` (`.bak` kurtarmalı); tarayıcıda `localStorage` (`willdo_state_v2`). Eski `willdo_state_v1` verisi silinmeden otomatik dönüştürülür.

## Proje Yapısı (Sıfır Bundler)

```text
WillDo/
├── src/                        # Tauri frontendDist (saf HTML5, CSS3, ES modules)
│   ├── index.html              # Ana pencere
│   ├── quick-add.html          # Hızlı görev mini penceresi
│   ├── favicon.svg             # Seçilen Focus Halo simgesi
│   ├── styles/
│   │   ├── base.css            # Skin-bağımsız yerleşim (sabit hex renk yok)
│   │   └── skins/              # apple-hig.css (varsayılan), windows-fluent.css, paper-ink.css
│   └── js/                     # app, home, quick-add, nlp, palette, schema, storage, sync, qr, voice, swipe, analytics, matrix, timeblock, tags, recurrence, dnd, timer, ambient, rollover, templates, bulk, onboarding, settings, reminders, skin, dom
└── src-tauri/                  # Tauri v2 Rust kabuğu, atomik depolama ve NSIS kurulum yapılandırması
```

## CSS Skin Motoru

- `src/index.html` ve `src/quick-add.html` varsayılan olarak `<html lang="tr" data-skin="apple-hig">` kullanır.
- Yerleşik 3 tema (`apple-hig`, `windows-fluent`, `paper-ink`) ve 2 yoğunluk modu (`comfortable`, `compact`) `src/js/skin.js` üzerinden `data-skin` ve `data-density` öznitelikleriyle `base.css` veya bileşen koduna dokunulmadan yönetilir.
- Açık, koyu veya sistem görünümü (`prefers-color-scheme`) masaüstünde sol alt köşedeki tema düğmesiyle, mobilde ise `Ayarlar → Görünüm` sekmesinden cihaz bazlı değiştirilebilir (`themeMode` yerel ayardır; PC ve telefon farklı temada kalabilir).

## Android (`.apk`) ve GitHub Gizli Gist Eşitleme

WillDo, Windows masaüstüne ek olarak Android telefonlarda da çalışacak şekilde yapılandırılmıştır. Android'de Windows'a özgü kontroller (`Otomatik başlat`, `Tepsiye küçült`, `Global kısayol`) gizlenir; bildirimler, odak sessiz modu, tema ve güncelleme kontrolü aktif kalır. Çentik/jest çubuğu alanları `env(safe-area-inset-*)` ile korunur.

### İsteğe Bağlı Eşitleme Kurulumu (3 Adım)

Eşitleme varsayılan olarak kapalıdır; hiçbir veri üçüncü taraf bir sunucuya gönderilmez.

1. **Token oluştur:** `Ayarlar → Eşitleme` sekmesinde **`GitHub'da 'gist' Token Oluştur`** düğmesine dokun. Açılan GitHub sayfasında yalnızca **`gist`** izni işaretli olur; token'ı üret ve kopyala.
2. **İlk cihazı bağla:** Token'ı `GitHub Token (gist)` alanına yapıştır ve **`Bağlan ve Eşitle`** düğmesine bas. Token yalnızca o cihazda saklanır ve bağlantı sonrası input alanından anında temizlenir. WillDo otomatik olarak gizli (secret) bir Gist oluşturur.
3. **İkinci cihazı bağla:** İlk cihazdaki **Gizli Gist ID** değerini kopyala; diğer cihazda (PC veya Android) token + Gist ID girerek **`Bağlan ve Eşitle`** de. Bundan sonra yerel düzenlemeler `5 sn` gecikmeyle otomatik gönderilir; uygulama açıldığında veya odaklandığında (`>= 15 sn` aralıklı) güncellemeler sessizce çekilir.

Araç çubuğundaki eşitleme düğmesi veya `Ctrl+K` Komut Paleti (`Şimdi eşitle`, `Eşitleme ayarları`) ile istediğiniz zaman elle eşitleyebilirsiniz.

## Klavye Kısayolları

| Kısayol | İşlev |
| :--- | :--- |
| `H` | Ana Sayfa görünümüne dön |
| `Alt+←` | Önceki görünüme dön / açık pencereyi kapat |
| `Ctrl+K` | Komut paletini aç |
| `/` | Görev veya `#etiket` ara |
| `N` | Hızlı görev ekle alanına odaklan |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Geri al / Yinele |
| `Alt+↑` / `Alt+↓` | Seçili görevin sırasını değiştir |
| `Ctrl+,` | Ayarları aç |
| `Esc` | Açık pencereyi / hızlı görev penceresini kapat |
| `Ctrl+Shift+Space` | Global hızlı görev penceresi (masaüstü, ayarlardan değiştirilebilir) |

## Geliştirme, Doğrulama ve Derleme

### Tarayıcıda Önizleme

```bash
cd src
python -m http.server 8765 --bind 127.0.0.1
```

### Söz Dizimi ve Kontrast Doğrulaması

```bash
node --check src/js/*.js
```

### Masaüstü Derleme & NSIS Kurulum Paketi (Tauri v2 / Windows)

Windows kurulum paketi `currentUser` modunda, `lzma` sıkıştırmalı, Türkçe/İngilizce dil destekli NSIS yükleyici olarak yapılandırılmıştır (`src-tauri/tauri.conf.json`).

```bash
cd src-tauri
cargo test
cargo tauri build
```
