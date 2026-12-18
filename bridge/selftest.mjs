// Tes otomatis offline untuk bridge. Jalankan: node bridge\selftest.mjs
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIR, getToken } from './state.mjs';
import { buildStartProcessCommand } from './actions.mjs';
import { createBridgeServer } from './server.mjs';

let pass = 0;
let fail = 0;
const check = (nama, benar, detail = '') => {
  if (benar) { pass++; console.log(`PASS  ${nama}${detail ? ` — ${detail}` : ''}`); }
  else { fail++; console.log(`FAIL  ${nama}${detail ? ` — ${detail}` : ''}`); }
};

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
  check('/status ok', status.status === 200 && status.json?.versi === '0.4.0' && status.json?.port === port,
    `status=${status.status}`);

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
} finally {
  await bridge.close();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
}

console.log(`\nHasil: ${pass} PASS, ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
