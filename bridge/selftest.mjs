// Tes otomatis offline untuk bridge. Jalankan: node bridge\selftest.mjs
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIR, getToken } from './state.mjs';
import { buildStartProcessCommand } from './actions.mjs';
import { buildWindowsSpawnLine } from './mcp.mjs';
import { createBridgeServer } from './server.mjs';

let pass = 0;
let fail = 0;
const check = (nama, benar, detail = '') => {
  if (benar) { pass++; console.log(`PASS  ${nama}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`FAIL  ${nama}${detail ? ` — ${detail}` : ''}`); }
};

// PowerShell 5.1 membaca file tanpa BOM sebagai ANSI; non-ASCII di skrip atau
// blok kode panduan bisa memutus string. Semua skrip Windows & contoh di panduan wajib ASCII.
const ROOT = path.resolve(DIR, '..');
async function findFiles(dir, re) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await findFiles(full, re)));
    else if (re.test(entry.name)) out.push(full);
  }
  return out;
}
const hasNonAscii = (text) => [...text].some((ch) => ch.codePointAt(0) > 127);
const scriptFiles = await findFiles(ROOT, /\.(ps1|cmd|bat)$/i);
const badScripts = [];
for (const file of scriptFiles) {
  if (hasNonAscii((await fs.readFile(file, 'utf8')))) badScripts.push(path.relative(ROOT, file));
}
check('skrip Windows (.ps1/.cmd/.bat) ASCII-only untuk PowerShell 5.1',
  badScripts.length === 0, badScripts.join(', ') || `${scriptFiles.length} file`);

const mdFiles = await findFiles(ROOT, /\.md$/i);
const badFences = [];
for (const file of mdFiles) {
  const lines = (await fs.readFile(file, 'utf8')).split(/\r?\n/);
  let lang = null;
  let startLine = 0;
  let buf = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*```(\S*)/);
    if (m) {
      if (lang === null) { lang = m[1] || ''; startLine = i + 1; buf = []; }
      else {
        if (/^(powershell|pwsh|ps1|cmd|bat)$/i.test(lang) && hasNonAscii(buf.join('\n'))) {
          badFences.push(`${path.relative(ROOT, file)}:${startLine}`);
        }
        lang = null;
      }
    } else if (lang !== null) {
      buf.push(lines[i]);
    }
  }
}
check('blok kode PowerShell/CMD di panduan ASCII-only',
  badFences.length === 0, badFences.join(', ') || `${mdFiles.length} file`);

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-selftest-'));
const token = await getToken();
const bridge = await createBridgeServer();
const port = await bridge.listen(0);
const base = `http://127.0.0.1:${port}`;

async function req(route, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.token !== false) headers['x-bridge-token'] = typeof opts.token === 'string' ? opts.token : token;
  const init = { method: opts.method || 'GET', headers };
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = opts.body;
  }
  const res = await fetch(base + route, init);
  let json = null;
  try { json = await res.json(); } catch { /* respons bukan JSON */ }
  return { status: res.status, json };
}

const post = (route, payload, opts = {}) =>
  req(route, { ...opts, method: 'POST', body: typeof payload === 'string' ? payload : JSON.stringify(payload) });
const exec = (payload, opts = {}) => post('/execute', payload, opts);

try {
  const status = await req('/status');
  check('/status ok', status.status === 200 && status.json?.versi === '0.5.0' && status.json?.nama === 'Gconnect' && status.json?.port === port,
    `status=${status.status} versi=${status.json?.versi}`);

  const badToken = await req('/status', { token: 'token-salah' });
  check('token salah -> 401', badToken.status === 401 && badToken.json?.ok === false, `status=${badToken.status}`);

  const badOrigin = await req('/status', { headers: { origin: 'https://evil.com' } });
  check('origin https://evil.com -> 403', badOrigin.status === 403 && badOrigin.json?.ok === false,
    `status=${badOrigin.status}`);

  const noApproval = await exec({ aksi: 'lihat_folder', data: { lokasi: tmp } });
  check('/execute tanpa disetujui:true -> 403', noApproval.status === 403 && noApproval.json?.ok === false,
    `status=${noApproval.status}`);

  const contoh = path.join(tmp, 'contoh.txt');
  await fs.writeFile(contoh, 'isi contoh', 'utf8');
  const list = await exec({ aksi: 'lihat_folder', data: { lokasi: tmp }, disetujui: true });
  check('lihat_folder pada os.tmpdir()',
    list.status === 200 && list.json?.ok === true && list.json.ringkasanHasil.includes('[File] contoh.txt'),
    `status=${list.status}`);

  const target = path.join(tmp, 'sub', 'tulis.txt');
  const tulis = await exec({ aksi: 'tulis_file', data: { lokasi: target, isi: 'isi dari selftest' }, disetujui: true });
  check('tulis_file pada os.tmpdir()', tulis.status === 200 && tulis.json?.ok === true, `status=${tulis.status}`);

  const baca = await exec({ aksi: 'baca_file', data: { lokasi: target }, disetujui: true });
  check('baca_file hasil tulisan', baca.status === 200 && baca.json?.isi === 'isi dari selftest', `status=${baca.status}`);

  const bacaToken = await exec({ aksi: 'baca_file', data: { lokasi: path.join(DIR, 'state.json') }, disetujui: true });
  check('baca_file bridge\\state.json DITOLAK', bacaToken.json?.ok === false, `error=${bacaToken.json?.error}`);

  const tulisWindows = await exec({ aksi: 'tulis_file', data: { lokasi: 'C:\\Windows\\selftest-tulis.txt', isi: 'x' }, disetujui: true });
  check('tulis_file ke C:\\Windows DITOLAK', tulisWindows.json?.ok === false, `error=${tulisWindows.json?.error}`);

  const quoted = buildStartProcessCommand('C:\\Program Files\\SomeApp\\app.exe');
  const tersembunyi = buildStartProcessCommand("C:\\Program Files\\O'Brien\\app.exe");
  let berbahaya = false;
  try { buildStartProcessCommand('notepad.exe; calc.exe'); } catch { berbahaya = true; }
  check('buka_aplikasi quoting path berspasi',
    quoted === "Start-Process -FilePath 'C:\\Program Files\\SomeApp\\app.exe'"
      && tersembunyi.includes("O''Brien") && berbahaya,
    quoted);

  const rusak = await post('/execute', '{ini-json-rusak');
  check('body JSON rusak -> 400', rusak.status === 400 && rusak.json?.ok === false, `status=${rusak.status}`);

  const sesudah = await req('/status');
  check('server tetap hidup setelah JSON rusak', sesudah.status === 200 && sesudah.json?.ok === true,
    `status=${sesudah.status}`);

  const history = await req('/history');
  check('/history mencatat aksi', history.status === 200 && Array.isArray(history.json?.items) && history.json.items.length > 0,
    `item=${history.json?.items?.length}`);

  const servers = await req('/mcp/servers');
  check('/mcp/servers tanpa config -> []', servers.status === 200 && Array.isArray(servers.json?.servers),
    `server=${servers.json?.servers?.length}`);

  const reload = await req('/mcp/reload', { method: 'POST', body: '{}' });
  check('/mcp/reload tanpa config -> []', reload.status === 200 && Array.isArray(reload.json?.servers),
    `status=${reload.status}`);

  const reject = await post('/reject', { aksi: 'lihat_folder', ringkasan: 'batal', risiko: 'rendah' });
  check('/reject ok', reject.status === 200 && reject.json?.ok === true, `status=${reject.status}`);

  const options = await req('/execute', { method: 'OPTIONS' });
  check('OPTIONS -> 204', options.status === 204, `status=${options.status}`);

  const huge = await fetch(base + '/execute', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-token': token },
    body: '{"data":"' + 'x'.repeat(2 * 1024 * 1024) + '"}',
  });
  check('body > 2 MB -> 413', huge.status === 413, `status=${huge.status}`);

  const blocked = await exec({ aksi: 'jalankan_perintah', data: { perintah: 'format C:' }, disetujui: true });
  check('blocklist format C: DITOLAK', blocked.json?.ok === false, `error=${blocked.json?.error}`);

  const missing = await req('/tidak-ada');
  check('route unknown -> 404', missing.status === 404 && missing.json?.ok === false, `status=${missing.status}`);

  // --- v0.5.0 ---
  const statePath = path.join(DIR, 'state.json');
  const prefix1 = await exec({ aksi: 'baca_file', data: { lokasi: `\\\\?\\${statePath}` }, disetujui: true });
  check('baca_file \\\\?\\ state.json DITOLAK', prefix1.json?.ok === false, `error=${prefix1.json?.error}`);
  const prefix2 = await exec({ aksi: 'baca_file', data: { lokasi: `\\\\.\\${statePath}` }, disetujui: true });
  check('baca_file \\\\.\\ state.json DITOLAK', prefix2.json?.ok === false, `error=${prefix2.json?.error}`);

  const junc = path.join(tmp, 'junc-bridge');
  try {
    await fs.symlink(DIR, junc, 'junction');
    const lewatJunc = await exec({ aksi: 'baca_file', data: { lokasi: path.join(junc, 'state.json') }, disetujui: true });
    check('baca_file state.json lewat junction DITOLAK', lewatJunc.json?.ok === false, `error=${lewatJunc.json?.error}`);
    const tulisJunc = await exec({ aksi: 'tulis_file', data: { lokasi: path.join(junc, 'jahat.txt'), isi: 'x' }, disetujui: true });
    check('tulis_file ke folder bridge lewat junction DITOLAK', tulisJunc.json?.ok === false, `error=${tulisJunc.json?.error}`);
  } catch (e) {
    check('junction test bisa dibuat', false, e.message);
  }

  const lihatBridge = await exec({ aksi: 'lihat_folder', data: { lokasi: DIR }, disetujui: true });
  check('lihat_folder folder bridge DITOLAK', lihatBridge.json?.ok === false, `error=${lihatBridge.json?.error}`);

  const layarBridge = await exec({ aksi: 'ambil_layar', data: { folder: DIR }, disetujui: true });
  check('ambil_layar folder bridge DITOLAK', layarBridge.json?.ok === false, `error=${layarBridge.json?.error}`);

  const idemFile = path.join(tmp, 'idem.txt');
  await fs.writeFile(idemFile, 'x', 'utf8');
  const first = await exec({ aksi: 'lihat_folder', data: { lokasi: tmp }, disetujui: true, requestId: 'uji-idem-1' });
  await fs.rm(idemFile);
  const replay = await exec({ aksi: 'lihat_folder', data: { lokasi: tmp }, disetujui: true, requestId: 'uji-idem-1' });
  check('requestId sama memutar ulang hasil tanpa eksekusi ulang',
    first.json?.ok === true && replay.json?.ok === true
      && first.json.ringkasanHasil.includes('idem.txt') && replay.json.ringkasanHasil === first.json.ringkasanHasil,
    `replay=${replay.status}`);

  const raceFile = path.join(tmp, 'race-append.txt');
  const racePayload = {
    aksi: 'jalankan_perintah',
    data: { perintah: `Add-Content -LiteralPath '${raceFile.replace(/'/g, "''")}' -Value 'x'` },
    ringkasan: 'race-idem',
    disetujui: true,
    requestId: 'uji-idem-paralel',
  };
  const raced = await Promise.all([exec(racePayload), exec(racePayload)]);
  const raceLines = (await fs.readFile(raceFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length;
  check('requestId paralel hanya sekali berefek samping',
    raced.every((r) => r.status === 200 && r.json?.ok === true) && raceLines === 1,
    `lines=${raceLines}`);

  const markerReject = `reject-race-${Date.now()}`;
  const rejects = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    post('/reject', { aksi: 'uji_race', ringkasan: `${markerReject}-${i}`, risiko: 'rendah', hasil: 'ditolak' })));
  const histRace = await req('/history');
  const loggedRejects = histRace.json.items.filter((i) => String(i.ringkasan).startsWith(markerReject)).length;
  check('12 /reject paralel tercatat semua',
    rejects.every((r) => r.status === 200) && loggedRejects === 12,
    `status=${[...new Set(rejects.map((r) => r.status))]} logged=${loggedRejects}`);

  const spawnLine = buildWindowsSpawnLine('C:\\Program Files\\nodejs\\node.exe', ['C:\\tmp\\a b\\server.mjs', '--x=1']);
  check('spawn MCP Windows mengutip path berspasi',
    spawnLine === '"C:\\Program Files\\nodejs\\node.exe" "C:\\tmp\\a b\\server.mjs" "--x=1"',
    spawnLine);

  const klipBesar = 'a'.repeat(25000);
  const tulisBesar = await exec({ aksi: 'tulis_klip', data: { isi: klipBesar }, disetujui: true });
  check('tulis_klip 25.000 char berhasil',
    tulisBesar.json?.ok === true && tulisBesar.json?.panjang === 25000,
    `status=${tulisBesar.status} error=${tulisBesar.json?.error}`);

  const clipIsi = `Gconnect uji 'kutip' & <tag> "x" ${Date.now()}`;
  const tulisKlip = await exec({ aksi: 'tulis_klip', data: { isi: clipIsi }, disetujui: true });
  const bacaKlip = await exec({ aksi: 'baca_klip', data: {}, disetujui: true });
  check('tulis_klip lalu baca_klip round-trip',
    tulisKlip.json?.ok === true && bacaKlip.json?.ok === true && bacaKlip.json.isi === clipIsi,
    `tulis=${tulisKlip.json?.ok} baca=${JSON.stringify(bacaKlip.json?.isi ?? bacaKlip.json?.error)}`);

  const shot = await exec({ aksi: 'ambil_layar', data: { folder: tmp }, disetujui: true });
  let pngOk = false;
  if (shot.json?.ok && shot.json.path) {
    const head = (await fs.readFile(shot.json.path)).subarray(0, 4);
    pngOk = head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }
  check('ambil_layar menghasilkan file PNG', shot.json?.ok === true && pngOk && shot.json?.ukuran > 0,
    `ok=${shot.json?.ok} path=${shot.json?.path || shot.json?.error}`);

  const mcpNoApproval = await post('/mcp/execute', { server: 'x', tool: 'y' });
  check('/mcp/execute tanpa disetujui:true -> 403', mcpNoApproval.status === 403, `status=${mcpNoApproval.status}`);
} finally {
  await bridge.close();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
}

console.log(`\nHasil: ${pass} PASS, ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
