# Connector-Gemini

Beri **Gemini web** (gemini.google.com) akses ke file dan shell di komputer lokal.

Gemini web tidak bisa memanggil `localhost` sendiri. Jadi ada dua bagian:

- `bridge/server.mjs` — server HTTP kecil di `127.0.0.1:8765` yang mengeksekusi tool di komputermu. Tanpa dependency, cukup Node.
- `extension/` — Chrome extension yang memantau balasan Gemini, menangkap blok JSON berisi tool call, menjalankannya lewat bridge, lalu menaruh hasilnya ke kotak chat.

## Pasang

1. Jalankan bridge:

   ```powershell
   .\start.ps1
   ```

   Token tercetak di terminal.

2. Load extension:
   - buka `chrome://extensions`
   - aktifkan **Developer mode**
   - **Load unpacked** → pilih folder `C:\Users\shint\Projects\Connector-Gemini\extension`

3. Klik ikon extension → paste token → **Simpan** → **Tes**.

4. Buka `gemini.google.com`, chat baru, klik **Copy primer** di popup, tempel sebagai pesan pertama.

5. Minta apa saja, misal: *"list isi folder Downloads lalu cari file pdf terbesar"*.

## Tool

| Tool | Args | Fungsi |
|---|---|---|
| `run_shell` | `cmd`, `cwd?` | Jalankan perintah PowerShell (timeout 120s) |
| `read_file` | `path`, `max_chars?` | Baca file teks |
| `write_file` | `path`, `content` | Tulis/timpa file |
| `list_dir` | `path` | Daftar isi folder |

## Keamanan

- Server hanya listen di `127.0.0.1`, tidak bisa diakses dari LAN.
- Setiap request wajib token (`bridge/token.txt`, dibuat otomatis).
- Request dengan `Origin: https://...` ditolak, jadi halaman web lain tidak bisa memanggilnya.
- Semua pemanggilan dicatat di `bridge/audit.log`.

Bridge ini menjalankan perintah shell apa pun sebagai user kamu. Perlakukan token seperti password.

## Kalau Gemini ubah tampilan

Deteksi tool call ada di `extension/content.js`. Yang dicari: elemen `<code>` di luar pesan user yang isinya JSON valid dengan field `tool`. Kalau Gemini mengganti struktur DOM, sesuaikan selector `SKIP` dan `composer()`.
