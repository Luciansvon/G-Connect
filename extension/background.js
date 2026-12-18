// Dispatcher tunggal. Semua state penting disimpan di chrome.storage.local
// supaya service worker yang mati tidak menghilangkan aksi yang menunggu.
const DEFAULTS = {
  token: '',
  port: 38471,
  pending: null,
  adapter: null,
  allowlist: {},
  paused: false,
  seenHashes: [],
};

const PERMANENT_OK = ['lihat_folder', 'baca_file', 'baca_klip', 'ambil_layar'];
const MAX_BATCH = 5;
const PENDING_TTL_MS = 5 * 60 * 1000;
const ALARM = 'gconnect-expiry';
const NOTIF_PENDING = 'gconnect-pending';
const NOTIF_EXPIRED = 'gconnect-expired';
const ICON = 'icons/128.png';

// busy = kunci atomik di memori sebelum await pertama; satu service worker = satu utas.
let busy = false;
// lock = transisi pending (tolak/kedaluwarsa/jeda/bersihkan) supaya tidak balapan.
let lock = false;

function normAllowlist(raw) {
  const out = {};
  for (const a of PERMANENT_OK) out[a] = Boolean(raw && raw[a]);
  return out;
}

async function state() {
  const s = await chrome.storage.local.get(DEFAULTS);
  const out = { ...DEFAULTS, ...s, allowlist: normAllowlist(s.allowlist) };
  // Setelah service worker restart, 'executing' tanpa busy berarti eksekusi terputus.
  // Jangan ulang otomatis (efek samping mungkin sudah terjadi); tandai selesai-gagal.
  if (!busy && out.pending?.state === 'executing') {
    out.pending = {
      ...out.pending,
      state: 'done',
      doneAt: Date.now(),
      sent: out.pending.sent || { ok: false, error: 'Aksi terputus sebelum selesai.' },
      result: { ok: false, error: 'Aksi terputus: service worker berhenti saat menjalankan aksi. Periksa hasilnya sebelum mengulang.' },
      text: out.pending.text || '',
    };
    await chrome.storage.local.set({ pending: out.pending });
    notify();
  }
  return out;
}

async function patch(obj) {
  await chrome.storage.local.set(obj);
  notify();
}

function notify() {
  chrome.runtime.sendMessage({ type: 'STATE_CHANGED' }).catch(() => {});
}

function notifyDesktop(id, title, message, requireInteraction = false) {
  try {
    const p = chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL(ICON),
      title,
      message,
      requireInteraction,
      priority: 2,
    });
    if (p?.catch) p.catch(() => {});
  } catch {
    /* notifikasi opsional; jangan gagalkan alur izin */
  }
}

function clearNotif(id) {
  try {
    const p = chrome.notifications.clear(id);
    if (p?.catch) p.catch(() => {});
  } catch {
    /* abaikan */
  }
}

function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

async function bridge(path, body) {
  const { token, port } = await state();
  if (!token) throw new Error('Kode pasangan belum diisi. Buka panel lalu isi token.');
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-bridge-token': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `Balasan bukan JSON (HTTP ${res.status}).` }));
  if (!res.ok && data.ok !== false) data.ok = false;
  return data;
}

function replyFor(action, data) {
  if (data.ok) return `HASIL ${action.aksi}:\n${data.ringkasanHasil || '(selesai tanpa keluaran)'}`;
  return `HASIL ${action.aksi}: GAGAL\n${data.error || 'Tidak ada keterangan.'}`;
}

function pendingText(p) {
  return p?.text || '';
}

async function findGeminiTab() {
  const active = await chrome.tabs.query({ url: 'https://gemini.google.com/*', active: true, currentWindow: true });
  if (active.length) return active[0];
  const all = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
  return all.find((t) => t.active) || all[0] || null;
}

async function ensureAdapter(tabId) {
  try {
    const status = await chrome.tabs.sendMessage(tabId, { type: 'PING_ADAPTER' });
    if (status) return status;
  } catch {
    /* content script hilang setelah ekstensi/tab di-reload; coba suntik ulang */
  }
  if (!chrome.scripting?.executeScript) throw new Error('Content script belum siap. Muat ulang tab Gemini.');
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/protocol.js', 'content/adapter.js'],
    });
    await new Promise((r) => setTimeout(r, 150));
    const status = await chrome.tabs.sendMessage(tabId, { type: 'PING_ADAPTER' });
    if (status) return status;
  } catch {
    /* halaman belum siap / dibatasi browser */
  }
  throw new Error('Content script belum siap. Muat ulang tab Gemini.');
}

async function sendToTab(tabId, text) {
  if (!tabId) return { ok: false, error: 'Tab Gemini tidak diketahui.' };
  try {
    await ensureAdapter(tabId);
    return await chrome.tabs.sendMessage(tabId, { type: 'SEND_TO_GEMINI', text });
  } catch (e) {
    return { ok: false, error: 'Tab Gemini tidak merespons: ' + e.message };
  }
}

function scheduleExpiry(expiresAt) {
  chrome.alarms.create(ALARM, { when: expiresAt });
}

async function rejectPending(s, hasil) {
  const p = s.pending;
  if (!p || p.state !== 'pending') return;
  for (const a of p.batch || []) {
    await bridge('/reject', { aksi: a.aksi, ringkasan: a.ringkasan || '', risiko: a.risiko || '', hasil }).catch(() => {});
  }
}

async function expirePending() {
  if (busy || lock) return;
  lock = true;
  try {
    const s = await state();
    const p = s.pending;
    if (!p || p.state !== 'pending') return;
    await rejectPending(s, 'kedaluwarsa');
    await patch({ pending: null });
    clearNotif(NOTIF_PENDING);
    notifyDesktop(NOTIF_EXPIRED, 'Gconnect — izin kedaluwarsa', 'Permintaan Gemini tidak dijawab dalam 5 menit.');
  } finally {
    lock = false;
  }
}

function allEligible(batch, allowlist) {
  return batch.length > 0 && batch.every((a) => PERMANENT_OK.includes(a.aksi) && allowlist[a.aksi] === true);
}

async function executePending() {
  if (busy) return { ok: false, error: 'Aksi lain sedang dijalankan.' };
  if (lock) return { ok: false, error: 'Aksi lain sedang diproses.' };
  busy = true;
  try {
    const s0 = await state();
    const p0 = s0.pending;
    if (!p0) return { ok: false, error: 'Tidak ada aksi yang menunggu.' };
    if (p0.state === 'executing') return { ok: false, error: 'Aksi sedang dijalankan.' };
    if (p0.state !== 'pending') return { ok: false, error: 'Aksi sudah selesai.' };
    if (p0.expiresAt && p0.expiresAt <= Date.now()) {
      await rejectPending(s0, 'kedaluwarsa');
      await patch({ pending: null });
      clearNotif(NOTIF_PENDING);
      notifyDesktop(NOTIF_EXPIRED, 'Gconnect — izin kedaluwarsa', 'Permintaan Gemini tidak dijawab dalam 5 menit.');
      return { ok: false, error: 'Permintaan izin sudah kedaluwarsa.' };
    }

    await patch({ pending: { ...p0, state: 'executing', startedAt: Date.now() } });
    chrome.alarms.clear(ALARM).catch(() => {});
    clearNotif(NOTIF_PENDING);

    const tabId = p0.tabId || null;
    const results = [];
    let text = '';
    let overallOk = true;
    let firstError = null;

    if (p0.mcp) {
      const m = p0.mcp;
      let data;
      try {
        data = await bridge('/mcp/execute', {
          server: m.server,
          tool: m.tool,
          arguments: m.arguments || {},
          ringkasan: `MCP ${m.server}/${m.tool}`,
          risiko: 'sedang',
          disetujui: true,
        });
      } catch (e) {
        data = { ok: false, error: e.message };
      }
      results.push({ aksi: `mcp:${m.server}:${m.tool}`, data });
      text = replyFor({ aksi: `mcp:${m.server}:${m.tool}` }, data);
      overallOk = Boolean(data.ok);
      if (!data.ok) firstError = data.error || 'gagal';
    } else {
      const batch = p0.batch || [];
      for (let i = 0; i < batch.length; i++) {
        const a = batch[i];
        if (!overallOk) {
          results.push({ aksi: a.aksi, dibatalkan: true });
          text += `\n\nHASIL ${a.aksi}: DIBATALKAN (aksi sebelumnya gagal)`;
          continue;
        }
        let data;
        try {
          data = await bridge('/execute', {
            aksi: a.aksi,
            data: a.data,
            ringkasan: a.ringkasan || '',
            risiko: a.risiko,
            disetujui: true,
            requestId: fnv(`${p0.at}:${a.hash}:${i}`),
          });
        } catch (e) {
          data = { ok: false, error: e.message };
        }
        results.push({ aksi: a.aksi, data });
        text += (text ? '\n\n' : '') + replyFor(a, data);
        if (!data.ok) {
          overallOk = false;
          firstError = data.error || 'gagal';
        }
      }
    }

    const sent = tabId ? await sendToTab(tabId, text) : { ok: false, error: 'Hasil MCP hanya tampil di panel (tidak ada tab Gemini).' };
    const latest = await state();
    const cur = latest.pending || p0;
    await patch({
      pending: {
        ...cur,
        state: 'done',
        results,
        result: { ok: overallOk, ringkasanHasil: text, error: firstError },
        text,
        sent,
        doneAt: Date.now(),
      },
    });
    return { ok: true, result: { ok: overallOk, ringkasanHasil: text, error: firstError }, sent };
  } catch (e) {
    // Jangan biarkan pending terkunci di 'executing' bila terjadi galat tak terduga.
    const s = await state().catch(() => null);
    if (s?.pending?.state === 'executing') {
      await patch({ pending: { ...s.pending, state: 'pending' } }).catch(() => {});
    }
    return { ok: false, error: e.message };
  } finally {
    busy = false;
  }
}

async function handleActionsDetected(msg, sender) {
  if (lock) return { ok: false, retry: true, reason: 'aksi lain sedang diproses' };
  lock = true;
  let auto = false;
  try {
    const s = await state();
    if (s.paused) return { ok: false, paused: true };
    const incoming = Array.isArray(msg.actions) ? msg.actions.slice(0, MAX_BATCH) : [];
    if (!incoming.length) return { ok: false, error: 'Tidak ada aksi.' };

    // Hash yang sudah antre/selesai dibuang (dedupe antar-tab / scan berulang).
    const seenSet = new Set(s.seenHashes || []);
    const fresh = incoming.filter((a) => a && typeof a.aksi === 'string' && !seenSet.has(a.hash));
    if (!fresh.length) return { ok: true, duplicate: true };

    const active = s.pending && s.pending.state !== 'done' ? s.pending : null;
    if (active) return { ok: false, retry: true, reason: 'masih ada aksi menunggu' };

    const now = Date.now();
    const batch = fresh.map((a) => ({
      aksi: a.aksi,
      label: a.label || a.aksi,
      risiko: a.risiko || 'tinggi',
      ringkasan: a.ringkasan || '',
      data: a.data && typeof a.data === 'object' ? a.data : {},
      hash: a.hash || fnv(JSON.stringify(a)),
    }));
    const tabId = sender.tab?.id ?? null;
    const pending = {
      batch,
      tabId,
      at: now,
      expiresAt: now + PENDING_TTL_MS,
      state: 'pending',
    };
    const seenHashes = [...(s.seenHashes || []), ...batch.map((a) => a.hash)].slice(-100);

    if (allEligible(batch, s.allowlist)) {
      await patch({ pending, seenHashes });
      auto = true;
    } else {
      await patch({ pending, seenHashes });
      scheduleExpiry(pending.expiresAt);
      const titles = batch.map((a) => a.label).join(', ');
      notifyDesktop(NOTIF_PENDING, 'Gconnect — menunggu izin', titles);
      return { ok: true, waiting: true };
    }
  } finally {
    lock = false;
  }
  const res = await executePending();
  return { ok: res.ok !== false, auto: true, result: res.result, sent: res.sent, error: res.error };
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  (async () => {
    try {
      switch (msg?.type) {
        case 'ACTIONS_DETECTED':
          return respond(await handleActionsDetected(msg, sender));

        case 'ADAPTER_STATUS':
          await patch({ adapter: { ...msg.status, at: Date.now() } });
          return respond({ ok: true });

        case 'EXECUTE_PENDING':
          return respond(await executePending());

        case 'REJECT_PENDING': {
          if (busy) return respond({ ok: false, error: 'Aksi sedang dijalankan, tidak bisa ditolak.' });
          if (lock) return respond({ ok: false, error: 'Aksi lain sedang diproses.' });
          lock = true;
          try {
            const s = await state();
            if (!s.pending) return respond({ ok: false, error: 'Tidak ada aksi yang menunggu.' });
            if (s.pending.state === 'executing') return respond({ ok: false, error: 'Aksi sedang dijalankan, tidak bisa ditolak.' });
            if (s.pending.state === 'done') return respond({ ok: false, error: 'Aksi sudah selesai.' });
            chrome.alarms.clear(ALARM).catch(() => {});
            clearNotif(NOTIF_PENDING);
            await rejectPending(s, 'ditolak');
            await patch({ pending: null });
            return respond({ ok: true });
          } finally {
            lock = false;
          }
        }

        case 'SEND_AGAIN': {
          const s = await state();
          const p = s.pending;
          if (!p?.text) return respond({ ok: false, error: 'Belum ada hasil untuk dikirim.' });
          if (!p.tabId) return respond({ ok: false, error: 'Tidak ada tab Gemini untuk hasil ini.' });
          const sent = await sendToTab(p.tabId, pendingText(p));
          await patch({ pending: { ...p, sent } });
          return respond({ ok: true, sent });
        }

        case 'CLEAR_PENDING': {
          if (busy) return respond({ ok: false, error: 'Aksi sedang dijalankan.' });
          if (lock) return respond({ ok: false, error: 'Aksi lain sedang diproses.' });
          lock = true;
          try {
            const s = await state();
            if (s.pending?.state === 'executing') return respond({ ok: false, error: 'Aksi sedang dijalankan.' });
            chrome.alarms.clear(ALARM).catch(() => {});
            clearNotif(NOTIF_PENDING);
            await patch({ pending: null });
            return respond({ ok: true });
          } finally {
            lock = false;
          }
        }

        case 'BRIDGE_REQUEST':
          return respond(await bridge(msg.path, msg.body));

        case 'GET_STATE': {
          const s = await state();
          if (!busy && !lock && s.pending?.state === 'pending' && s.pending.expiresAt && s.pending.expiresAt <= Date.now()) {
            await expirePending();
            return respond(await state());
          }
          if (s.pending?.state === 'pending' && s.pending.expiresAt) scheduleExpiry(s.pending.expiresAt);
          return respond(s);
        }

        case 'SAVE_SETTINGS': {
          await patch({
            ...(typeof msg.token === 'string' ? { token: msg.token.trim() } : {}),
            ...(msg.port ? { port: Number(msg.port) } : {}),
          });
          return respond({ ok: true });
        }

        case 'SET_ALLOWLIST': {
          const next = normAllowlist(msg.allowlist);
          await patch({ allowlist: next });
          return respond({ ok: true, allowlist: next });
        }

        case 'SET_PAUSED': {
          const paused = Boolean(msg.paused);
          if (!paused) {
            await patch({ paused: false });
            return respond({ ok: true, paused: false });
          }
          if (lock) return respond({ ok: false, error: 'Aksi lain sedang diproses.' });
          lock = true;
          let result;
          try {
            const s = await state();
            if (s.pending?.state === 'pending' && !busy) {
              chrome.alarms.clear(ALARM).catch(() => {});
              clearNotif(NOTIF_PENDING);
              await rejectPending(s, 'ditolak');
              await patch({ pending: null, paused: true });
            } else {
              await patch({ paused: true });
            }
            result = { ok: true, paused: true };
          } finally {
            lock = false;
          }
          return respond(result);
        }

        case 'MCP_LIST':
          return respond(await bridge('/mcp/servers'));

        case 'MCP_RUN': {
          if (busy) return respond({ ok: false, error: 'Aksi lain sedang dijalankan.' });
          if (lock) return respond({ ok: false, error: 'Aksi lain sedang diproses.' });
          lock = true;
          try {
            const s = await state();
            if (s.paused) return respond({ ok: false, error: 'Gconnect sedang dijeda.' });
            if (s.pending && s.pending.state !== 'done') return respond({ ok: false, error: 'Masih ada aksi yang menunggu.' });
            const server = String(msg.server || '');
            const tool = String(msg.tool || '');
            if (!server || !tool) return respond({ ok: false, error: 'Pilih server dan tool dulu.' });
            let args = {};
            if (typeof msg.arguments === 'string' && msg.arguments.trim()) {
              try {
                args = JSON.parse(msg.arguments);
              } catch {
                return respond({ ok: false, error: 'Argumen harus JSON yang valid.' });
              }
            } else if (msg.arguments && typeof msg.arguments === 'object') {
              args = msg.arguments;
            }
            if (!args || typeof args !== 'object' || Array.isArray(args)) return respond({ ok: false, error: 'Argumen harus berupa objek JSON.' });
            const now = Date.now();
            const aksi = `mcp:${server}:${tool}`;
            const pending = {
              batch: [{ aksi, label: `MCP ${server}/${tool}`, risiko: 'sedang', ringkasan: '', data: args, hash: fnv(aksi) }],
              mcp: { server, tool, arguments: args },
              tabId: null,
              at: now,
              expiresAt: now + PENDING_TTL_MS,
              state: 'pending',
            };
            await patch({ pending });
            scheduleExpiry(pending.expiresAt);
            notifyDesktop(NOTIF_PENDING, 'Gconnect — menunggu izin', `MCP ${server}/${tool}`);
            return respond({ ok: true, waiting: true });
          } finally {
            lock = false;
          }
        }

        case 'CHECK_TAB': {
          const tab = await findGeminiTab();
          if (!tab) return respond({ ok: false, error: 'Tab gemini.google.com tidak terbuka.' });
          try {
            const status = await ensureAdapter(tab.id);
            await patch({ adapter: { ...status, at: Date.now() } });
            return respond({ ok: true, tabId: tab.id, status });
          } catch (e) {
            return respond({ ok: false, error: e.message });
          }
        }

        case 'OPEN_GEMINI':
          await chrome.tabs.create({ url: 'https://gemini.google.com/app' });
          return respond({ ok: true });

        default:
          return respond({ ok: false, error: 'Pesan tidak dikenal.' });
      }
    } catch (e) {
      respond({ ok: false, error: e.message });
    }
  })();
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === ALARM) expirePending().catch(() => {});
});

if (chrome.notifications?.onClicked) {
  chrome.notifications.onClicked.addListener(async (id) => {
    if (id !== NOTIF_PENDING && id !== NOTIF_EXPIRED) return;
    clearNotif(id);
    try {
      const tab = await findGeminiTab();
      if (tab?.id) await chrome.sidePanel.open({ tabId: tab.id });
    } catch {
      /* sidePanel.open butuh gestur pengguna; abaikan bila ditolak */
    }
  });
}

chrome.runtime.onStartup?.addListener(async () => {
  const s = await state().catch(() => null);
  if (s?.pending?.state === 'pending' && s.pending.expiresAt) {
    if (s.pending.expiresAt <= Date.now()) expirePending().catch(() => {});
    else scheduleExpiry(s.pending.expiresAt);
  }
});

chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
