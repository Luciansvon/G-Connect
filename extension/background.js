// Dispatcher tunggal. Semua state penting disimpan di chrome.storage.local
// supaya service worker yang mati tidak menghilangkan aksi yang menunggu.
importScripts('content/protocol.js');
const { ACTIONS, PERMANENT_OK, MAX_BATCH } = globalThis.Gconnect;

const DEFAULTS = {
  token: '',
  port: 38471,
  pending: null,
  adapter: null,
  allowlist: {},
  paused: false,
  seenHashes: [],
};

const ACCESS_MODES = ['ask', 'auto', 'full'];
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
  const [s, session] = await Promise.all([
    chrome.storage.local.get(DEFAULTS),
    chrome.storage.session.get({ accessMode: 'ask', accessTab: null }),
  ]);
  const out = {
    ...DEFAULTS,
    ...s,
    accessMode: session.accessTab && ACCESS_MODES.includes(session.accessMode) ? session.accessMode : 'ask',
    accessTab: session.accessTab,
    allowlist: normAllowlist(s.allowlist),
  };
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
    signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(70_000) : undefined,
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

async function sendToTab(tabId, text, chat) {
  if (!chat) return { ok: false, error: 'Percakapan asal tidak diketahui.' };
  if (!tabId) return { ok: false, error: 'Tab Gemini tidak diketahui.' };
  try {
    await ensureAdapter(tabId);
    if ((await state()).paused) return { ok: false, error: 'Gconnect dijeda.' };
    const sent = (await chrome.tabs.sendMessage(tabId, { type: 'SEND_TO_GEMINI', text, chat })) || { ok: false, error: 'Belum ada konfirmasi dari tab Gemini.' };
    if (!sent.ok) notifyDesktop('gconnect-send-fail', 'Gconnect - hasil belum terkirim', '[' + (sent.stage || '?') + '] ' + (sent.error || 'Tidak ada keterangan.'));
    return sent;
  } catch (e) {
    notifyDesktop('gconnect-send-fail', 'Gconnect - hasil belum terkirim', 'Tab Gemini tidak merespons: ' + e.message);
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

function canAutoApprove(batch, s, tabId) {
  if (!batch.length || !tabId) return false;
  if (s.accessMode !== 'ask' && s.accessTab !== tabId) return false;
  if (s.accessMode === 'full') return true;
  if (s.accessMode === 'auto') return batch.every((a) => a.risiko !== 'tinggi');
  return allEligible(batch, s.allowlist);
}

async function executePending() {
  if (busy) return { ok: false, error: 'Aksi lain sedang dijalankan.' };
  if (lock) return { ok: false, error: 'Aksi lain sedang diproses.' };
  busy = true;
  try {
    const s0 = await state();
    const p0 = s0.pending;
    if (s0.paused) return { ok: false, error: 'Gconnect dijeda.' };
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
        if (overallOk && (await state()).paused) {
          overallOk = false;
          firstError = 'Gconnect dijeda';
        }
        if (!overallOk) {
          results.push({ aksi: a.aksi, dibatalkan: true });
          text += `\n\nHASIL ${a.aksi}: DIBATALKAN (${firstError === 'Gconnect dijeda' ? firstError : 'aksi sebelumnya gagal'})`;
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

    const sent = tabId ? await sendToTab(tabId, text, p0.chat) : { ok: false, error: 'Hasil MCP hanya tampil di panel (tidak ada tab Gemini).' };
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
  if (lock || busy) return { ok: false, retry: true, reason: 'aksi lain sedang diproses' };
  lock = true;
  try {
    const s = await state();
    if (s.paused) return { ok: false, paused: true };
    const incoming = Array.isArray(msg.actions) ? msg.actions.slice(0, MAX_BATCH) : [];
    if (!incoming.length) return { ok: false, error: 'Tidak ada aksi.' };

    if (!sender.tab?.id || !msg.chat || sender.frameId !== 0 ||
        new URL(sender.url).origin !== 'https://gemini.google.com' ||
        incoming.some(a => !a || !Object.hasOwn(ACTIONS, a.aksi))) {
      return { ok: false, error: 'Asal atau aksi tidak valid.' };
    }

    // Satu permintaan hanya boleh masuk antrean sekali meski adapter memindai ulang.
    const seenSet = new Set(s.seenHashes || []);
    const fresh = incoming.filter((a) => a && typeof a.aksi === 'string' && !seenSet.has(a.hash));
    if (!fresh.length) return { ok: true, duplicate: true };

    const active = s.pending && s.pending.state !== 'done' ? s.pending : null;
    if (active) return { ok: false, retry: true, reason: 'masih ada aksi menunggu' };

    const now = Date.now();
    const batch = fresh.map((a) => ({
      aksi: a.aksi,
      ...ACTIONS[a.aksi],
      ringkasan: a.ringkasan || '',
      data: a.data && typeof a.data === 'object' ? a.data : {},
      hash: a.hash || fnv(JSON.stringify(a)),
    }));
    const tabId = sender.tab?.id ?? null;
    const auto = canAutoApprove(batch, s, tabId);
    const pending = {
      auto,
      batch,
      tabId,
      chat: msg.chat,
      at: now,
      expiresAt: now + PENDING_TTL_MS,
      state: 'pending',
    };
    const seenHashes = [...(s.seenHashes || []), ...batch.map((a) => a.hash)].slice(-100);

    await patch({ pending, seenHashes });
    if (!auto) {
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
      if (sender.tab && !['ACTIONS_DETECTED', 'ADAPTER_STATUS'].includes(msg?.type) &&
          sender.url !== chrome.runtime.getURL('panel/panel.html')) {
        return respond({ ok: false, error: 'Buka panel Gconnect untuk tindakan ini.' });
      }
      switch (msg?.type) {
        case 'ACTIONS_DETECTED':
          return respond(await handleActionsDetected(msg, sender));

        case 'ADAPTER_STATUS': {
          if (sender.frameId !== 0 || !sender.url || new URL(sender.url).origin !== 'https://gemini.google.com') {
            return respond({ ok: false, error: 'Asal status tidak valid.' });
          }
          const { accessTab } = await chrome.storage.session.get({ accessTab: null });
          if (!accessTab || sender.tab?.id === accessTab) {
            await patch({ adapter: { ...msg.status, tabId: sender.tab?.id, at: Date.now() } });
          }
          return respond({ ok: true });
        }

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
          if (busy || lock) return respond({ ok: false, error: 'Pengiriman sedang berlangsung.' });
          busy = true;
          try {
            const { pending: p, paused } = await state();
            if (paused || !p?.text || !p.tabId || p.sent?.ok) {
              return respond({ ok: false, error: 'Tidak ada hasil yang bisa dikirim ulang.' });
            }
            const sent = await sendToTab(p.tabId, pendingText(p), p.chat);
            await patch({ pending: { ...p, sent } });
            return respond({ ok: true, sent });
          } finally {
            busy = false;
          }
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

        case 'SET_ACCESS_MODE': {
          const mode = String(msg.mode || '');
          if (!ACCESS_MODES.includes(mode)) return respond({ ok: false, error: 'Mode akses tidak dikenal.' });
          let accessTab = null;
          if (mode !== 'ask') {
            const [active] = await chrome.tabs.query({ url: 'https://gemini.google.com/*', active: true, currentWindow: true });
            if (!active?.id) return respond({ ok: false, error: 'Buka tab Gemini untuk mengaktifkan mode ini.' });
            if ((await state()).paused) return respond({ ok: false, error: 'Lanjutkan Gconnect dulu.' });
            accessTab = active.id;
            const status = await ensureAdapter(accessTab);
            await patch({ adapter: { ...status, tabId: accessTab, at: Date.now() } });
          }
          await chrome.storage.session.set({ accessMode: mode, accessTab });
          notify();
          return respond({ ok: true, accessMode: mode });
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
            await chrome.storage.session.set({ accessMode: 'ask', accessTab: null });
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
          let auto = false;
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
            auto = s.accessMode !== 'ask';
            const pending = {
              auto,
              batch: [{ aksi, label: `MCP ${server}/${tool}`, risiko: 'sedang', ringkasan: '', data: args, hash: fnv(aksi) }],
              mcp: { server, tool, arguments: args },
              tabId: null,
              at: now,
              expiresAt: now + PENDING_TTL_MS,
              state: 'pending',
            };
            await patch({ pending });
            if (!auto) {
              scheduleExpiry(pending.expiresAt);
              notifyDesktop(NOTIF_PENDING, 'Gconnect — menunggu izin', `MCP ${server}/${tool}`);
              return respond({ ok: true, waiting: true });
            }
          } finally {
            lock = false;
          }
          const res = await executePending();
          return respond({ ok: res.ok !== false, auto: true, result: res.result, sent: res.sent, error: res.error });
        }

        case 'CHECK_TAB': {
          const tab = await findGeminiTab();
          if (!tab) return respond({ ok: false, error: 'Tab gemini.google.com tidak terbuka.' });
          try {
            const status = await ensureAdapter(tab.id);
            await patch({ adapter: { ...status, tabId: tab.id, at: Date.now() } });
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

chrome.tabs.onRemoved.addListener(async tabId => {
  const { accessTab } = await chrome.storage.session.get({ accessTab: null });
  if (tabId !== accessTab) return;
  await chrome.storage.session.set({ accessMode: 'ask', accessTab: null });
  notify();
});

chrome.runtime.onStartup?.addListener(async () => {
  const s = await state().catch(() => null);
  if (s?.pending?.state === 'pending' && s.pending.expiresAt) {
    if (s.pending.expiresAt <= Date.now()) expirePending().catch(() => {});
    else scheduleExpiry(s.pending.expiresAt);
  }
});

chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
