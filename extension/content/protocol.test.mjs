// Self-check parser. Jalankan: node extension/content/protocol.test.mjs
await import('./protocol.js');
const P = globalThis.GeminiDuty;

let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      dapat ${JSON.stringify(actual)}`}`);
  ok ? pass++ : fail++;
}

check('blok valid', P.parseBlock('{"aksi":"lihat_folder","data":{"lokasi":"desktop"}}')?.aksi, 'lihat_folder');
check('ringkasan diambil', P.parseBlock('{"aksi":"baca_file","ringkasan":"baca x","data":{}}')?.ringkasan, 'baca x');
check('risiko default dari aksi', P.parseBlock('{"aksi":"jalankan_perintah","data":{}}')?.risiko, 'tinggi');
check('risiko eksplisit menang', P.parseBlock('{"aksi":"baca_file","risiko":"rendah","data":{}}')?.risiko, 'rendah');
check('JSON belum lengkap ditolak', P.parseBlock('{"aksi":"lihat_folder","data":{"loka'), null);
check('aksi tak dikenal ditolak', P.parseBlock('{"aksi":"hapus_disk","data":{}}'), null);
check('teks biasa ditolak', P.parseBlock('Halo, apa kabar?'), null);

check(
  'kurung kurawal di dalam string aman',
  P.parseBlock('{"aksi":"tulis_file","data":{"isi":"a } b { c"}}')?.data.isi,
  'a } b { c'
);
check(
  'prosa sebelum JSON dilewati',
  P.parseBlock('Saya akan melihat folder.\n{"aksi":"lihat_folder","data":{"lokasi":"home"}}')?.data.lokasi,
  'home'
);
check(
  'fence dalam teks terdeteksi',
  P.extractFromText('cek\n```gemini-pc\n{"aksi":"lihat_folder","data":{"lokasi":"desktop"}}\n```').length,
  1
);
check(
  'fence tanpa label terdeteksi',
  P.extractFromText('```\n{"aksi":"baca_file","data":{"lokasi":"a.txt"}}\n```').length,
  1
);
check('hash stabil', P.hash('{"a":1}') === P.hash('{"a":1}'), true);
check('hash beda untuk isi beda', P.hash('{"a":1}') !== P.hash('{"a":2}'), true);
check('aturan memuat bentuk blok', P.rules().includes('```gemini-pc'), true);

console.log(`\n${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
