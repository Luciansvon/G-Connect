// Dispatcher tunggal. Semua state penting disimpan di chrome.storage.local
// supaya service worker yang mati tidak menghilangkan aksi yang menunggu.
const DEFAULTS = { token: '', port: 38471, alwaysAllow: false, pending: null, adapter: null };

async function state() {
  const s = await chrome.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...s };
}

async function patch(obj) {
  await chrome.storage.local.set(obj);
  notify();
}

function notify() {
  chrome.runtime.sendMessage({ type: 'STATE_CHANGED' }).catch(() => {});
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

function replyText(aksi, data) {
  if (data.ok) return `HASIL ${aksi}:\n${data.ringkasanHasil || '(selesai tanpa keluaran)'}`;
  return `HASIL ${aksi}: GAGAL\n${data.error || 'Tidak ada keterangan.'}`;
}

async function sendToTab(tabId, text) {
  if (!tabId) return { ok: false, error: 'Tab Gemini tidak diketahui.' };
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'SEND_TO_GEMINI', text });
  } catch (e) {
    return { ok: false, error: 'Tab Gemini tidak merespons: ' + e.message };
  }
}

async function executePending() {
  const s = await state();
  if (!s.pending) return { ok: false, error: 'Tidak ada aksi yang menunggu.' };
  const { action, tabId } = s.pending;

  const data = await bridge('/execute', {
    aksi: action.aksi,
    data: action.data,
    ringkasan: action.ringkasan,
    risiko: action.risiko,
    disetujui: true,
  });

  const text = replyText(action.aksi, data);
  const sent = await sendToTab(tabId, text);

  await patch({
    pending: { ...s.pending, result: data, sent, doneAt: Date.now() },
  });
  return { ok: true, result: data, sent };
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  (async () => {
    try {
      switch (msg?.type) {
        case 'ACTION_DETECTED': {
          const s = await state();
          if (s.pending && !s.pending.doneAt) return respond({ ok: true, skipped: 'masih ada aksi menunggu' });

          const tabId = sender.tab?.id ?? s.pending?.tabId ?? null;
          await patch({ pending: { action: msg.action, tabId, at: Date.now() } });

          if (s.alwaysAllow) {
            return respond(await executePending());
          }
          return respond({ ok: true, waiting: true });
        }

        case 'ADAPTER_STATUS':
          await patch({ adapter: { ...msg.status, at: Date.now() } });
          return respond({ ok: true });

        case 'EXECUTE_PENDING':
          return respond(await executePending());

        case 'REJECT_PENDING': {
          const s = await state();
          if (s.pending?.action) {
            await bridge('/reject', {
              aksi: s.pending.action.aksi,
              ringkasan: s.pending.action.ringkasan,
              risiko: s.pending.action.risiko,
            }).catch(() => {});
          }
          await patch({ pending: null });
          return respond({ ok: true });
        }

        case 'SEND_AGAIN': {
          const s = await state();
          if (!s.pending?.result) return respond({ ok: false, error: 'Belum ada hasil untuk dikirim.' });
          const text = replyText(s.pending.action.aksi, s.pending.result);
          const sent = await sendToTab(s.pending.tabId, text);
          await patch({ pending: { ...s.pending, sent } });
          return respond({ ok: true, sent });
        }

        case 'CLEAR_PENDING':
          await patch({ pending: null });
          return respond({ ok: true });

        case 'BRIDGE_REQUEST':
          return respond(await bridge(msg.path, msg.body));

        case 'GET_STATE':
          return respond(await state());

        case 'SAVE_SETTINGS': {
          await patch({
            ...(typeof msg.token === 'string' ? { token: msg.token.trim() } : {}),
            ...(msg.port ? { port: Number(msg.port) } : {}),
            ...(typeof msg.alwaysAllow === 'boolean' ? { alwaysAllow: msg.alwaysAllow } : {}),
          });
          return respond({ ok: true });
        }

        case 'CHECK_TAB': {
          const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
          if (!tabs.length) return respond({ ok: false, error: 'Tab gemini.google.com tidak terbuka.' });
          try {
            const status = await chrome.tabs.sendMessage(tabs[0].id, { type: 'PING_ADAPTER' });
            return respond({ ok: true, tabId: tabs[0].id, status });
          } catch (e) {
            return respond({ ok: false, error: 'Content script belum siap. Muat ulang tab Gemini.' });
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

chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
