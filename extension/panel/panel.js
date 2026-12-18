const P = globalThis.Gconnect;
const $ = (id) => document.getElementById(id);
$('version').textContent = 'Ekstensi v' + chrome.runtime.getManifest().version;

let current = null;
let connected = null;
let dirtyToken = false;
let dirtyPort = false;
let selectedMcp = null;
let countdownTimer = null;

const send = (type, payload = {}) =>
  chrome.runtime.sendMessage({ type, ...payload }).catch((e) => ({ ok: false, error: e.message }));

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function riskLevel(risk) {
  if (risk === 'tinggi') return 'high';
  if (risk === 'sedang') return 'mid';
  return 'low';
}

const riskRank = (risk) => (risk === 'tinggi' ? 3 : risk === 'sedang' ? 2 : 1);

function showAlert(msg) {
  const el = $('alert');
  el.textContent = msg || '';
  el.classList.toggle('show', Boolean(msg));
}

/* ---------- render ---------- */

function renderStatus(state) {
  const el = $('status');
  let text = 'menunggu';
  let cls = 'warn';
  if (state.paused) {
    text = 'dijeda';
  } else if (!state.token) {
    text = 'belum dipasangkan';
  } else if (connected === true) {
    text = 'terhubung';
    cls = '';
  } else if (connected === false) {
    text = 'bridge mati';
    cls = 'bad';
  }
  el.className = 'pill ' + cls;
  el.innerHTML = `<span class="dot"></span>${esc(text)}`;
}

function renderPause(state) {
  $('paused-banner').classList.toggle('hidden', !state.paused);
  $('pause').textContent = state.paused ? 'Lanjutkan' : 'Jeda';
}

function renderAccess(state) {
  const mode = state.accessMode || 'ask';
  document.querySelectorAll('input[name="access-mode"]').forEach((el) => {
    el.checked = el.value === mode;
    el.disabled = state.paused;
    el.closest('.mode')?.classList.toggle('selected', el.checked);
  });
  $('full-banner').classList.toggle('hidden', !(mode === 'full' && !state.paused));
  const dim = mode !== 'ask';
  $('allow-checks').classList.toggle('disabled', dim);
  $('allow-checks').querySelectorAll('input').forEach((el) => { el.disabled = dim; });
  $('allow-note').textContent = dim
    ? 'Izin awet hanya berlaku di mode Minta persetujuan.'
    : 'Gemini langsung menerima hasil untuk aksi baca yang dicentang.';
}

function renderAdapter(adapter) {
  const box = $('adapter');
  if (!adapter) {
    box.innerHTML = '<div class="line"><span>Tab Gemini</span><b>belum terhubung</b></div>';
    return;
  }
  if (adapter.ok && $('alert').textContent.includes('Content script')) showAlert('');
  const ok = (v) => (v ? '<b class="yes">ya</b>' : '<b class="no">tidak</b>');
  box.innerHTML = `
    <div class="line"><span>Kontainer balasan</span><b>${esc(adapter.container || 'tidak ketemu')}</b></div>
    <div class="line"><span>Kotak chat</span>${ok(adapter.composer)}</div>
    <div class="line"><span>Tombol kirim</span>${ok(adapter.sendButton)}</div>
    <div class="line"><span>Aksi di balasan terakhir</span><b>${Number(adapter.actionCount) || 0}</b></div>
    <div class="line"><span>Menunggu balasan baru</span>${ok(adapter.waitingResponse)}</div>
    <div class="line" title="${esc(adapter.streamingMatch || '')}"><span>Sedang menulis</span>${ok(adapter.streaming)}</div>`;
}

function stopCountdown() {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
}

function startCountdown(expiresAt) {
  stopCountdown();
  const tick = () => {
    const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
    const m = Math.floor(left / 60);
    const s = String(left % 60).padStart(2, '0');
    $('pending-note').textContent = left > 0 ? `Menunggu izinmu. Kedaluwarsa dalam ${m}:${s}.` : 'Izin kedaluwarsa.';
    if (left <= 0) {
      stopCountdown();
      load();
    }
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

function renderPending(state) {
  const p = state.pending;
  const box = $('pending-box');
  $('progress').classList.toggle('hidden', !(p?.state === 'executing' || (p?.state === 'pending' && p.auto)));
  if (!p || p.auto || p.state !== 'pending') {
    box.classList.add('hidden');
    stopCountdown();
    return;
  }
  const batch = p.batch || [];
  box.classList.remove('hidden');
  $('pending-title').textContent = batch.length === 1 ? 'Izinkan aksi' : `Izinkan ${batch.length} aksi`;

  const top = batch.reduce((m, a) => (riskRank(a.risiko) > riskRank(m) ? a.risiko : m), 'rendah');
  const risk = $('pending-risk');
  risk.className = 'risk ' + riskLevel(top);
  risk.textContent = 'Risiko ' + top;

  $('pending-list').innerHTML = batch
    .map((a, i) => {
      const eligible = state.accessMode === 'ask' && !p.mcp && P.PERMANENT_OK.includes(a.aksi);
      const checked = eligible && state.allowlist?.[a.aksi] ? ' checked' : '';
      const summary = a.ringkasan ? `<p class="kata">Kata Gemini: “${esc(a.ringkasan)}”</p>` : '';
      const check = eligible
        ? `<label class="check"><input type="checkbox" data-allow-pending="${esc(a.aksi)}"${checked} /><span>Selalu izinkan <b>${esc(a.aksi)}</b></span></label>`
        : '';
      return `<li class="batch-item ${riskLevel(a.risiko)}">
        <div class="batch-head">
          <span class="batch-title"><span class="num">${i + 1}</span>${esc(a.label || a.aksi)}</span>
          <span class="risk ${riskLevel(a.risiko)}">${esc(a.risiko)}</span>
        </div>
        ${summary}
        <pre class="data">${esc(JSON.stringify(a.data ?? {}, null, 2))}</pre>
        ${check}
      </li>`;
    })
    .join('');

  startCountdown(p.expiresAt || Date.now());
}

function renderResult(state) {
  const p = state.pending;
  const box = $('result-box');
  if (!p || p.state !== 'done' || !p.result) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const r = p.result;
  $('result').textContent = r.ringkasanHasil || (r.ok ? '(selesai)' : 'GAGAL: ' + (r.error || 'tidak ada keterangan'));
  if (p.mcp) {
    $('send-note').textContent = 'Hasil MCP hanya tampil di panel dan riwayat.';
  } else {
    const sent = p.sent;
    $('send-note').textContent = sent?.ok
      ? 'Terkirim ke chat.'
      : 'Belum terkirim' + (sent?.stage ? ` [${sent.stage}]` : '') + '. ' + (sent?.error || 'Belum ada konfirmasi.');
  }
  $('resend').hidden = !p.tabId || !!p.sent?.ok || !p.text;
  $('resend').disabled = state.paused;
}

function renderAllowlist(state) {
  document.querySelectorAll('[data-allow]').forEach((el) => {
    el.checked = Boolean(state.allowlist?.[el.dataset.allow]);
  });
}

function renderHistory(items) {
  const box = $('history');
  if (!items?.length) {
    box.innerHTML = '<div class="item">Belum ada riwayat.</div>';
    return;
  }
  const tags = {
    ok: ['ok', 'ok'],
    gagal: ['bad', 'gagal'],
    ditolak: ['warn', 'ditolak'],
    kedaluwarsa: ['warn', 'kedaluwarsa'],
  };
  box.innerHTML = items
    .slice(0, 30)
    .map((h) => {
      const [cls, label] = tags[h.hasil] || ['', h.hasil || '?'];
      return `<div class="item">
        <span class="when">${esc(fmtTime(h.waktu))}</span>
        <span class="name">${esc(h.aksi)}</span>
        <span class="tag ${cls}">${esc(label)}</span>
      </div>`;
    })
    .join('');
}

/* ---------- muat data ---------- */

async function refreshHistory() {
  const res = await send('BRIDGE_REQUEST', { path: '/history' });
  renderHistory(res?.ok ? res.items : []);
}

async function load() {
  const state = await send('GET_STATE');
  if (!state || state.error) return;
  current = state;
  const tokenEl = $('token');
  const portEl = $('port');
  if (!dirtyToken && document.activeElement !== tokenEl) tokenEl.value = state.token || '';
  if (!dirtyPort && document.activeElement !== portEl) portEl.value = state.port || 38471;
  $('footnote').textContent = `127.0.0.1:${state.port || 38471}`;
  renderStatus(state);
  renderPause(state);
  renderAccess(state);
  renderAdapter(state.adapter);
  renderAllowlist(state);
  renderPending(state);
  renderResult(state);
}

async function testConnection() {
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

/* ---------- MCP ---------- */

function updateMcpRun() {
  const btn = $('mcp-run');
  btn.disabled = !selectedMcp;
  btn.textContent = selectedMcp ? `Jalankan ${selectedMcp.tool}` : 'Jalankan tool';
}

function renderMcp(servers) {
  const box = $('mcp-list');
  if (!servers.length) {
    box.innerHTML = '<p class="note">Belum ada server MCP. Buat <b>bridge/mcp-servers.json</b> lalu klik Muat ulang.</p>';
    selectedMcp = null;
    updateMcpRun();
    return;
  }
  if (selectedMcp && !servers.some((s) => s.name === selectedMcp.server && (s.tools || []).some((t) => t.name === selectedMcp.tool))) {
    selectedMcp = null;
  }
  box.innerHTML = servers
    .map((s) => {
      const tools = s.tools || [];
      const tag =
        s.enabled === false
          ? '<span class="tag warn">nonaktif</span>'
          : tools.length
            ? '<span class="tag ok">aktif</span>'
            : '<span class="tag bad">0 tool</span>';
      const chips = tools
        .map((t) => {
          const sel = selectedMcp && selectedMcp.server === s.name && selectedMcp.tool === t.name ? ' selected' : '';
          return `<button class="chip${sel}" type="button" data-server="${esc(s.name)}" data-tool="${esc(t.name)}" title="${esc(t.description || '')}">${esc(t.name)}</button>`;
        })
        .join('');
      return `<div class="mcp"><div class="mcp-row"><span class="mcp-name">${esc(s.name)}</span>${tag}</div>${chips ? `<div class="tool-chips">${chips}</div>` : ''}</div>`;
    })
    .join('');
  box.querySelectorAll('.chip').forEach((btn) => {
    btn.onclick = () => {
      selectedMcp = { server: btn.dataset.server, tool: btn.dataset.tool };
      box.querySelectorAll('.chip').forEach((b) => b.classList.toggle('selected', b === btn));
      updateMcpRun();
    };
  });
  updateMcpRun();
}

async function loadMcp(reload = false) {
  const box = $('mcp-list');
  if (reload) box.innerHTML = '<p class="note">Memuat ulang…</p>';
  const res = await send('BRIDGE_REQUEST', reload ? { path: '/mcp/reload', body: {} } : { path: '/mcp/servers' });
  if (!res?.ok) {
    box.innerHTML = `<p class="note">${esc(res?.error || 'Bridge tidak menjawab.')}</p>`;
    selectedMcp = null;
    updateMcpRun();
    return;
  }
  renderMcp(res.servers || []);
}

/* ---------- events ---------- */

$('token').addEventListener('input', () => { dirtyToken = true; });
$('port').addEventListener('input', () => { dirtyPort = true; });

$('toggle-token').onclick = () => {
  const el = $('token');
  const hidden = el.type === 'password';
  el.type = hidden ? 'text' : 'password';
  $('toggle-token').textContent = hidden ? 'sembunyikan' : 'lihat';
};

$('save').onclick = async () => {
  const res = await send('SAVE_SETTINGS', { token: $('token').value, port: $('port').value });
  if (res?.error) return showAlert(res.error);
  dirtyToken = false;
  dirtyPort = false;
  connected = null;
  showAlert('');
  await load();
  await testConnection();
  loadMcp(false);
};

$('test').onclick = testConnection;

$('allow').onclick = async () => {
  showAlert('');
  $('allow').disabled = true;
  const res = await send('EXECUTE_PENDING');
  $('allow').disabled = false;
  if (res?.error) showAlert(res.error);
  await load();
  refreshHistory();
};

$('reject').onclick = async () => {
  showAlert('');
  const res = await send('REJECT_PENDING');
  if (res?.error) showAlert(res.error);
  await load();
  refreshHistory();
};

$('resend').onclick = async () => {
  showAlert('');
  const btn = $('resend');
  btn.disabled = true;
  $('send-note').textContent = 'mengirim…';
  const res = await send('SEND_AGAIN');
  btn.disabled = false;
  if (!res?.ok) showAlert(res?.error || 'Gagal mengirim.');
  await load();
};

$('copy-result').onclick = async () => {
  await navigator.clipboard.writeText($('result').textContent || '');
  $('copy-result').textContent = 'Tersalin';
  setTimeout(() => ($('copy-result').textContent = 'Salin'), 1500);
};

$('clear').onclick = async () => {
  showAlert('');
  const res = await send('CLEAR_PENDING');
  if (res?.error) showAlert(res.error);
  await load();
};

$('pause').onclick = async () => {
  showAlert('');
  const res = await send('SET_PAUSED', { paused: !current?.paused });
  if (!res?.ok) showAlert(res?.error || 'Gagal mengubah status jeda.');
  await load();
  refreshHistory();
};

$('resume').onclick = async () => {
  showAlert('');
  await send('SET_PAUSED', { paused: false });
  await load();
};

document.querySelectorAll('input[name="access-mode"]').forEach((el) => {
  el.addEventListener('change', async () => {
    if (!el.checked) return;
    showAlert('');
    const res = await send('SET_ACCESS_MODE', { mode: el.value });
    if (res?.error) showAlert(res.error);
    await load();
  });
});

document.querySelectorAll('[data-allow]').forEach((el) => {
  el.addEventListener('change', async () => {
    const allowlist = {};
    document.querySelectorAll('[data-allow]').forEach((c) => { allowlist[c.dataset.allow] = c.checked; });
    await send('SET_ALLOWLIST', { allowlist });
    await load();
  });
});

$('pending-list').addEventListener('change', async (e) => {
  const aksi = e.target?.dataset?.allowPending;
  if (!aksi) return;
  const allowlist = { ...(current?.allowlist || {}), [aksi]: e.target.checked };
  await send('SET_ALLOWLIST', { allowlist });
  await load();
});

$('copy-primer').onclick = async () => {
  await navigator.clipboard.writeText(P.rules());
  $('copy-primer').textContent = 'Tersalin';
  setTimeout(() => ($('copy-primer').textContent = 'Salin'), 1500);
};

$('send-primer').onclick = async () => {
  showAlert('');
  const btn = $('send-primer');
  btn.disabled = true;
  const tab = await send('CHECK_TAB');
  if (!tab?.ok) {
    showAlert(tab?.error || 'Tab Gemini tidak siap.');
  } else {
    const res = await chrome.tabs
      .sendMessage(tab.tabId, { type: 'SEND_TO_GEMINI', text: P.rules() })
      .catch((e) => ({ ok: false, error: e.message }));
    if (!res?.ok) showAlert(res?.error || 'Gagal mengirim aturan ke chat.');
    else {
      btn.textContent = 'Terkirim';
      setTimeout(() => { btn.textContent = 'Kirim ke chat'; }, 1500);
    }
  }
  btn.disabled = false;
};

$('mcp-reload').onclick = () => loadMcp(true);

$('mcp-run').onclick = async () => {
  if (!selectedMcp) return showAlert('Pilih tool MCP dulu.');
  showAlert('');
  const res = await send('MCP_RUN', {
    server: selectedMcp.server,
    tool: selectedMcp.tool,
    arguments: $('mcp-args').value,
  });
  if (res?.error) return showAlert(res.error);
  $('mcp-args').value = '';
  await load();
};

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_CHANGED') load();
});

load().then(() => {
  testConnection();
  loadMcp();
  send('CHECK_TAB').then(res => {
    if (res?.error && !$('alert').textContent) showAlert(res.error);
  });
});
refreshHistory();
