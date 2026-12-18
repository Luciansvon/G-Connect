import fs from 'node:fs';

let s = fs.readFileSync('preview/panel-preview.html', 'utf8');
s = s.replace('<title>Gconnect — panel</title>', '<title>Gconnect — panel (dijeda)</title>');
s = s.replace('<div class="pill"><span class="dot"></span>terhubung</div>', '<div class="pill warn"><span class="dot"></span>dijeda</div>');
s = s.replace('<button class="small ghost" type="button">Jeda</button>', '<button class="small ghost" type="button">Lanjutkan</button>');
s = s.replace(
  /<!-- ===== kartu izin: batch 2 aksi ===== -->[\s\S]*?<!-- ===== galat ===== -->/,
  `<!-- ===== banner jeda ===== -->
  <div class="banner" role="status">
    <span><b>Gconnect dijeda</b>Permintaan Gemini diabaikan sampai kamu lanjutkan.</span>
    <button class="small" type="button">Lanjutkan</button>
  </div>

  <!-- ===== galat ===== -->`
);
s = s.replace(/<!-- ===== hasil ===== -->[\s\S]*?<!-- ===== izin awet ===== -->/, '<!-- ===== izin awet ===== -->');
fs.writeFileSync('preview/panel-paused.html', s);
console.log('ok', s.length);
