# Gconnect · Uji mode akses dan pengiriman otomatis

18 Desember 2026 · Windows · Chromium lokal, profil sementara · Node.js v24.14.1

**68 pemeriksaan lulus.** Halaman chat adalah simulasi lokal. Ekstensi MV3, bridge HTTP lokal dan PowerShell dijalankan sungguhan pada tes integrasi. Tes ini belum memverifikasi selector Gemini Web di akun pengguna atau panel samping native Edge.

![Panel Gconnect pada lebar 360 px](../../preview/gconnect-full.png)

## Bukti dan batas pengujian

- Sebelum perbaikan, tes Chromium memproses satu blok `baca_file` dari riwayat tanpa pesan baru. Sesudah perbaikan, jumlah aksi saat halaman dibuka adalah nol.
- Balasan simulasi memicu `Write-Output GCONNECT_OK`. Tes memastikan pesan kedua di halaman adalah satu hasil PowerShell, kartu izin tidak tampil dan tombol kirim ulang tersembunyi.
- Pemeriksaan ZIP terpisah memastikan satu entri `SKILL.md` di root dan isi byte identik dengan sumber.
- Pemeriksaan kode menggunakan daftar dan aturan OCR untuk 10 dari 10 file kode. Dua dokumen dibaca terpisah dan arsip diperiksa langsung.
- Uji langsung yang tersisa dilakukan dengan mengirim permintaan baru di Gemini Web pada Edge. Kriteria keberhasilan adalah satu pesan hasil di percakapan asal dan tidak ada klik tambahan setelah memilih mode penuh.

## Log pengujian

### Format aksi · 27 lulus

`node extension/content/protocol.test.mjs`

```text
PASS  global Gconnect ada
PASS  blok valid
PASS  ringkasan diambil
PASS  risiko default dari aksi
PASS  risiko dari Gemini diabaikan (tinggi tetap tinggi)
PASS  risiko dari Gemini diabaikan (baca_file tidak bisa jadi tinggi)
PASS  label selalu dari tabel lokal
PASS  JSON belum lengkap ditolak
PASS  aksi tak dikenal ditolak
PASS  nama properti bawaan ditolak
PASS  teks biasa ditolak
PASS  kurung kurawal di dalam string aman
PASS  prosa sebelum JSON dilewati
PASS  fence dalam teks terdeteksi
PASS  fence tanpa label terdeteksi
PASS  dua fence dalam satu teks terdeteksi
PASS  hash stabil
PASS  hash beda untuk isi beda
PASS  aksi baru dikenal
PASS  izin awet hanya 4 aksi baca
PASS  aksi tulis/eksekusi tidak eligible izin awet
PASS  aturan memuat bentuk blok
PASS  aturan menyebut batch
PASS  aturan memakai nama Gconnect
PASS  normalizeText menyamakan baris baru rich editor
PASS  semua contoh JSON di aturan valid
PASS  contoh baca_file memakai backslash benar

27 lulus, 0 gagal
```

### Izin dan bridge lokal · 30 lulus

`node extension/test/background.test.mjs`

```text
PASS  aksi non-eligible menunggu izin
PASS  hash sama dibuang sebagai duplicate
2026-12-18T02:15:00.579Z POST /execute aksi=tulis_file hasil=ok status=200
PASS  dua EXECUTE_PENDING bersamaan hanya satu yang jalan
PASS  tulis_file selesai dan terkirim
PASS  tolak setelah selesai ditolak
2026-12-18T02:15:00.610Z POST /execute aksi=tulis_file hasil=ok status=200
PASS  REJECT_PENDING setelah executing juga ditolak
PASS  REJECT_PENDING saat executing ditolak
2026-12-18T02:15:00.621Z POST /execute aksi=baca_file hasil=gagal status=400
PASS  batch berhenti di kegagalan pertama
PASS  allowlist menolak aksi non-eligible
2026-12-18T02:15:00.632Z POST /execute aksi=lihat_folder hasil=ok status=200
PASS  lihat_folder ter-awetkan langsung jalan
PASS  batch campuran tetap minta izin
2026-12-18T02:15:00.640Z POST /reject aksi=lihat_folder hasil=ok status=200
2026-12-18T02:15:00.648Z POST /reject aksi=tulis_klip hasil=ok status=200
2026-12-18T02:15:00.656Z POST /reject aksi=tulis_klip hasil=ok status=200
PASS  jeda menolak pending dan mengabaikan aksi baru
PASS  aksi baru saat pending -> retry
2026-12-18T02:15:00.664Z POST /reject aksi=tulis_klip hasil=ok status=200
PASS  MCP_RUN membuat pending
2026-12-18T02:15:00.671Z POST /reject aksi=mcp:tidak-ada:x hasil=ok status=200
2026-12-18T02:15:00.680Z POST /reject aksi=tulis_klip hasil=ok status=200
2026-12-18T02:15:00.684Z GET /history aksi=- hasil=ok status=200
PASS  pending kedaluwarsa dihapus dan tercatat
PASS  pending executing basi pulih setelah SW restart
2026-12-18T02:15:00.694Z POST /reject aksi=tulis_klip hasil=ok status=200
2026-12-18T02:15:00.698Z GET /history aksi=- hasil=ok status=200
PASS  dua REJECT_PENDING bersamaan hanya satu log
2026-12-18T02:15:00.706Z POST /reject aksi=tulis_file hasil=ok status=200
2026-12-18T02:15:00.710Z GET /history aksi=- hasil=ok status=200
PASS  EXECUTE bersamaan kedaluwarsa tidak menjalankan aksi
2026-12-18T02:15:00.717Z POST /reject aksi=tulis_klip hasil=ok status=200
2026-12-18T02:15:00.739Z GET /history aksi=- hasil=ok status=200
2026-12-18T02:15:00.848Z GET /history aksi=- hasil=ok status=200
PASS  GET_STATE/alarm paralel pada kedaluwarsa hanya satu log
PASS  CHECK_TAB menyuntik ulang content script yang hilang
PASS  mode akses tak dikenal ditolak
2026-12-18T02:15:01.028Z POST /execute aksi=tulis_file hasil=ok status=200
PASS  mode Setujui atas nama saya: aksi sedang jalan otomatis
PASS  mode Setujui atas nama saya: perintah risiko tinggi tetap minta izin
2026-12-18T02:15:01.037Z POST /reject aksi=jalankan_perintah hasil=ok status=200
2026-12-18T02:15:01.610Z POST /execute aksi=jalankan_perintah hasil=ok status=200
PASS  mode Akses penuh: perintah risiko tinggi jalan & hasil otomatis dikirim ke Gemini
PASS  hasil yang sudah terkirim tidak dapat dikirim dua kali
PASS  mode penuh tidak berlaku di tab lain
2026-12-18T02:15:01.617Z POST /reject aksi=lihat_folder hasil=ok status=200
PASS  mode penuh menolak aksi di luar protokol
2026-12-18T02:15:01.624Z POST /mcp/execute aksi=mcp:tidak-ada:x hasil=gagal status=400
PASS  mode Akses penuh: MCP langsung dieksekusi tanpa kartu izin
PASS  menutup tab mencabut akses penuh
2026-12-18T02:15:01.632Z POST /execute aksi=lihat_folder hasil=ok status=200
PASS  Jeda menghentikan sisa batch, pengiriman dan akses penuh

Hasil: 30 PASS, 0 FAIL
```

### Kotak chat di Chromium · 8 lulus

`node extension/test/adapter.browser.mjs`

```text
PASS  riwayat lama tidak dijalankan
PASS  hanya balasan terbaru diproses
PASS  tunggu Gemini dan tombol siap, kirim tepat sekali, isi utuh
PASS  salinan aksi dari pesan hasil tidak memicu loop
PASS  draf pengguna tetap utuh
PASS  hasil tidak masuk ke percakapan lain
PASS  Jeda saat menunggu tombol menghentikan pengiriman
PASS  pindah chat saat menunggu membatalkan pengiriman
```

### Ekstensi MV3 di Chromium · 3 lulus

`node extension/test/extension.browser.mjs`

```text
2026-12-18T02:16:33.711Z GET /status aksi=- hasil=ok status=200
2026-12-18T02:16:33.717Z GET /mcp/servers aksi=- hasil=ok status=200
2026-12-18T02:16:33.749Z GET /history aksi=- hasil=ok status=200
PASS  ekstensi MV3 aktif, mode penuh dipilih melalui panel
2026-12-18T02:16:36.269Z POST /execute aksi=jalankan_perintah hasil=ok status=200
PASS  balasan tiruan -> ekstensi -> bridge -> PowerShell -> satu pesan hasil
2026-12-18T02:16:36.832Z GET /history aksi=- hasil=ok status=200
PASS  tombol Jeda mencabut mode penuh, panel tanpa pengecualian JS
```
