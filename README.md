# Gconnect v0.5.0

Beri **Gemini web** (gemini.google.com) akses ke file, clipboard, layar, dan shell di PC Windows — dengan kartu persetujuan di panel extension.

Gemini web tidak bisa memanggil `localhost` sendiri. Jadi ada dua bagian:

- `bridge/server.mjs` — server HTTP kecil di `127.0.0.1` (port 38471–38475) tanpa dependensi npm, cukup Node.js.
- `extension/` — ekstensi Chrome/Edge (MV3) yang memantau balasan Gemini, menangkap blok aksi `gemini-pc`, meminta izin lewat panel, menjalankan aksi lewat bridge, lalu mengirim hasilnya ke kotak chat.

## Pasang

1. Jalankan bridge:

   ```powershell
   .\start.ps1
   ```

   Token tercetak di terminal (juga tersimpan di `bridge/state.json`, jangan dibagikan).
   Jalankan dari folder proyek; jangan tempel isi `start.ps1` ke terminal (kalau ditempel, `$PSScriptRoot` kosong dan `bridge\server.mjs` tidak ditemukan). Skrip di repo ini sengaja ASCII-only agar aman di Windows PowerShell 5.1.

2. Muat extension:
   - buka `edge://extensions` (atau `chrome://extensions`)
   - aktifkan **Developer mode**
   - **Load unpacked** → pilih folder `extension` proyek ini

3. Klik ikon Gconnect → panel terbuka → tempel token → **Simpan** → **Tes koneksi**.

4. Buka `gemini.google.com`, chat baru, klik **Kirim ke chat** di seksi "Aturan untuk Gemini".

5. Minta apa saja, misal: *"lihat isi folder Downloads"*. Gemini membalas dengan blok `gemini-pc`; kartu izin muncul di panel → **Izinkan**.

## Aksi

| Aksi | Data | Risiko | Izin awet |
|---|---|---|---|
| `lihat_folder` | `{lokasi}` | rendah | ya |
| `baca_file` | `{lokasi}` | rendah | ya |
| `baca_klip` | `{}` | sedang | ya |
| `ambil_layar` | `{}` | rendah | ya |
| `tulis_file` | `{lokasi, isi}` | sedang | tidak |
| `tulis_klip` | `{isi}` | sedang | tidak |
| `buka_aplikasi` | `{target}` | sedang | tidak |
| `jalankan_perintah` | `{perintah, alasan?}` | tinggi | tidak |

Alias folder: `home`, `desktop`, `documents`, `downloads`, `pictures`, `music`, `videos`.

## Fitur v0.5.0

- **Batch** — Gemini boleh menaruh sampai 3 blok `gemini-pc` dalam satu balasan (maks 5 dijalankan); semuanya masuk satu kartu izin, dieksekusi berurutan, berhenti di kegagalan pertama.
- **Izin awet** — hanya untuk 4 aksi baca (`lihat_folder`, `baca_file`, `baca_klip`, `ambil_layar`), default mati, dikelola di seksi "Izin awet" panel. Aksi tulis/eksekusi tidak pernah auto-approve.
- **Auto-tolak** — izin yang tidak dijawab dalam 5 menit kedaluwarsa dan tercatat `kedaluwarsa` di riwayat; notifikasi desktop saat izin menunggu.
- **Layar & clipboard** — `ambil_layar` menyimpan PNG ke `Pictures\Gconnect\` dan menyalin gambar ke clipboard (tempel dengan Ctrl+V); `baca_klip`/`tulis_klip` membaca/menulis clipboard teks.
- **Panel MCP** — daftar server dari `bridge/mcp-servers.json` (format `{ "mcpServers": { "nama": { "command": "...", "args": [...] } } }`), pilih tool + argumen JSON → tetap lewat kartu izin → `POST /mcp/execute`.
- **Jeda darurat** — tombol **Jeda** di header membekukan semua permintaan Gemini (persisten sampai **Lanjutkan**); pending yang ada ditolak.

## Keamanan

- Bridge hanya listen di `127.0.0.1`, wajib header `x-bridge-token` (dibandingkan `timingSafeEqual`), menolak Origin non-extension, body maks 2 MB.
- `risiko` dan `label` selalu diambil dari tabel lokal extension — field `risiko` dari balasan Gemini diabaikan.
- Baca/tulis tidak bisa menjangkau folder `bridge/` (token, riwayat, config MCP): dicek dengan `realpath`, prefix `\\?\`/`\\.\` ditolak, junction/symlink/8.3 short name ter-resolve.
- `/execute` menerima `requestId` untuk idempotency (maks 100 hasil diputar ulang, tidak dieksekusi dua kali).
- `jalankan_perintah` memblokir `format`, `diskpart`, `bcdedit`, `shutdown`, penghapusan yang menyasar `\Windows`, dan `reg delete` HKLM.
- Semua pemanggilan dicatat di `bridge/history.json` (maks 200 entri).

Bridge ini menjalankan perintah shell sebagai user kamu. Perlakukan token seperti password.

## Skill untuk Gemini Web

File skill siap-upload ada di `gemini-skill/SKILL.md` (atau zip `gemini-skill/gconnect-skill.zip` berisi `SKILL.md` di root).

- Buka `gemini.google.com` → **Skills** → **Upload skill** → pilih zip tersebut, atau
- tempel isi `SKILL.md` ke instruksi Gem / Custom instructions.

Skill ini mengajarkan Gemini delapan aksi Gconnect v0.5.0 (termasuk clipboard dan layar), format blok `gemini-pc` tanpa field `risiko` (risiko selalu ditentukan extension), batch 1–3 blok per balasan, dan cara membaca balasan `HASIL`.

## Tes

```powershell
node bridge\selftest.mjs
node extension\content\protocol.test.mjs
node extension\test\background.test.mjs
```

## Kalau `start.ps1` gagal

- Error `Cannot find module ...\bridge\server.mjs`: pastikan perintah dijalankan dari folder proyek (`Set-Location C:\Users\shint\Projects\Connector-Gemini` lalu `.\start.ps1`), bukan menempel isi skrip.
- Error `The string is missing the terminator` atau muncul karakter aneh seperti `â€”`: file `.ps1` tersimpan non-ASCII dan dibaca Windows PowerShell 5.1 sebagai ANSI. Simpan ulang sebagai ASCII/UTF-8 dengan BOM. Semua skrip `.ps1/.cmd/.bat` dan blok kode PowerShell di panduan dijaga ASCII-only oleh `node bridge\selftest.mjs`.

## Kalau Gemini ubah tampilan

Selector DOM ada di `extension/content/adapter.js` (`SELECTORS`). Yang dicari: elemen `<code>`/`<pre>` di luar pesan user yang berisi JSON valid dengan field `aksi`. Kalau Gemini mengganti struktur DOM, sesuaikan `containers`, `composer`, `send`, dan `userBlock`.
