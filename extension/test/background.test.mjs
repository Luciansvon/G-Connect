// Smoke test logika service worker dengan chrome tiruan + bridge sungguhan.
// Jalankan: node extension/test/background.test.mjs
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBridgeServer } from '../../bridge/server.mjs';
import { getToken } from '../../bridge/state.mjs';

const store = {};
const session = {};
const onTabRemoved = [];
await import('../content/protocol.js');
globalThis.importScripts = () => {};
const listeners = { message: [], alarm: [], notif: [] };
const alarms = {};
const notifications = [];

globalThis.chrome = {
  storage: {
    session: {
      async get(defaults) { return { ...defaults, ...session }; },
      async set(next) { Object.assign(session, next); },
    },
    local: {
      async get(defaults) {
        return { ...defaults, ...structuredClone(store) };
      },
      async set(obj) {
        Object.assign(store, structuredClone(obj));
      },
    },
  },
  runtime: {
    sendMessage: async () => {},
    getURL: (p) => `chrome-extension://uji/${p}`,
    onMessage: { addListener: (fn) => listeners.message.push(fn) },
    onStartup: { addListener: () => {} },
  },
  tabs: {
    sendMessage: async (tabId, msg) => {
      globalThis.__sent = [...(globalThis.__sent || []), { tabId, msg }];
      return { ok: true };
    },
    query: async () => [{ id: 1, active: true }],
    onRemoved: { addListener: fn => onTabRemoved.push(fn) },
    create: async () => ({}),
  },
  alarms: {
    create: (name, info) => { alarms[name] = info; },
    clear: async (name) => { delete alarms[name]; },
    onAlarm: { addListener: (fn) => listeners.alarm.push(fn) },
  },
  notifications: {
    create: async (id, opts) => { notifications.push({ id, opts }); },
    clear: async () => {},
    onClicked: { addListener: (fn) => listeners.notif.push(fn) },
  },
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
};

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gconnect-bg-'));
const bridge = await createBridgeServer();
const port = await bridge.listen(0);
const token = await getToken();
store.token = token;
store.port = port;

await import('../background.js');

const send = (msg, tabId = 1) =>
  new Promise((resolve) => {
    let done = false;
    const respond = (v) => { if (!done) { done = true; resolve(v); } };
    const handler = listeners.message[listeners.message.length - 1];
    const fromTab = msg.type === 'ACTIONS_DETECTED';
    const sender = fromTab ? { tab: { id: tabId }, frameId: 0, url: 'https://gemini.google.com/app/uji' } : {};
    handler(fromTab ? { chat: '/app/uji', ...msg } : msg, sender, respond);
  });

let pass = 0;
let fail = 0;
const check = (nama, benar, detail = '') => {
  if (benar) { pass++; console.log(`PASS  ${nama}`); }
  else { fail++; console.log(`FAIL  ${nama}${detail ? ` — ${detail}` : ''}`); }
};

const action = (aksi, data, hash) => ({
  aksi,
  label: aksi,
  risiko: aksi === 'jalankan_perintah' ? 'tinggi' : 'rendah',
  ringkasan: 'uji',
  data,
  hash,
});

try {
  // 1. aksi berisiko -> menunggu, alarm + notifikasi dibuat
  const r1 = await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_file', { lokasi: path.join(tmp, 'x.txt'), isi: 'x' }, 'h1')] });
  let st = await send({ type: 'GET_STATE' });
  check('aksi non-eligible menunggu izin', r1.waiting === true && st.pending?.state === 'pending' && alarms['gconnect-expiry'] && notifications.length === 1);

  // 2. hash sama -> duplicate
  const dup = await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_file', { lokasi: path.join(tmp, 'x.txt'), isi: 'x' }, 'h1')] });
  check('hash sama dibuang sebagai duplicate', dup.duplicate === true);

  // 3. batch: eksekusi ganda dicegah; eksekusi berurutan; berhenti di gagal pertama
  const exec = await Promise.all([send({ type: 'EXECUTE_PENDING' }), send({ type: 'EXECUTE_PENDING' })]);
  const oneOk = exec.filter((r) => r.ok).length;
  st = await send({ type: 'GET_STATE' });
  check('dua EXECUTE_PENDING bersamaan hanya satu yang jalan', oneOk === 1, JSON.stringify(exec.map((r) => r.ok)));
  check('tulis_file selesai dan terkirim', st.pending?.state === 'done' && st.pending?.result?.ok === true && st.pending.sent.ok, JSON.stringify(st.pending?.result));

  const rej = await send({ type: 'REJECT_PENDING' });
  check('tolak setelah selesai ditolak', rej.ok === false);

  // 4. reject saat executing ditolak
  await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_file', { lokasi: path.join(tmp, 'y.txt'), isi: 'y' }, 'h2')] });
  const execP = send({ type: 'EXECUTE_PENDING' });
  const rejDuring = await send({ type: 'REJECT_PENDING' });
  await execP;
  const rejAfter = await send({ type: 'REJECT_PENDING' });
  check('REJECT_PENDING setelah executing juga ditolak', rejAfter.ok === false);
  check('REJECT_PENDING saat executing ditolak', rejDuring.ok === false, JSON.stringify(rejDuring));

  // 5. batch berhenti di kegagalan pertama
  await send({ type: 'ACTIONS_DETECTED', actions: [
    action('baca_file', { lokasi: path.join(tmp, 'tidak-ada.txt') }, 'h3'),
    action('baca_file', { lokasi: path.join(tmp, 'apa-saja.txt') }, 'h4'),
  ] });
  await send({ type: 'EXECUTE_PENDING' });
  st = await send({ type: 'GET_STATE' });
  check('batch berhenti di kegagalan pertama',
    st.pending?.result?.ok === false && /DIBATALKAN/.test(st.pending?.result?.ringkasanHasil || ''),
    st.pending?.result?.ringkasanHasil);

  // 6. izin awet: hanya aksi baca; auto-approve tanpa kartu
  const aw = await send({ type: 'SET_ALLOWLIST', allowlist: { lihat_folder: true, jalankan_perintah: true } });
  check('allowlist menolak aksi non-eligible', aw.allowlist.lihat_folder === true && aw.allowlist.jalankan_perintah === undefined);
  const auto = await send({ type: 'ACTIONS_DETECTED', actions: [action('lihat_folder', { lokasi: tmp }, 'h5')] });
  st = await send({ type: 'GET_STATE' });
  check('lihat_folder ter-awetkan langsung jalan', auto.auto === true && st.pending?.state === 'done' && st.pending?.result?.ok === true, JSON.stringify(auto).slice(0, 200));

  // 7. batch campuran tidak auto-approve
  await send({ type: 'ACTIONS_DETECTED', actions: [
    action('lihat_folder', { lokasi: tmp }, 'h6'),
    action('tulis_klip', { isi: 'z' }, 'h7'),
  ] });
  st = await send({ type: 'GET_STATE' });
  check('batch campuran tetap minta izin', st.pending?.state === 'pending');
  await send({ type: 'REJECT_PENDING' });

  // 8. jeda darurat menolak pending dan mengabaikan aksi
  await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_klip', { isi: 'q' }, 'h8')] });
  const pause = await send({ type: 'SET_PAUSED', paused: true });
  const during = await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_klip', { isi: 'r' }, 'h9')] });
  st = await send({ type: 'GET_STATE' });
  check('jeda menolak pending dan mengabaikan aksi baru', pause.ok && during.paused === true && st.paused === true && st.pending === null);
  await send({ type: 'SET_PAUSED', paused: false });

  // 9. retry saat pending aktif -> hash tidak dibuang
  await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_klip', { isi: 's' }, 'h10')] });
  const retry = await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_klip', { isi: 't' }, 'h11')] });
  check('aksi baru saat pending -> retry', retry.retry === true);
  await send({ type: 'REJECT_PENDING' });

  // 10. MCP_RUN membuat pending dan tercatat
  const mcp = await send({ type: 'MCP_RUN', server: 'tidak-ada', tool: 'x', arguments: '{}' });
  st = await send({ type: 'GET_STATE' });
  check('MCP_RUN membuat pending', mcp.waiting === true && st.pending?.mcp?.server === 'tidak-ada');
  await send({ type: 'REJECT_PENDING' });

  // 11. riwayat mencatat kedaluwarsa
  await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_klip', { isi: 'u' }, 'h12')] });
  store.pending.expiresAt = Date.now() - 1000;
  st = await send({ type: 'GET_STATE' });
  const hist = await fetch(`http://127.0.0.1:${port}/history`, { headers: { 'x-bridge-token': token } }).then((r) => r.json());
  check('pending kedaluwarsa dihapus dan tercatat', st.pending === null && hist.items.some((i) => i.hasil === 'kedaluwarsa'));

  // 12. sisa 'executing' setelah service worker restart tidak mengunci selamanya
  store.pending = {
    batch: [action('tulis_klip', { isi: 'stale' }, 'h-stale')],
    tabId: 1,
    at: Date.now() - 1000,
    expiresAt: Date.now() + 60000,
    state: 'executing',
    startedAt: Date.now() - 1000,
  };
  st = await send({ type: 'GET_STATE' });
  const freshAfterStale = await send({ type: 'ACTIONS_DETECTED', actions: [action('tulis_klip', { isi: 'baru' }, 'h-baru')] });
  const cleared = await send({ type: 'CLEAR_PENDING' });
  check('pending executing basi pulih setelah SW restart',
    st.pending?.state === 'done' && st.pending?.result?.ok === false && freshAfterStale.waiting === true && cleared.ok === true,
    JSON.stringify({ state: st.pending?.state, freshAfterStale, cleared }));

  // 13. dua REJECT_PENDING bersamaan hanya menghasilkan satu log ditolak
  const markerReject = `b4-${Date.now()}`;
  await send({ type: 'ACTIONS_DETECTED', actions: [{ ...action('tulis_klip', { isi: 'r' }, 'h-rej-race'), ringkasan: markerReject }] });
  const rejRace = await Promise.all([send({ type: 'REJECT_PENDING' }), send({ type: 'REJECT_PENDING' })]);
  const histRej = await fetch(`http://127.0.0.1:${port}/history`, { headers: { 'x-bridge-token': token } }).then((r) => r.json());
  const rejLogs = histRej.items.filter((i) => i.ringkasan === markerReject && i.hasil === 'ditolak').length;
  check('dua REJECT_PENDING bersamaan hanya satu log',
    rejRace.filter((r) => r.ok).length === 1 && rejLogs === 1,
    JSON.stringify({ replies: rejRace.map((r) => r.ok), rejLogs }));

  // 14. EXECUTE_PENDING bersamaan kedaluwarsa tidak boleh menjalankan aksi
  const markerExp = `b3-${Date.now()}`;
  const expTarget = path.join(tmp, 'expired.txt');
  await send({ type: 'ACTIONS_DETECTED', actions: [{ ...action('tulis_file', { lokasi: expTarget, isi: 'no' }, 'h-exp-race'), ringkasan: markerExp }] });
  store.pending.expiresAt = Date.now() - 1000;
  const [execRes] = await Promise.all([send({ type: 'EXECUTE_PENDING' }), send({ type: 'GET_STATE' })]);
  st = await send({ type: 'GET_STATE' });
  const fileWritten = await fs.stat(expTarget).then(() => true).catch(() => false);
  const histExp = await fetch(`http://127.0.0.1:${port}/history`, { headers: { 'x-bridge-token': token } }).then((r) => r.json());
  const expLogs = histExp.items.filter((i) => i.ringkasan === markerExp && i.hasil === 'kedaluwarsa').length;
  check('EXECUTE bersamaan kedaluwarsa tidak menjalankan aksi',
    execRes.ok === false && !fileWritten && expLogs === 1 && st.pending === null,
    JSON.stringify({ execOk: execRes.ok, fileWritten, expLogs, pending: st.pending?.state }));

  // 15. GET_STATE dan alarm paralel pada pending kedaluwarsa hanya satu log
  const markerExp2 = `b2-${Date.now()}`;
  await send({ type: 'ACTIONS_DETECTED', actions: [{ ...action('tulis_klip', { isi: 'e' }, 'h-exp2'), ringkasan: markerExp2 }] });
  store.pending.expiresAt = Date.now() - 1000;
  await Promise.all([
    send({ type: 'GET_STATE' }),
    send({ type: 'GET_STATE' }),
    listeners.alarm[0] ? listeners.alarm[0]({ name: 'gconnect-expiry' }) : null,
  ]);
  const countExp2 = async () => {
    const h = await fetch(`http://127.0.0.1:${port}/history`, { headers: { 'x-bridge-token': token } }).then((r) => r.json());
    return h.items.filter((i) => i.ringkasan === markerExp2 && i.hasil === 'kedaluwarsa').length;
  };
  let exp2Logs = 0;
  for (let i = 0; i < 40 && exp2Logs === 0; i++) {
    await new Promise((r) => setTimeout(r, 25));
    exp2Logs = await countExp2();
  }
  await new Promise((r) => setTimeout(r, 100));
  exp2Logs = await countExp2();
  check('GET_STATE/alarm paralel pada kedaluwarsa hanya satu log', exp2Logs === 1, `logs=${exp2Logs}`);

  // 16. CHECK_TAB menyuntik ulang content script yang hilang setelah ekstensi di-reload
  const queryAsli = chrome.tabs.query;
  const sendAsli = chrome.tabs.sendMessage;
  let injected = false;
  chrome.tabs.query = async () => [{ id: 9, active: true }];
  chrome.tabs.sendMessage = async (tabId, msg) => {
    if (msg.type === 'PING_ADAPTER') {
      if (!injected) throw new Error('Could not establish connection.');
      return { ok: true, composer: true, container: 'model-response', sendButton: true };
    }
    return sendAsli(tabId, msg);
  };
  chrome.scripting = {
    executeScript: async ({ target, files }) => {
      injected = target.tabId === 9 && files.includes('content/adapter.js');
    },
  };
  const cek = await send({ type: 'CHECK_TAB' });
  check('CHECK_TAB menyuntik ulang content script yang hilang',
    cek.ok === true && injected === true && cek.status?.composer === true, JSON.stringify(cek));
  chrome.tabs.query = queryAsli;
  chrome.tabs.sendMessage = sendAsli;

  // 17. mode akses: auto & penuh, hasil tetap otomatis dikirim ke Gemini
  const modeBad = await send({ type: 'SET_ACCESS_MODE', mode: 'bebas' });
  check('mode akses tak dikenal ditolak', modeBad.ok === false, JSON.stringify(modeBad));
  await send({ type: 'SET_ACCESS_MODE', mode: 'auto' });
  const autoMid = await send({ type: 'ACTIONS_DETECTED', actions: [{ ...action('tulis_file', { lokasi: path.join(tmp, 'mode.txt'), isi: 'mode-auto' }, 'h-mode-auto'), risiko: 'sedang' }] });
  st = await send({ type: 'GET_STATE' });
  check('mode Setujui atas nama saya: aksi sedang jalan otomatis',
    autoMid.auto === true && st.pending?.state === 'done' && st.accessMode === 'auto' && await fs.readFile(path.join(tmp, 'mode.txt'), 'utf8') === 'mode-auto', JSON.stringify(autoMid).slice(0, 200));

  const autoHigh = await send({ type: 'ACTIONS_DETECTED', actions: [{ ...action('jalankan_perintah', { perintah: 'Write-Output aman' }, 'h-mode-auto-high'), risiko: 'rendah' }] });
  st = await send({ type: 'GET_STATE' });
  check('mode Setujui atas nama saya: perintah risiko tinggi tetap minta izin',
    autoHigh.waiting === true && st.pending?.state === 'pending' && st.pending.batch[0].risiko === 'tinggi');
  await send({ type: 'REJECT_PENDING' });

  await send({ type: 'SET_ACCESS_MODE', mode: 'full' });
  const beforeSent = (globalThis.__sent || []).length;
  const fullHigh = await send({ type: 'ACTIONS_DETECTED', actions: [{ ...action('jalankan_perintah', { perintah: 'Write-Output aman' }, 'h-mode-full-high'), risiko: 'tinggi' }] });
  st = await send({ type: 'GET_STATE' });
  const newSent = (globalThis.__sent || []).slice(beforeSent);
  const sentChat = newSent.filter(x => x.msg.type === 'SEND_TO_GEMINI').length === 1 &&
    newSent.some(x => x.tabId === 1 && x.msg.chat === '/app/uji' && /HASIL jalankan_perintah:[\s\S]*aman/.test(x.msg.text));
  check('mode Akses penuh: perintah risiko tinggi jalan & hasil otomatis dikirim ke Gemini',
    fullHigh.auto === true && st.pending?.state === 'done' && st.pending?.result?.ok === true && sentChat,
    JSON.stringify({ auto: fullHigh.auto, state: st.pending?.state, sentChat }).slice(0, 300));

  check('hasil yang sudah terkirim tidak dapat dikirim dua kali', !(await send({type:'SEND_AGAIN'})).ok);
  const otherTab = await send({type:'ACTIONS_DETECTED', actions:[action('lihat_folder', {lokasi:tmp}, 'other')]}, 2);
  check('mode penuh tidak berlaku di tab lain', otherTab.waiting === true);
  await send({ type:'REJECT_PENDING' });
  const unknown = await send({type:'ACTIONS_DETECTED', actions:[action('constructor', {}, 'unknown')]});
  check('mode penuh menolak aksi di luar protokol', unknown.ok === false);
  const mcpFull = await send({ type: 'MCP_RUN', server: 'tidak-ada', tool: 'x', arguments: '{}' });
  st = await send({ type: 'GET_STATE' });
  check('mode Akses penuh: MCP langsung dieksekusi tanpa kartu izin',
    mcpFull.auto === true && st.pending?.state === 'done', JSON.stringify(mcpFull).slice(0, 200));
  await onTabRemoved[0](1);
  check('menutup tab mencabut akses penuh', (await send({type:'GET_STATE'})).accessMode === 'ask');
  await send({type:'SET_ACCESS_MODE', mode:'full'});
  const originalFetch = globalThis.fetch;
  let runs = 0;
  globalThis.fetch = async (url, options) => {
    const res = await originalFetch(url, options);
    if (url.endsWith('/execute') && ++runs === 1) await send({type:'SET_PAUSED', paused:true});
    return res;
  };
  const pausedBatch = await send({type:'ACTIONS_DETECTED', actions:[
    action('lihat_folder', {lokasi:tmp}, 'pause1'), action('lihat_folder', {lokasi:tmp}, 'pause2'),
  ]});
  globalThis.fetch = originalFetch;
  st = await send({type:'GET_STATE'});
  check('Jeda menghentikan sisa batch, pengiriman dan akses penuh', runs === 1 &&
    st.paused && st.accessMode === 'ask' && !pausedBatch.sent.ok && st.pending.results[1].dibatalkan);
} finally {
  await bridge.close();
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
}

console.log(`\nHasil: ${pass} PASS, ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
