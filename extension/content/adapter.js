// Lapisan DOM: menemukan blok aksi di balasan Gemini dan mengirim hasil balik.
(() => {
  const P = globalThis.Gconnect;
  if (!P) return;

  const SELECTORS = {
    containers: [
      'model-response',
      '.model-response-text',
      '[data-message-author-role="model"]',
      '.response-container-content',
    ],
    code: ['pre code', 'code-block code', 'pre'],
    composer: [
      'rich-textarea div[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'textarea',
    ],
    send: [
      'button[data-test-id="send-button"]',
      'button.send-button',
      'button[aria-label*="Send"]',
      'button[aria-label*="Kirim"]',
      'button[mattooltip*="Send"]',
      'button[mattooltip*="Kirim"]',
    ],
    stop: [
      'button[data-test-id="stop-button"]',
      'button[aria-label*="Stop"]',
      'button[aria-label*="Hentikan"]',
    ],
    userBlock: 'user-query, .user-query-text, .query-text, .query-content',
  };

  const SEEN_KEY = 'gconnect:seen';
  const seen = new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) || '[]'));
  const inFlight = new Set();
  let lastScan = 0;
  let timer = null;

  function markSeen(hash) {
    if (seen.has(hash)) return false;
    seen.add(hash);
    const arr = Array.from(seen).slice(-300);
    sessionStorage.setItem(SEEN_KEY, JSON.stringify(arr));
    return true;
  }

  function visible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function firstVisible(list) {
    for (const sel of list) {
      for (const el of document.querySelectorAll(sel)) if (visible(el)) return { el, sel };
    }
    return null;
  }

  function streaming() {
    return Boolean(firstVisible(SELECTORS.stop));
  }

  function composer() {
    return firstVisible(SELECTORS.composer)?.el || null;
  }

  function probe() {
    const container = firstVisible(SELECTORS.containers);
    return {
      ok: Boolean(container) && Boolean(composer()),
      container: container?.sel || null,
      codeBlocks: document.querySelectorAll(SELECTORS.code.join(',')).length,
      composer: Boolean(composer()),
      sendButton: Boolean(firstVisible(SELECTORS.send)),
      streaming: streaming(),
    };
  }

  function candidates() {
    const found = [];
    const hashes = new Set();
    const roots = [];
    for (const sel of SELECTORS.containers) {
      const nodes = document.querySelectorAll(sel);
      if (nodes.length) roots.push(...nodes);
    }
    if (!roots.length) roots.push(document.body);

    const add = (parsed) => {
      if (hashes.has(parsed.hash)) return;
      hashes.add(parsed.hash);
      found.push(parsed);
    };
    const seenNodes = new Set();
    for (const root of roots) {
      if (seenNodes.has(root)) continue;
      seenNodes.add(root);

      for (const code of root.querySelectorAll(SELECTORS.code.join(', '))) {
        if (code.closest(SELECTORS.userBlock)) continue;
        const parsed = P.parseBlock(code.textContent || '');
        if (parsed) add(parsed);
      }

      // Fallback: fence yang tidak ter-render sebagai <code>.
      for (const parsed of P.extractFromText(root.textContent || '')) add(parsed);
    }
    return found;
  }

  async function scan() {
    if (streaming()) return;
    const now = Date.now();
    if (now - lastScan < 400) return;
    lastScan = now;

    const fresh = candidates().filter((a) => !seen.has(a.hash) && !inFlight.has(a.hash));
    if (!fresh.length) return;
    const batch = fresh.slice(0, P.MAX_BATCH);
    for (const a of batch) inFlight.add(a.hash);
    try {
      const res = await chrome.runtime.sendMessage({ type: 'ACTIONS_DETECTED', actions: batch });
      // Tandai seen hanya bila background menerima (baru, duplikat, atau menunggu izin).
      // Saat paused/retry/gagal, hash tidak ditandai supaya scan berikutnya mengirim ulang.
      if (res && res.ok) for (const a of batch) markSeen(a.hash);
    } catch {
      /* service worker sedang mati: coba lagi di scan berikutnya */
    } finally {
      for (const a of batch) inFlight.delete(a.hash);
    }
  }

  function boxText(box) {
    return box.tagName === 'TEXTAREA' || box.tagName === 'INPUT' ? box.value : box.textContent;
  }

  function hasInserted(box, text) {
    const needle = P.normalizeText(text).slice(0, 30);
    return Boolean(needle) && P.normalizeText(boxText(box)).includes(needle);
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
      box.textContent = text;
      box.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    }
    return hasInserted(box, text);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitForEmpty(box, tries = 20) {
    for (let i = 0; i < tries; i++) {
      await sleep(100);
      const val = box.tagName === 'TEXTAREA' ? box.value : box.textContent;
      if (!val.trim()) return true;
    }
    return false;
  }

  function clickSend() {
    const btn = firstVisible(SELECTORS.send);
    if (btn && btn.el.getAttribute('aria-disabled') !== 'true' && !btn.el.disabled) {
      btn.el.click();
      return true;
    }
    const box = composer();
    if (!box) return false;
    for (const type of ['keydown', 'keypress', 'keyup']) {
      box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
    return true;
  }

  async function sendToGemini(text) {
    const box = composer();
    if (!box) return { ok: false, stage: 'composer', error: 'Kotak chat Gemini tidak ditemukan.' };

    const current = box.tagName === 'TEXTAREA' ? box.value : box.textContent;
    if (current.trim()) {
      return { ok: false, stage: 'busy', error: 'Kotak chat sedang terisi. Kosongkan lalu kirim ulang.' };
    }

    if (!insertText(box, text)) {
      return { ok: false, stage: 'insert', error: 'Teks gagal dimasukkan ke kotak chat.' };
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      if (!clickSend()) return { ok: false, stage: 'button', error: 'Tombol kirim tidak ditemukan.' };
      if (await waitForEmpty(box, 15)) return { ok: true };
    }
    return { ok: false, stage: 'submit', error: 'Teks masuk tapi tidak terkirim. Coba Kirim Ulang.' };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg?.type === 'SEND_TO_GEMINI') {
      sendToGemini(msg.text).then(respond);
      return true;
    }
    if (msg?.type === 'PING_ADAPTER') {
      respond(probe());
      return false;
    }
    return false;
  });

  const rescan = () => {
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
