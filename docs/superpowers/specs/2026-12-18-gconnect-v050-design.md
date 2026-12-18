# Gconnect v0.5.0 — Desain

Tanggal: 2026-12-18
Status: menunggu persetujuan

## 1. Intent dan kenapa

Gemini Web (`gemini.google.com`) harus bisa menjalankan aksi di PC Windows pengguna
lewat extension browser + bridge lokal, dengan persetujuan manusia untuk aksi yang
berisiko. v0.4.0 sudah berjalan untuk 5 aksi dasar, tetapi audit kombinasi tiga
auditor menemukan 9 cacat material (3 di antaranya keamanan) dan pengguna meminta
nama baru **Gconnect**, 5 fitur tambahan, serta UI panel yang sudah diaudit.

Perubahan ini mengganti nama, menutup 9 temuan, dan menambah 5 fitur dalam satu
rilis v0.5.0 tanpa dependensi npm baru.

## 2. Goals

1. Nama produk menjadi **Gconnect** di manifest, panel, bridge, dan README.
2. 9 temuan audit tertutup, masing-masing dengan bukti uji.
3. Lima fitur baru bekerja: `ambil_layar`/`baca_klip`/`tulis_klip`, batch aksi,
   izin awet per aksi + auto-tolak + notifikasi, panel MCP, jeda darurat.
4. UI panel memakai desain kaca gelap (glassmorphism) yang sudah diaudit
   (impeccable detect 0 temuan) dan porting ke `panel.html`/`panel.css`.
5. `node bridge/selftest.mjs` dan `node extension/content/protocol.test.mjs` lulus.

## 3. Non-goals / Anti-goals

- Tidak menambah dependensi npm; bridge tetap Node stdlib.
- Tidak menerjemahkan UI (semua Bahasa Indonesia).
- Tidak memigrasikan data v0.3.0 (`GeminiOnDuty`) dan tidak menyentuh folder itu.
- Tidak ada auto-upload gambar ke chat Gemini di v0.5.0 (selector upload belum
  terverifikasi; `ambil_layar` menyimpan PNG + menyalin ke clipboard).
- Anti-goal: aksi `jalankan_perintah` bisa disetujui otomatis tanpa klik. Tidak
  boleh terjadi lewat jalur mana pun.
- Tidak memakai fitur Gemini **Connected Apps / MCP HTTPS** (dialog "Connect to an MCP
  server"): butuh URL `https://` yang dijangkau server Google → butuh tunnel publik,
  latensi lebih tinggi dari loopback extension, dan kartu izin panel hilang. Extension
  tetap satu-satunya jalur.

## 4. Batasan

- Bridge: HTTP 127.0.0.1, port 38471–38475, header `x-bridge-token`,
  `timingSafeEqual`, tolak Origin non-extension, body maks 2 MB.
- Extension: MV3, service worker bisa mati kapan saja; state durable di
  `chrome.storage.local` (atau `.session` bila memang sesi).
- Token di `bridge/state.json` dipertahankan apa adanya agar pengguna tidak perlu
  pairing ulang. `state.json` tetap tidak boleh terbaca aksi mana pun.
- Tidak bisa menguji DOM Gemini sungguhan dari terminal; perilaku selector adalah
  asumsi sampai diuji di Edge.

## 5. Pendekatan yang dipertimbangkan

| | Pendekatan | Trade-off | Keputusan |
|---|---|---|---|
| A | Perbaiki di tempat: satu bridge + satu extension, state izin di service worker, guard atomik + idempotency key di bridge | Paling sedikit kode; reload extension mereset sesi | **Dipilih pengguna** |
| B | Sumber izin di bridge (allowlist + antrean + expiry di server) | +200 baris; token tetap satu-satunya gerbang | Ditolak |
| C | Rilis keamanan dulu (v0.4.1), fitur menyusul (v0.5.0) | 2 rilis, fitur menunggu | Ditolak |

## 6. Keputusan desain

### 6.1 Nama

- `manifest.json`: `name` dan `action.default_title` → `Gconnect`; `version` → `0.5.0`.
- `globalThis.GeminiDuty` → `globalThis.Gconnect` di `protocol.js`, `adapter.js`, `panel.js`.
- Kunci dedupe `sessionStorage` `god:seen` → `gconnect:seen`.
- `mcp.mjs` `clientInfo.name` → `gconnect-bridge`, versi 0.5.0.
- `server.mjs` banner & `/status` → `Gconnect`, `versi: "0.5.0"`.
- `panel.html` judul & header → `Gconnect`.
- `README.md` & `start.ps1` (bila menyebut nama) → `Gconnect`.
- Folder proyek `Connector-Gemini` tidak diubah.

### 6.2 Perbaikan 9 temuan audit

| # | Temuan | Perbaikan |
|---|---|---|
| 1 | `alwaysAllow` global permanen, tak bisa dimatikan | Hapus `alwaysAllow`. Ganti `allowlist: { aksi: true }` di `chrome.storage.local`, hanya untuk 4 aksi baca (`lihat_folder`, `baca_file`, `baca_klip`, `ambil_layar`), default semua `false`, dikelola di seksi panel "Izin awet" (checkbox per aksi + tombol cabut). Checkbox di kartu izin = "Selalu izinkan `<aksi>`" dan hanya muncul bila aksi eligible. `jalankan_perintah`, `tulis_file`, `buka_aplikasi`, `tulis_klip` tidak pernah eligible. Auto-approve hanya bila SEMUA aksi dalam batch eligible+tercentang. |
| 2 | `risiko`/`label` dari JSON Gemini | `parseBlock` mengabaikan `obj.risiko`; `risiko` & `label` selalu dari `ACTIONS[aksi]` lokal. `ringkasan` tetap ditampilkan sebagai kalimat Gemini, diberi label "Kata Gemini", dan bukan dasar penilaian risiko. Panel selalu menampilkan `data` mentah. Test `protocol.test.mjs` diubah: "risiko dari Gemini diabaikan". |
| 3 | Baca/tulis folder bridge lolos lewat `\\?\` atau nama 8.3 | `resolvePath` menolak input berawalan `\\?\` / `\\.\`. `inside()` membandingkan `fs.realpathSync.native` (path yang ada) atau realpath direktori induk (untuk target tulis). Berlaku untuk baca dan tulis. |
| 4 | Pending tanpa state machine; eksekusi ganda; bangkit setelah Tolak | `pending.state`: `'pending' → 'executing' → 'done'`. `executePending` mengklaim dengan flag modul `busy` sebelum `await` pertama (atomik karena satu utas) dan menolak bila state bukan `pending`. `REJECT_PENDING` ditolak saat `executing`. `CLEAR_PENDING` hanya menghapus saat `pending`/`done`. Bridge: `/execute` menerima `requestId`; cache `Map` 100 entri terakhir memutar ulang hasil tanpa menjalankan ulang. |
| 5 | Hash ditandai `seen` sebelum diterima | Adapter menandai `seen` hanya setelah background menjawab `{ok:true}` atau `{ok:true, duplicate:true}`. Bila `{ok:false, retry:true}` hash tidak ditandai dan scan berikutnya mengirim ulang. Background menyimpan `seenHashes` (100 terakhir, `chrome.storage.local`) → hash yang pernah selesai/queued dibuang sebagai `duplicate`. |
| 6 | Panel menimpa input token tiap 10 detik | `panel.js` hanya menulis `#token`/`#port` bila field tidak fokus dan tidak `dirty` (flag di-set saat `input`, dihapus saat Simpan). |
| 7 | Error tombol Izinkan di elemen `hidden` | Tambah `#alert` (role=alert) di luar `#result-box`; semua error aksi (token kosong, bridge mati, 401) tampil di situ. |
| 8 | Riwayat selalu merah (`hasil` vs `status`) | Panel membaca `h.hasil` (`ok` / `gagal` / `ditolak`). |
| 9 | `lihat_folder` tidak cek `assertReadable` | Panggil `assertReadable` di `lihat_folder`. |
| kecil | Mojibake `memuat…` di `panel.html` | Tulis ulang file UTF-8 (tanpa BOM). |

Catatan diterima (bukan diperbaiki): cek Origin bukan autentikasi — token tetap
gerbang sebenarnya; `chrome-extension://palsu` lolos regex tapi tetap butuh token.
`mcp.mjs` `shell:true` di Windows dipertahankan agar `npx`/`node` teresolvsi; file
`mcp-servers.json` dijaga seperti token.

### 6.3 Fitur baru

#### A. `ambil_layar`, `baca_klip`, `tulis_klip` (bridge `actions.mjs`)

| Aksi | Perilaku | Risiko | Eligible izin awet |
|---|---|---|---|
| `ambil_layar` | PowerShell + `System.Windows.Forms`/`System.Drawing`: `CopyFromScreen` seluruh `VirtualScreen` → PNG ke `Pictures\Gconnect\layar-<yyyyMMdd-HHmmss>.png` → salin ke clipboard → balas `{path, lebar, tinggi, ukuran}`. | rendah | ya |
| `baca_klip` | `Get-Clipboard -Raw`, paksa output UTF-8 (`[Console]::OutputEncoding`), potong 8000 char. Bila clipboard bukan teks → error jelas. | sedang | ya |
| `tulis_klip` | `Set-Clipboard` dengan nilai dikirim base64 UTF-8 (aman dari kutip/karakter khusus). | sedang | tidak |

Eligibility izin awet: `lihat_folder`, `baca_file`, `baca_klip`, `ambil_layar` (4 aksi baca).
`tulis_klip` dan semua aksi tulis/eksekusi tidak pernah eligible.

#### B. Batch aksi beruntun

- Protokol: beberapa blok ```` ```gemini-pc ```` dalam SATU balasan Gemini = satu batch
  (maks 5 aksi; kelebihan dipotong dan dilaporkan).
- `adapter.js` mengumpulkan semua aksi baru dalam satu hasil scan → kirim satu pesan
  `ACTIONS_DETECTED { actions: [...] }`. Bila background menjawab retry, hash tidak
  ditandai.
- `pending = { batch: [{aksi,label,risiko,ringkasan,data,hash}], tabId, at, expiresAt, state }`.
- Kartu izin menampilkan daftar aksi (label + badge risiko kanonik + data mentah per
  aksi). Setujui → eksekusi berurutan; berhenti di kegagalan pertama; hasil tiap aksi
  digabung ke satu teks `HASIL ...` dan dikirim ke chat.
- `/execute` per aksi dengan `requestId = hash(pending.at + hash aksi + index)`.
- Primer (`rules()`) diubah: "Boleh sampai 3 blok gemini-pc dalam satu balasan; semuanya
  masuk satu kartu izin."

#### C. Izin awet + auto-tolak + notifikasi

- `allowlist` (6.2 butir 1) di panel seksi "Izin awet", 4 checkbox + teks peringatan.
- `PENDING_TTL_MS = 5 * 60 * 1000`. `expiresAt = at + TTL`. `chrome.alarms.create('gconnect-expiry', { when: expiresAt })`; `onAlarm` → bila pending masih `pending` → `POST /reject` (hasil `kedaluwarsa`), `pending = null`, notifikasi "Izin kedaluwarsa".
- Notifikasi desktop (`chrome.notifications`) saat pending menunggu: judul "Gconnect — menunggu izin", isi label aksi. Klik notifikasi → buka side panel untuk tab Gemini aktif bila memungkinkan.
- Manifest menambah permission `alarms`, `notifications`.
- Bila auto-approve (allowlist) → tanpa notifikasi, tanpa kartu.

#### D. Panel MCP

- Seksi "Server MCP" (flat, bukan kaca): tombol "Muat ulang" → `POST /mcp/reload`;
  daftar server → tools (nama + deskripsi). Pilih tool → textarea argumen JSON →
  tombol "Jalankan" → membuat `pending` bertipe MCP `{mcp:{server, tool, arguments}}`
  yang tampil sebagai kartu izin (risiko `sedang`, tidak eligible izin awet) →
  setujui → `POST /mcp/execute {server, tool, arguments, disetujui:true}` → hasil
  masuk result box dan riwayat.
- Bridge tidak berubah untuk route MCP.

#### E. Jeda darurat

- `paused: boolean` di `chrome.storage.local` (persisten sampai dilanjutkan).
- Saat `paused`: `ACTIONS_DETECTED` diabaikan (jawab `{ok:false, paused:true}`;
  adapter tidak menandai seen), pending yang ada ditolak + dihapus, kartu izin
  diganti banner "Gconnect dijeda".
- Kontrol: tombol "Jeda"/"Lanjutkan" di header panel + banner besar saat dijeda.

### 6.4 Keputusan yang diambil sendiri (perlu kamu cek)

1. **Izin awet untuk 4 aksi baca** (`lihat_folder`, `baca_file`, `baca_klip`,
   `ambil_layar`), default mati semua. `baca_klip`/`ambil_layar` tetap bisa
   di-awetkan karena read-only, meski hasilnya bisa sensitif — panel memberi
   peringatan. Aksi tulis/eksekusi tidak pernah eligible.
2. **`ambil_layar` tidak auto-upload ke chat**; PNG disimpan di
   `Pictures\Gconnect\` dan disalin ke clipboard. Pengguna menempel dengan Ctrl+V.
3. **Batch berhenti di kegagalan pertama**; sisa aksi tidak dijalankan dan
   dilaporkan "dibatalkan karena aksi sebelumnya gagal".
4. **TTL 5 menit** dan notifikasi hanya saat menunggu.
5. **Jeda bersifat persisten** sampai dilanjutkan (fail-safe).
6. **Token sama** (`bridge/state.json` tidak diubah) — tidak perlu pairing ulang.
7. **Versi 0.5.0** di manifest, `/status`, panel, README.

### 6.5 Kontrak yang berubah

- Pesan extension baru: `ACTIONS_DETECTED` (menggantikan `ACTION_DETECTED`),
  `SET_ALLOWLIST`, `SET_PAUSED`, `MCP_LIST`, `MCP_RUN` (membuat pending MCP).
- State baru di `chrome.storage.local`: `allowlist`, `paused`, `seenHashes`,
  `pending.state`, `pending.batch`, `pending.expiresAt`. `alwaysAllow` dihapus.
- `/execute` body menambah `requestId` opsional; respons sama.
- `/status` `versi: "0.5.0"`.

### 6.6 Panel UI

Porting desain `preview/panel-preview.html` (kaca gelap, aksen netral, hanya kartu
izin dan kartu hasil yang berkaca; seksi lain flat dengan garis pemisah). Semua
temuan antislop/impeccable sudah diterapkan: tanpa glow berwarna, teks minimum 12px,
kontras ≥ 4.5:1, fokus keyboard terlihat, `aria-live` pada kartu izin, `role=alert`
pada pesan galat. Seksi tambahan: banner jeda, daftar aksi batch, izin awet, MCP.

**Bahasa visual status (revisi anti-slop):** tidak ada badge/chip pill berwarna pastel.
- Risiko = titik kotak 7px berwarna + teks tinta (`ink-soft`); item batch berisiko
  tinggi/sedang diberi garis tepi kiri 2px berwarna.
- Status riwayat & MCP = titik bulat 6px berwarna + teks tinta (tanpa latar chip).
- Status koneksi di header = `● terhubung` polos, tanpa kapsul.
- Warna hanya dipakai pada titik dan garis tepi; teks tetap tinta. Skala teks minimum
  12px; kontras teks ≥ 4.5:1.

## 7. Yang diserahkan ke builder

- Memilih nama fungsi/struktur internal yang tidak disebut di sini.
- Menulis teks bantuan singkat di panel.
- Detail PowerShell untuk clipboard/layar (selama kontrak hasilnya sesuai).
- Urutan implementasi dan commit.

## 8. Verifikasi

- `node bridge/selftest.mjs`: semua tes lama + tes baru — `\\?\` dan short path
  ditolak, `lihat_folder` folder bridge ditolak, idempotency key memutar ulang hasil,
  `baca_klip`/`tulis_klip` round-trip, `ambil_layar` menghasilkan file PNG di folder
  uji.
- `node extension/content/protocol.test.mjs`: risiko dari Gemini diabaikan,
  `extractFromText` multiple blok, daftar aksi baru, rules menyebut batch.
- `node --check` semua file JS.
- Uji manual di Edge (setelah dipasang): kartu izin muncul, batch, izin awet, jeda,
  MCP, expiry.
