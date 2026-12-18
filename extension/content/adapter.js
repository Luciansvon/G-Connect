// Lapisan DOM: menemukan blok aksi di balasan Gemini dan mengirim hasil balik.
(() => {
  const P = globalThis.Gconnect;
  if (!P || globalThis.gconnectAdapterLoaded) return;
  globalThis.gconnectAdapterLoaded = true;

  const SELECTORS = {
    containers: [
      'model-response',
      '.model-response-text',
      '[data-message-author-role="model"]',
      '.response-container-content',
      'message-content',
    ],
    code: ['pre code', 'code-block code', 'pre', 'code-block', 'code[data-code-language="gemini-pc"]'],
    composer: [
      'rich-textarea div[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'textarea',
    ],
    send: [
      'button[data-test-id="send-button"]',
      'button[data-testid="send-button"]',
      'button[data-testid*="send" i]',
      'button[data-testid*="submit" i]',
      'button.send-button:not(.stop)',
      'button[type="submit"]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Kirim" i]',
      'button[aria-label*="Submit" i]',
      'button[mattooltip*="Send" i]',
      'button[mattooltip*="Kirim" i]',
      'button[mattooltip*="Submit" i]',
      '[role="button"][aria-label*="Send" i]',
      '[role="button"][aria-label*="Kirim" i]',
      '[role="button"][aria-label*="Submit" i]',
    ],
    stop: [
      'button[data-test-id="stop-button"]',
      'button[data-testid*="stop" i]',
      'button.send-button.stop',
      'button[aria-label*="Stop" i]',
      'button[aria-label*="Hentikan" i]',
      'button[aria-label*="Berhenti" i]',
    ],
    userBlock: 'user-query, .user-query-text, .query-text, .query-content',
  };

  let turn = null;
  let draft = null;
  let sending = false;
  let paused = false;
  let pauseGeneration = 0;
  let previousBatch = new Set();
  try {
    chrome.storage?.local?.get?.({ paused: false })?.then?.((s) => {
      if (s?.paused) {
        paused = true;
        pauseGeneration++;
        turn = null;
        draft = null;
      }
    }, () => {});
  } catch {
    /* abaikan pada lingkungan mock tanpa storage.local */
  }
  chrome.storage?.onChanged.addListener((updates, area) => {
    if (area !== 'local' || !updates.paused) return;
    paused = updates.paused.newValue;
    if (paused) {
      pauseGeneration++;
      turn = null;
      draft = null;
    }
  });
  let lastScan = 0;
  let timer = null;
  const seenQ = new WeakSet();
  const seenR = new WeakSet();
  let lastPath = location.pathname;
  let baselineUntil = Date.now() + 2500;

  function absorb() {
    let added = 0;
    const add = (set, n) => { if (!set.has(n)) { set.add(n); added++; } };
    document.querySelectorAll(SELECTORS.userBlock).forEach(q => add(seenQ, q));
    for (const s of SELECTORS.containers) document.querySelectorAll(s).forEach(r => add(seenR, r));
    return added;
  }

  function finish(active) {
    if (turn === active) turn = null;
    const q = latestQuery(); const r = latestResponse();
    if (q) seenQ.add(q);
    if (r) seenR.add(r);
  }

  // Cadangan tanpa klik: balasan baru setelah pesan baru dari pengguna tetap dibaca.
  function implicitTurn() {
    if (turn || paused || sending) return;
    const now = Date.now();
    if (location.pathname !== lastPath) {
      if (!firstChatRoute(lastPath, location.pathname)) baselineUntil = now + 2500;
      lastPath = location.pathname;
    }
    if (now < baselineUntil) {
      if (absorb()) baselineUntil = Math.max(baselineUntil, now + 2000);
      return;
    }
    const user = latestQuery(); const root = latestResponse();
    if (!user || !root || seenQ.has(user) || seenR.has(root)) return;
    if (!(user.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    if (/^\s*(You said\s*)?(HASIL|GAGAL)\b/i.test(user.textContent || '')) { seenQ.add(user); return; }
    beginTurn(false, null);
    if (turn) turn.user = user;
  }

  // Cadangan jika Gemini mengganti nama elemen balasan: ambil blok kode gemini-pc
  // terakhir di luar pesan pengguna dan kotak chat.
  function fallbackResponse() {
    const blocks = Array.from(document.querySelectorAll(SELECTORS.code.join(', ')));
    for (let i = blocks.length - 1; i >= 0; i--) {
      const el = blocks[i];
      if (el.closest(SELECTORS.userBlock) || el.closest('rich-textarea, [contenteditable=\"true\"], textarea')) continue;
      if (!P.parseBlock(el.textContent || '')) continue;
      return el.closest('code-block, pre')?.parentElement || el.parentElement;
    }
    return null;
  }

  function latestResponse() {
    for (const selector of SELECTORS.containers) {
      const nodes = document.querySelectorAll(selector);
      if (nodes.length) return nodes[nodes.length - 1];
    }
    return fallbackResponse();
  }

  function latestQuery() {
    const queries = document.querySelectorAll(SELECTORS.userBlock);
    return queries[queries.length - 1] || null;
  }

  // Gemini menyertakan label aksesibilitas "You said" dan cuplikan ganda
  // dalam textContent. Hanya baris pesan merupakan teks yang dikirim.
  function queryMatches(query, text) {
    const lines = query.querySelectorAll('.query-text-line');
    const raw = lines.length ? Array.from(lines, line => line.textContent).join('\n') : (query.textContent || '').replace(/^\s*You said\s*/i, '');
    const got = P.normalizeText(raw);
    const needle = P.normalizeText(text);
    if (!needle || !got) return false;
    if (got === needle) return true;
    if (needle.length > 150) {
      const k = Math.min(120, needle.length);
      return got.startsWith(needle.slice(0, k));
    }
    return false;
  }

  // Membuka riwayat atau menyuntik ulang adapter tidak boleh menjalankan kode lama.
  function beginTurn(followUp = false, previous = latestResponse()) {
    if (paused) return;
    draft = null;
    if (!followUp) previousBatch.clear();
    turn = { previous, previousUser: latestQuery(), chat: location.pathname, id: crypto.randomUUID(), busy: false };
  }

  // Cadangan jika aplikasi menangani submit sebelum click/Enter mencapai dokumen.
  // Draf hanya hidup di tab ini, tidak pernah disimpan atau dikirim ke bridge.
  window.addEventListener('input', e => {
    if (!e.isTrusted || paused || sending) return;
    const box = composer();
    if (!box?.contains(e.target)) return;
    const text = boxText(box);
    if (text.trim()) {
      draft = { text, user: latestQuery(), previous: latestResponse(), chat: location.pathname, expires: Date.now() + 60000 };
    } else if (draft) {
      draft.expires = Math.min(draft.expires, Date.now() + 5000);
    }
  }, true);

  function firstChatRoute(from, to) {
    return /(?:\/app|\/gem\/[^/]+)\/?$/.test(from) && to.startsWith(from.replace(/\/$/, '') + '/');
  }

  function recoverTurn() {
    if (!draft || paused || sending) return;
    const createdChat = firstChatRoute(draft.chat, location.pathname) && streaming();
    if (Date.now() > draft.expires || (draft.chat !== location.pathname && !createdChat)) {
      draft = null;
      return;
    }
    const user = latestQuery();
    if (!user || user === draft.user || !queryMatches(user, draft.text)) return;
    const box = composer();
    if (box && boxText(box).trim()) return;
    beginTurn(false, draft.previous);
    turn.user = user;
  }

  window.addEventListener('click', e => {
    if (e.isTrusted && e.target.closest(SELECTORS.send.join(',')) && !streaming()) beginTurn();
  }, true);
  window.addEventListener('keydown', e => {
    if (e.isTrusted && e.key === 'Enter' && !e.shiftKey && !e.isComposing &&
        composer()?.contains(e.target) && !streaming()) beginTurn();
  }, true);

  function visible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[aria-hidden="true"], [inert], [hidden]')) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    if (parseFloat(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    for (let cur = el.parentElement; cur && cur !== document.documentElement; cur = cur.parentElement) {
      const ps = getComputedStyle(cur);
      if (ps.display === 'none' || ps.visibility === 'hidden' || ps.visibility === 'collapse') return false;
      if (parseFloat(ps.opacity) === 0) return false;
    }
    return true;
  }

  const NON_COMPOSER_AREAS = 'model-response, user-query, nav, aside, header';
  const NON_SEND_RE = /\b(stop|hentikan|berhenti|feedback|masukan|mic|microphone|mikrofon|voice|suara|live|talk|bicara|canvas|research|tools|alat|upload|attach|lampir|add|tambah|menu|model|expand|perbesar|close|tutup|copy|salin|download|unduh|share|bagikan|edit|ubah)\b/i;

  function isButtonReady(button) {
    if (!button || !visible(button)) return false;
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
    if (button.classList.contains('stop')) return false;
    if (getComputedStyle(button).pointerEvents === 'none') return false;
    const meta = [button.getAttribute('aria-label'), button.getAttribute('mattooltip'), button.getAttribute('title'), button.getAttribute('data-test-id'), button.getAttribute('data-testid')].filter(Boolean).join(' ');
    if (NON_SEND_RE.test(meta)) return false;
    return true;
  }

  function isStopButtonActive(button) {
    if (!button || !visible(button)) return false;
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
    if (getComputedStyle(button).pointerEvents === 'none') return false;
    if (button.closest(NON_COMPOSER_AREAS)) return false;
    return true;
  }

  function composerScope(box) {
    if (!box) return null;
    const form = box.closest('form');
    if (form && form.querySelector('button, [role="button"]')) return form;
    let cur = box.parentElement;
    for (let depth = 0; cur && cur !== document.body && cur !== document.documentElement && depth < 10; depth++) {
      if (cur.querySelector('model-response, user-query')) break;
      if (cur.querySelector('button, [role="button"]')) {
        const r = cur.getBoundingClientRect();
        if (r.height > 0 && r.height < window.innerHeight * 0.9) return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function findSendButton(box = composer(), allowFallback = false) {
    const scope = composerScope(box);
    const root = scope || document;
    for (const sel of SELECTORS.send) {
      for (const el of root.querySelectorAll(sel)) {
        if (!scope && el.closest(NON_COMPOSER_AREAS)) continue;
        if (isButtonReady(el)) return el;
      }
    }
    if (!allowFallback || !scope || !box) return null;
    const boxRect = box.getBoundingClientRect();
    const scopeRect = scope.getBoundingClientRect();
    let best = null;
    let bestScore = -Infinity;
    for (const el of scope.querySelectorAll('button, [role="button"]')) {
      if (box.contains(el) || !isButtonReady(el)) continue;
      if (el.getAttribute('aria-haspopup') || el.hasAttribute('aria-expanded')) continue;
      const txt = (el.textContent || '').trim();
      if (txt.length > 12 || NON_SEND_RE.test(txt)) continue;
      const r = el.getBoundingClientRect();
      if (r.right < scopeRect.left + scopeRect.width * 0.5) continue;
      if (r.bottom < boxRect.top) continue;
      const score = r.right * 2 + r.bottom;
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return best;
  }

  function firstVisible(list) {
    for (const sel of list) {
      for (const el of document.querySelectorAll(sel)) if (visible(el)) return { el, sel };
    }
    return null;
  }

  function findStopButton(box = composer()) {
    const scope = composerScope(box);
    const root = scope || document;
    for (const sel of SELECTORS.stop) {
      for (const el of root.querySelectorAll(sel)) {
        if (isStopButtonActive(el)) return { el, sel };
      }
    }
    return null;
  }

  function streaming() {
    return Boolean(findStopButton());
  }

  function composer() {
    return firstVisible(SELECTORS.composer)?.el || null;
  }

  function probe() {
    const container = firstVisible(SELECTORS.containers);
    const root = latestResponse();
    const box = composer();
    const stopMatch = findStopButton(box);
    return {
      ok: Boolean(container || root) && Boolean(box),
      container: container?.sel || (root ? 'cadangan' : null),
      codeBlocks: document.querySelectorAll(SELECTORS.code.join(',')).length,
      composer: Boolean(box),
      sendButton: Boolean(findSendButton(box, true)),
      streaming: Boolean(stopMatch),
      streamingMatch: stopMatch?.sel || null,
      waitingResponse: Boolean(turn),
      actionCount: root ? candidates(root).length : 0,
    };
  }

  function candidates(root) {
    const found = new Map();
    for (const code of root.querySelectorAll(SELECTORS.code.join(', '))) {
      if (code.closest(SELECTORS.userBlock)) continue;
      const parsed = P.parseBlock(code.textContent || '');
      if (parsed) found.set(parsed.hash, parsed);
    }
    for (const parsed of P.extractFromText(root.textContent || '')) found.set(parsed.hash, parsed);
    return [...found.values()];
  }

  async function scan() {
    recoverTurn();
    implicitTurn();
    const active = turn;
    if (!active || active.busy || streaming() || Date.now() - lastScan < 400) return;
    lastScan = Date.now();
    if (active.chat !== location.pathname) {
      // Gemini memberi URL baru setelah pesan pertama.
      if (!firstChatRoute(active.chat, location.pathname)) {
        finish(active);
        return;
      }
      active.chat = location.pathname;
    }
    const root = latestResponse();
    if (!root || root.closest(SELECTORS.userBlock)) return;
    const user = latestQuery();
    if (user && (user !== active.previousUser || active.user)) {
      if (!(user.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    } else if (root === active.previous || active.user) return;
    const actions = candidates(root).slice(0, P.MAX_BATCH);
    if (!actions.length) return;
    // Jangan ulangi aksi yang disalin Gemini dari pesan hasil.
    if (actions.some(a => previousBatch.has(a.hash))) {
      finish(active);
      return;
    }
    active.busy = true;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'ACTIONS_DETECTED', chat: active.chat,
        actions: actions.map(a => ({ ...a, hash: active.id + ':' + a.hash })),
      });
      if (turn === active && (res?.ok || res?.paused)) finish(active);
    } catch {
      /* coba lagi setelah service worker hidup */
    } finally {
      active.busy = false;
    }
  }

  function boxText(box) {
    return box.tagName === 'TEXTAREA' || box.tagName === 'INPUT' ? box.value : box.textContent;
  }

  function hasBoxDraft(box) {
    return Boolean((boxText(box) || '').replace(/[\s\u200B\uFEFF]+/g, ''));
  }

  function sameChat(chat, currentPath = location.pathname) {
    return currentPath === chat || firstChatRoute(chat, currentPath);
  }

  function hasInserted(box, text) {
    const needle = P.normalizeText(text);
    const got = P.normalizeText(boxText(box));
    if (!needle || !got) return false;
    if (got === needle) return true;
    // Editor Gemini bisa mengubah teks panjang; cukup cocok di awal dan akhir.
    const k = Math.min(120, needle.length);
    return got.length >= needle.length * 0.9 && got.startsWith(needle.slice(0, k)) && got.endsWith(needle.slice(-k));
  }

  function insertText(box, text) {
    box.focus();
    if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') {
      box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return hasInserted(box, text);
    }
    const range = document.createRange();
    range.selectNodeContents(box);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    let ok = false;
    try {
      ok = document.execCommand('insertText', false, text);
    } catch {
      ok = false;
    }
    if (!ok || !hasInserted(box, text)) {
      if (box.classList.contains('ql-editor')) {
        const frag = document.createDocumentFragment();
        for (const line of String(text).split(/\r?\n/)) {
          const p = document.createElement('p');
          if (line) p.textContent = line;
          else p.appendChild(document.createElement('br'));
          frag.appendChild(p);
        }
        box.replaceChildren(frag);
        box.classList.remove('ql-blank');
      } else {
        box.textContent = text;
      }
      box.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, data: text, inputType: 'insertText' }));
      box.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
      box.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    return hasInserted(box, text);
  }

  function clearBox(box) {
    if (box.tagName === 'TEXTAREA' || box.tagName === 'INPUT') {
      box.value = '';
    } else if (box.classList.contains('ql-editor')) {
      box.innerHTML = '<p><br></p>';
      box.classList.add('ql-blank');
    } else {
      box.textContent = '';
    }
    box.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function failure(stage, error) {
    return { ok: false, stage, error };
  }

  async function sendToGemini(text, chat = location.pathname) {
    if (sending) return failure('busy', 'Pengiriman lain masih berlangsung.');
    if (!text?.trim()) return failure('empty', 'Tidak ada teks untuk dikirim.');
    const generation = pauseGeneration;
    const cancelled = () => paused || generation !== pauseGeneration;
    sending = true;
    const changedChat = () => failure('chat', 'Kembali ke percakapan asal untuk mengirim hasil.');
    try {
      let box = null;
      let stillStreaming = false;
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (cancelled()) return failure('paused', 'Gconnect dijeda.');
        if (!sameChat(chat)) return changedChat();
        box = composer();
        stillStreaming = streaming();
        if (box && !stillStreaming) break;
        await sleep(150);
      }
      if (!box) return failure('composer', 'Kotak chat Gemini belum siap.');
      if (stillStreaming) return failure('streaming', 'Gemini masih terdeteksi sedang menulis.');
      const alreadyInserted = hasInserted(box, text);
      if (hasBoxDraft(box) && !alreadyInserted) return failure('busy', 'Draf kamu tetap tersimpan. Kosongkan kotak chat dulu.');
      if (alreadyInserted) {
        box.focus();
        box.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      } else if (!insertText(box, text)) {
        return failure('insert', 'Teks belum masuk secara lengkap.');
      }

      // Editor Gemini mengaktifkan tombol secara asinkron. Tunggu tombol benar-benar
      // terlihat dan aktif (bukan opacity:0 / visibility:hidden / pointer-events:none).
      const readyBy = Date.now() + 6000;
      while (Date.now() < readyBy) {
        await sleep(100);
        if (cancelled() || !sameChat(chat)) {
          if (box.isConnected && hasInserted(box, text)) clearBox(box);
          return cancelled() ? failure('paused', 'Gconnect dijeda.') : changedChat();
        }
        if (composer() !== box || !hasInserted(box, text)) return failure('changed', 'Isi kotak chat berubah.');
        const button = findSendButton(box, true);
        if (streaming() || !button) continue;
        const previous = latestQuery();
        const followUp = text.startsWith('HASIL ');
        const root = latestResponse();
        if (followUp && root) previousBatch = new Set(candidates(root).map(a => a.hash));
        beginTurn(followUp);
        const pendingTurn = turn;
        const submittedAt = Date.now();
        button.click();
        const confirmBy = submittedAt + 8000;
        let clickRetried = false;
        let enterTried = false;
        while (Date.now() < confirmBy) {
          await sleep(100);
          const user = latestQuery();
          if (user && user !== previous && queryMatches(user, text)) return { ok: true };
          if (!sameChat(chat)) { if (turn === pendingTurn) turn = null; return changedChat(); }
          const current = composer();
          if (current && !hasBoxDraft(current) && (streaming() || Date.now() > submittedAt + 700)) return { ok: true };
          const stillWaiting = !streaming() && box.isConnected && hasInserted(box, text) && latestQuery() === previous;
          if (!clickRetried && Date.now() > confirmBy - 6500 && stillWaiting) {
            clickRetried = true;
            const retryBtn = findSendButton(box, true);
            if (retryBtn) {
              if (typeof PointerEvent === 'function') {
                retryBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, view: window }));
              }
              retryBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, view: window }));
              if (typeof PointerEvent === 'function') {
                retryBtn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, view: window }));
              }
              retryBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true, view: window }));
              retryBtn.click();
            }
            const form = box.closest('form');
            if (form?.requestSubmit) { try { form.requestSubmit(); } catch {} }
          } else if (!enterTried && Date.now() > confirmBy - 5000 && stillWaiting) {
            enterTried = true;
            box.focus();
            for (const type of ['keydown', 'keypress', 'keyup']) {
              box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true }));
            }
          }
        }
        if (turn === pendingTurn) turn = null;
        return failure('submit', 'Pengiriman belum terkonfirmasi. Cek chat sebelum mengulang.');
      }
      return failure('button', 'Tombol Kirim belum siap. Periksa teks di kotak chat.');
    } finally {
      sending = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg?.type === 'SEND_TO_GEMINI') {
      sendToGemini(msg.text, msg.chat).then(respond, e => respond(failure('submit', e.message)));
      return true;
    }
    if (msg?.type === 'PING_ADAPTER') {
      respond(probe());
      return false;
    }
    return false;
  });

  const rescan = () => {
    recoverTurn();
    clearTimeout(timer);
    timer = setTimeout(scan, 700);
  };

  new MutationObserver(rescan).observe(document.body, { childList: true, subtree: true });
  setInterval(() => {
    if (!streaming()) scan();
  }, 3000);

  rescan();
  chrome.runtime.sendMessage({ type: 'ADAPTER_STATUS', status: probe() }).catch(() => {});
  setInterval(() => {
    chrome.runtime.sendMessage({ type: 'ADAPTER_STATUS', status: probe() }).catch(() => {});
  }, 10000);
})();
