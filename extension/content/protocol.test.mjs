// Self-check parser. Jalankan: node extension/content/protocol.test.mjs
await import('./protocol.js');
const P = globalThis.Gconnect;

let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      dapat ${JSON.stringify(actual)}`}`);
  ok ? pass++ : fail++;
}

check('global Gconnect ada', Boolean(P), true);
check('blok valid', P.parseBlock('{"aksi":"lihat_folder","data":{"lokasi":"desktop"}}')?.aksi, 'lihat_folder');
check('ringkasan diambil', P.parseBlock('{"aksi":"baca_file","ringkasan":"baca x","data":{}}')?.ringkasan, 'baca x');
check('risiko default dari aksi', P.parseBlock('{"aksi":"jalankan_perintah","data":{}}')?.risiko, 'tinggi');
check('risiko dari Gemini diabaikan (tinggi tetap tinggi)',
  P.parseBlock('{"aksi":"jalankan_perintah","risiko":"rendah","data":{}}')?.risiko, 'tinggi');
check('risiko dari Gemini diabaikan (baca_file tidak bisa jadi tinggi)',
  P.parseBlock('{"aksi":"baca_file","risiko":"tinggi","data":{}}')?.risiko, 'rendah');
check('label selalu dari tabel lokal',
  P.parseBlock('{"aksi":"tulis_file","label":"Aman","risiko":"rendah","data":{}}')?.label, 'Tulis file');
check('JSON belum lengkap ditolak', P.parseBlock('{"aksi":"lihat_folder","data":{"loka'), null);
check('aksi tak dikenal ditolak', P.parseBlock('{"aksi":"hapus_disk","data":{}}'), null);
check('nama properti bawaan ditolak', P.parseBlock('{"aksi":"constructor"}'), null);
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
check(
  'dua fence dalam satu teks terdeteksi',
  P.extractFromText('```gemini-pc\n{"aksi":"baca_klip","data":{}}\n```\n```gemini-pc\n{"aksi":"ambil_layar","data":{}}\n```')
    .map((a) => a.aksi),
  ['baca_klip', 'ambil_layar']
);
check('hash stabil', P.hash('{"a":1}') === P.hash('{"a":1}'), true);
check('hash beda untuk isi beda', P.hash('{"a":1}') !== P.hash('{"a":2}'), true);
check('aksi baru dikenal',
  ['baca_klip', 'tulis_klip', 'ambil_layar'].every((a) => Boolean(P.ACTIONS[a])), true);
check('izin awet hanya 4 aksi baca',
  P.PERMANENT_OK.slice().sort(), ['ambil_layar', 'baca_file', 'baca_klip', 'lihat_folder'].sort());
check('aksi tulis/eksekusi tidak eligible izin awet',
  ['tulis_file', 'tulis_klip', 'buka_aplikasi', 'jalankan_perintah'].some((a) => P.PERMANENT_OK.includes(a)), false);
check('aturan memuat bentuk blok', P.rules().includes('```gemini-pc'), true);
check('aturan menyebut batch', /1 sampai 3 blok/.test(P.rules()), true);
check('aturan memakai nama Gconnect', P.rules().includes('Gconnect') && !P.rules().includes('Gemini on Duty'), true);
check('normalizeText menyamakan baris baru rich editor',
  P.normalizeText('HASIL lihat_folder:\nC:\\Users\\shint').includes(P.normalizeText('HASIL lihat_folder:').slice(0, 18)), true);

const contohBaris = P.rules().split('\n').filter((l) => /-> \{/.test(l));
const contohValid = contohBaris.map((l) => {
  try { JSON.parse(l.slice(l.indexOf('{'))); return true; } catch { return false; }
});
check('semua contoh JSON di aturan valid', contohValid.every(Boolean), true);
const bacaBaris = contohBaris.find((l) => l.includes('baca_file')) || '';
let bacaLokasi = null;
try { bacaLokasi = JSON.parse(bacaBaris.slice(bacaBaris.indexOf('{'))).lokasi; } catch { /* invalid */ }
check('contoh baca_file memakai backslash benar', bacaLokasi, 'documents\\catatan.txt');

console.log(`\n${pass} lulus, ${fail} gagal`);
process.exit(fail ? 1 : 0);
