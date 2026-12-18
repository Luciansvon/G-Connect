const P = globalThis.GeminiDuty;
const $ = (id) => document.getElementById(id);

let current = null;
let connected = null;

const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ type, ...payload }).catch((e) => ({ ok: false, error: e.message }));

function pill(el, text, cls) {
  el.textContent = text;
  el.className = 'pill ' + (cls || '');
}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function riskClass(risk) {
  if (risk === 'tinggi') return 'bad';
  if (risk === 'sedang') return 'warn';
  return 'ok';
}

function renderAdapter(adapter) {
  const box = $('adapter');
  if (!adapter) {
    box.innerHTML = '<div class="line"><span>Tab Gemini</span><span class="no">belum terhubung</span></div>';
    return;
  }
  const ok = (v) => (v ? '<span class="yes">ya</span>' : '<span class="no">tidak</span>');
  box.innerHTML = `
    <div class="line"><span>Kontainer balasan</span><span>${adapter.container || '<span class="no">tidak ketemu</span>'}</span></div>
    <div class="line"><span>Kotak chat</span>${ok(adapter.composer)}</div>
    <div class="line"><span>Tombol kirim</span>${ok(adapter.sendButton)}</div>
    <div class="line"><span>Blok kode terlihat</span><span>${adapter.codeBlocks ?? 0}</span></div>
    <div class="line"><span>Sedang menulis</span>${ok(adapter.streaming)}</div>`;
}

function renderPending(state) {
  const pending = state.pending;
  const box = $('pending-box');
  if (!pending?.action || pending.doneAt) {
    box.classList.add('hidden');
    return;
  }
  const a = pending.action;
  box.classList.remove('hidden');
  $('pending-label').textContent = a.label || a.aksi;
  pill($('pending-risk'), a.risiko || 'rendah', riskClass(a.risiko));
  $('pending-summary').textContent = a.ringkasan || '(tanpa penjelasan)';
  $('pending-data').textContent = JSON.stringify(a.data, null, 2);
  $('always').checked = Boolean(state.alwaysAllow);
}

function renderResult(state) {
  const pending = state.pending;
  const box = $('result-box');
  if (!pending?.result) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const r = pending.result;
  $('result').textContent = r.ok ? r.ringkasanHasil || '(selesai)' : 'GAGAL: ' + (r.error || 'tidak ada keterangan');
  const sent = pending.sent;
  $('send-note').textContent = sent?.ok
    ? 'Terkirim ke chat.'
    : 'Belum terkirim: ' + (sent?.error || pending.sent?.reason || 'belum dicoba') + '. Klik Kirim ulang.';
}

function renderHistory(items) {
  const box = $('history');
  if (!items?.length) {
    box.innerHTML = '<div class="item">Belum ada riwayat.</div>';
    return;
  }
  box.innerHTML = items
    .slice(0, 30)
    .map(
      (h) =>
        `<div class="item ${h.status === 'berhasil' ? 'ok' : 'bad'}">
           <span class="when">${fmtTime(h.waktu)}</span>
           <span><b>${h.aksi}</b> · ${h.status}</span>
         </div>`
    )
    .join('');
}

function renderStatus(state) {
  if (!state.token) return pill($('status'), 'belum dipasangkan', 'warn');
  if (connected === true) return pill($('status'), 'terhubung', 'ok');
  if (connected === false) return pill($('status'), 'bridge mati', 'bad');
  pill($('status'), 'menunggu', 'warn');
}

async function refreshHistory() {
  const res = await send('BRIDGE_REQUEST', { path: '/history' });
  renderHistory(res.ok ? res.items : []);
}

async function load() {
  const state = await send('GET_STATE');
  if (!state || state.error) return;
  current = state;
  $('token').value = state.token || '';
  $('port').value = state.port || 38471;
  renderStatus(state);
  renderAdapter(state.adapter);
  renderPending(state);
  renderResult(state);
}

async function testConnection() {
  pill($('status'), 'mengecek…', 'warn');
  const res = await send('BRIDGE_REQUEST', { path: '/status' });
  connected = Boolean(res?.ok);
  renderStatus(current || {});
  if (connected) {
    $('status').title = `versi ${res.versi} · port ${res.port}`;
    refreshHistory();
  } else {
    $('status').title = res?.error || 'Bridge tidak menjawab.';
  }
}

/* ---- events ---- */

$('toggle-token').onclick = () => {
  const el = $('token');
  const hidden = el.type === 'password';
  el.type = hidden ? 'text' : 'password';
  $('toggle-token').textContent = hidden ? 'sembunyikan' : 'lihat';
};

$('save').onclick = async () => {
  await send('SAVE_SETTINGS', { token: $('token').value, port: $('port').value });
  connected = null;
  await load();
  testConnection();
};

$('test').onclick = testConnection;

$('allow').onclick = async () => {
  $('allow').disabled = true;
  const res = await send('EXECUTE_PENDING');
  $('allow').disabled = false;
  if (res && res.error) $('send-note').textContent = res.error;
  await load();
  refreshHistory();
};

$('reject').onclick = async () => {
  await send('REJECT_PENDING');
  await load();
  refreshHistory();
};

$('always').onchange = async (e) => {
  await send('SAVE_SETTINGS', { alwaysAllow: e.target.checked });
};

$('resend').onclick = async () => {
  $('send-note').textContent = 'mengirim…';
  const res = await send('SEND_AGAIN');
  await load();
  if (!res?.ok) $('send-note').textContent = res?.error || 'Gagal mengirim.';
};

$('copy-result').onclick = async () => {
  const text = $('result').textContent || '';
  await navigator.clipboard.writeText(text);
  $('copy-result').textContent = 'Tersalin';
  setTimeout(() => ($('copy-result').textContent = 'Salin'), 1500);
};

$('clear').onclick = async () => {
  await send('CLEAR_PENDING');
  await load();
};

$('copy-primer').onclick = async () => {
  await navigator.clipboard.writeText(P.rules());
  $('copy-primer').textContent = 'Tersalin';
  setTimeout(() => ($('copy-primer').textContent = 'Salin'), 1500);
};

$('send-primer').onclick = async () => {
  const note = $('send-primer');
  note.disabled = true;
  const tab = await send('CHECK_TAB');
  if (!tab?.ok) {
    note.textContent = 'Tab Gemini tidak siap';
  } else {
    const res = await chrome.tabs
      .sendMessage(tab.tabId, { type: 'SEND_TO_GEMINI', text: P.rules() })
      .catch((e) => ({ ok: false, error: e.message }));
    note.textContent = res?.ok ? 'Terkirim' : res?.error || 'Gagal';
  }
  setTimeout(() => {
    note.textContent = 'Kirim ke chat';
    note.disabled = false;
  }, 2000);
};

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_CHANGED') load();
});

load().then(testConnection);
