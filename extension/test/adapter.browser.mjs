// Chromium lokal, DOM tiruan. Tidak membuka akun atau mengirim data ke Google.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.argv[2] || 'playwright-core');
const browser = await chromium.launch({ headless: true, executablePath: process.argv[3] });
try {
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `
    <main></main><rich-textarea><div contenteditable="true"></div></rich-textarea>
    <button data-test-id="send-button" disabled>Kirim</button>
    <style>div {height:100px}</style>` }));
  await page.goto('https://gemini.google.com/app/test');
  await page.evaluate(() => {
    const box = document.querySelector('div');
    const button = document.querySelector('button');
    window.sent = [];
    window.actions = [];
    window.chrome = { storage: {onChanged: {addListener(fn) {window.storageChanged = fn;}}}, runtime: {
      onMessage: { addListener(fn) { window.receive = fn; } },
      async sendMessage(msg) {
        if (msg.type === 'ACTIONS_DETECTED') window.actions.push(msg.actions);
        return { ok: true };
      },
    } };
    window.send = (text, chat = location.pathname) => new Promise(resolve =>
      window.receive({type:'SEND_TO_GEMINI', text, chat}, {}, resolve));
    window.reply = (aksi) => {
      const el = document.createElement('model-response');
      el.innerHTML = '<pre><code></code></pre>';
      el.querySelector('code').textContent = JSON.stringify({aksi, data:{}});
      document.querySelector('main').append(el);
    };
    window.reply('baca_file');
    box.oninput = () => setTimeout(() => { button.disabled = false; }, 450);
    button.onclick = () => {
      const q = document.createElement('user-query');
      const content = box.innerText;
      q.innerHTML = '<div class="query-content"><div class="query-text"><h5 class="cdk-visually-hidden screen-reader-user-query-label">You said Preview…</h5></div></div>';
      for (const line of content.split('\n')) {
        const p = document.createElement('p');
        p.className = 'query-text-line';
        p.textContent = line;
        q.querySelector('.query-text').append(p);
      }
      window.sent.push(content);
      document.querySelector('main').append(q);
      button.disabled = true;
      box.textContent = '';
    };
  });
  for (const file of ['protocol.js', 'adapter.js']) {
    await page.addScriptTag({path:fileURLToPath(new URL('../content/' + file, import.meta.url))});
  }
  await page.waitForTimeout(1050);
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  console.log('PASS  riwayat lama tidak dijalankan');
  const box = page.locator('[contenteditable=true]');
  await box.fill('Cek folder');
  // Laman memproses pengiriman sendiri, tanpa click tepercaya pada tombol lama.
  await page.waitForFunction(() => !document.querySelector('button').disabled);
  await page.evaluate(() => document.querySelector('button').click());
  assert.equal(await page.locator('user-query').count(), 1);
  await page.evaluate(() => window.reply('lihat_folder'));
  await page.waitForTimeout(1400);
  assert.deepEqual(await page.evaluate(() => window.actions.flat().map(a => a.aksi)), ['lihat_folder']);
  console.log('PASS  balasan baru diproses walau klik Kirim terlewat');
  const result = 'HASIL lihat_folder:\ncontoh satu\ncontoh dua';
  const sent = await page.evaluate(text => {
    const stop = document.createElement('button');
    stop.setAttribute('data-test-id','stop-button');
    document.body.append(stop);
    setTimeout(() => stop.remove(), 500);
    return Promise.all([window.send(text), window.send(text)]);
  }, result);
  assert.equal(sent.filter(r => r.ok).length, 1);
  assert.deepEqual(await page.evaluate(() => window.sent), ['Cek folder',result]);
  console.log('PASS  label You said diabaikan, kirim tepat sekali, isi utuh');
  await page.evaluate(() => window.reply('lihat_folder'));
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(() => window.actions.length), 1);
  console.log('PASS  salinan aksi dari pesan hasil tidak memicu loop');
  await box.fill('Draf Bima');
  const draft = await page.evaluate(t => window.send(t), result);
  assert.equal(draft.ok, false);
  assert.equal(await box.innerText(), 'Draf Bima');
  console.log('PASS  draf pengguna tetap utuh');
  await box.fill('');
  const wrong = await page.evaluate(t => window.send(t, '/app/lain'), result);
  assert.equal(wrong.ok, false);
  assert.equal(await box.textContent(), '');
  console.log('PASS  hasil tidak masuk ke percakapan lain');
  const paused = await page.evaluate(t => {
    document.querySelector('button').disabled = true;
    setTimeout(() => window.storageChanged({paused:{newValue:true}}, 'local'), 50);
    return window.send(t);
  }, result);
  assert.equal(paused.stage, 'paused');
  assert.equal(await box.textContent(), '');
  await page.evaluate(() => window.storageChanged({paused:{newValue:false}}, 'local'));
  console.log('PASS  Jeda saat menunggu tombol menghentikan pengiriman');
  const changed = await page.evaluate(t => {
    setTimeout(() => history.pushState(null, '', '/app/baru'), 100);
    document.querySelector('button').disabled = true;
    return window.send(t);
  }, result);
  assert.equal(changed.ok, false);
  assert.equal(await box.textContent(), '');
  assert.equal(await page.evaluate(() => window.sent.length), 2);
  console.log('PASS  pindah chat saat menunggu membatalkan pengiriman');
  await box.fill('Pesan yang belum dikirim');
  await page.evaluate(() => {
    history.pushState(null, '', '/app/riwayat');
    window.reply('tulis_file');
  });
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(() => window.actions.length), 1);
  console.log('PASS  membuka riwayat saat ada draf tidak menjalankan perintah');
  await box.fill('Periksa berkas');
  await page.evaluate(() => {
    document.querySelector('[contenteditable=true]').onkeydown = e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        document.querySelector('button').click();
        window.reply('baca_file');
      }
    };
  });
  await page.waitForFunction(() => !document.querySelector('button').disabled);
  await box.press('Enter');
  await page.waitForFunction(() => window.actions.length === 2, null, {timeout:5000});
  assert.equal(await page.evaluate(() => window.actions[1][0].aksi), 'baca_file');
  console.log('PASS  Enter tetap bekerja ketika laman menghentikan propagasi');
  // Simulasi tombol opacity:0 / pointer-events:none lalu aktif, serta retry klik pertama yang diabaikan
  const retryRes = await page.evaluate(t => {
    const btn = document.querySelector('button');
    const origClick = btn.onclick;
    let clicks = 0;
    btn.style.opacity = '0';
    btn.style.pointerEvents = 'none';
    btn.disabled = false;
    setTimeout(() => { btn.style.opacity = '1'; btn.style.pointerEvents = 'auto'; }, 300);
    btn.onclick = () => {
      clicks++;
      if (clicks === 1) return; // klik pertama diabaikan Angular
      origClick();
    };
    return window.send(t).then(r => ({ r, clicks }));
  }, 'HASIL baca_file:\nretry ok');
  assert.equal(retryRes.r.ok, true);
  assert.equal(retryRes.clicks, 2);
  console.log('PASS  tunggu opacity/pointer-events & retry klik jika klik pertama terlewat');
  // Simulasi chat baru /app -> /app/baru saat menunggu pengiriman + ZWSP di kotak kosong
  const newChatRes = await page.evaluate(t => {
    const boxEl = document.querySelector('[contenteditable=true]');
    boxEl.textContent = '\u200B';
    history.pushState(null, '', '/app');
    setTimeout(() => history.pushState(null, '', '/app/chat-baru-123'), 80);
    return window.send(t, '/app');
  }, 'HASIL lihat_folder:\nchat baru ok');
  assert.equal(newChatRes.ok, true);
  console.log('PASS  transisi /app -> /app/<id> dan ZWSP tidak membatalkan auto-submit');
  // Simulasi UI Gemini baru (Neon): tombol global "Send feedback" harus diabaikan,
  // tombol submit kanan-bawah di dalam kontainer composer yang diklik.
  const neonRes = await page.evaluate(t => {
    document.querySelector('rich-textarea').remove();
    document.querySelector('button').remove();
    const feedback = document.createElement('button');
    feedback.setAttribute('aria-label', 'Send feedback');
    feedback.textContent = 'Feedback';
    let feedbackClicked = 0;
    feedback.onclick = () => { feedbackClicked++; };
    document.body.prepend(feedback);
    const card = document.createElement('div');
    card.style.cssText = 'position:relative;width:600px;padding:12px;';
    card.innerHTML = '<div role="textbox" contenteditable="true" style="height:80px;width:100%"></div>' +
      '<div style="display:flex;justify-content:space-between;margin-top:8px;">' +
      '<button aria-label="Add">+</button>' +
      '<div style="display:flex;gap:8px;">' +
      '<button aria-haspopup="menu">Neon</button>' +
      '<button aria-label="Use microphone">Mic</button>' +
      '<button aria-label="Submit" style="width:36px;height:36px">↑</button>' +
      '</div></div>';
    document.body.append(card);
    const boxEl = card.querySelector('[contenteditable="true"]');
    const submitBtn = card.querySelector('button[aria-label="Submit"]');
    let submitClicked = 0;
    submitBtn.onclick = () => {
      submitClicked++;
      boxEl.textContent = '';
    };
    return window.send(t).then(r => ({ r, feedbackClicked, submitClicked }));
  }, 'HASIL lihat_folder:\nneon ui ok');
  assert.equal(neonRes.r.ok, true);
  assert.equal(neonRes.feedbackClicked, 0);
  assert.equal(neonRes.submitClicked, 1);
  console.log('PASS  UI baru: abaikan Send feedback global & klik tombol Submit di composer');

  // --- Bug Hunt Simulator Regression Tests (BUG-01, BUG-02, BUG-03, BUG-04) ---
  // BUG-01a & BUG-01b: Stop button outside composer OR hidden-ancestor/disabled inside composer must NOT trigger streaming=true
  const stopAudit = await page.evaluate(() => {
    const aside = document.createElement('aside');
    aside.innerHTML = '<button aria-label="Stop audio preview" style="width:32px;height:32px">Stop</button>';
    document.body.prepend(aside);
    const card = document.querySelector('[role="textbox"]').parentElement;
    const ghostWrap = document.createElement('div');
    ghostWrap.style.cssText = 'opacity:0;pointer-events:none;';
    ghostWrap.innerHTML = '<button aria-label="Stop response" style="width:36px;height:36px">Stop</button>';
    const disabledStop = document.createElement('button');
    disabledStop.setAttribute('aria-label', 'Hentikan respons');
    disabledStop.disabled = true;
    disabledStop.style.cssText = 'width:36px;height:36px';
    card.append(ghostWrap, disabledStop);
    const probe = () => new Promise(resolve => window.receive({ type: 'PING_ADAPTER' }, {}, resolve));
    return probe().then(st => {
      aside.remove();
      ghostWrap.remove();
      disabledStop.remove();
      return st;
    });
  });
  assert.equal(stopAudit.streaming, false, 'BUG-01: stop button di luar composer / ancestor opacity:0 / disabled memicu streaming=true');
  console.log('PASS  BUG-01: stop di luar composer / tersembunyi / disabled tidak memicu streaming=true');

  // BUG-02: Kirim ulang ketika teks hasil yang sama masih tertinggal di kotak chat tidak boleh gagal sebagai draf pengguna
  const retryOwnText = await page.evaluate(t => {
    const boxEl = document.querySelector('[contenteditable="true"]');
    boxEl.textContent = t;
    return window.send(t);
  }, 'HASIL lihat_folder:\nretry teks tertinggal');
  assert.equal(retryOwnText.ok, true, `BUG-02: Kirim ulang gagal karena teks sendiri dikira draf: ${JSON.stringify(retryOwnText)}`);
  console.log('PASS  BUG-02: Kirim ulang teks sendiri yang tertinggal di kotak chat berhasil');

  // BUG-04: Global button[type="submit"] di luar composer tidak boleh dikira Tombol kirim saat composer hanya menampilkan Mic
  const globalSubmitAudit = await page.evaluate(() => {
    const header = document.createElement('header');
    header.innerHTML = '<button type="submit" style="width:40px;height:40px">Search</button>';
    document.body.prepend(header);
    const submitBtn = document.querySelector('button[aria-label="Submit"]');
    submitBtn.style.display = 'none';
    const probe = () => new Promise(resolve => window.receive({ type: 'PING_ADAPTER' }, {}, resolve));
    return probe().then(st => {
      header.remove();
      submitBtn.style.display = '';
      return st;
    });
  });
  assert.equal(globalSubmitAudit.sendButton, false, 'BUG-04: button[type="submit"] global di luar composer dikira Tombol kirim');
  console.log('PASS  BUG-04: tombol submit global di luar composer tidak dikira Tombol kirim');
} finally {
  await browser.close();
}
