// Muat MV3 sungguhan di profil Chromium sementara, halaman Gemini tetap tiruan.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { createBridgeServer } from '../../bridge/server.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.argv[2] || 'playwright-core');
const dir = fileURLToPath(new URL('../', import.meta.url));
const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, executablePath: process.argv[3],
  args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir],
});
const bridge = await createBridgeServer();
try {
  const port = await bridge.listen(0);
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 8000 });
  const id = new URL(worker.url()).host;
  const tab = ctx.pages()[0];
  await tab.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `
    <main></main><textarea></textarea><button data-test-id="send-button">Kirim</button>
    <script>
      const box = document.querySelector('textarea');
      document.querySelector('button').onclick = () => {
        const q = document.createElement('user-query');
        q.textContent = box.value;
        document.querySelector('main').append(q);
        box.value = '';
        if (q.textContent.startsWith('HASIL')) return;
        const m = document.createElement('model-response');
        m.innerHTML = '<pre><code></code></pre>';
        m.querySelector('code').textContent = JSON.stringify({
          aksi:'jalankan_perintah',data:{perintah:'Write-Output GCONNECT_OK'}
        });
        document.querySelector('main').append(m);
      };
    </script>` }));
  await tab.goto('https://gemini.google.com/app/test');
  const panel = await ctx.newPage();
  const errors = [];
  panel.on('pageerror', e => errors.push(e.message));
  await panel.setViewportSize({width:360, height:800});
  await panel.goto('chrome-extension://' + id + '/panel/panel.html');
  panel.setDefaultTimeout(7000);
  await worker.evaluate(settings => chrome.storage.local.set(settings), {token:bridge.token,port});
  await tab.bringToFront();
  await panel.evaluate(() => document.querySelector('[value="full"]').click());
  await panel.locator('#full-banner').waitFor();
  assert.equal(await panel.locator('[data-allow]').first().isDisabled(), true);
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.argv[4]) {
    const end = await panel.locator('#access-title').evaluate(el => el.parentElement.getBoundingClientRect().bottom);
    await panel.screenshot({ path:process.argv[4], clip:{ x:0, y:0, width:360, height:Math.min(end,800) } });
  }
  console.log('PASS  ekstensi MV3 aktif, mode penuh dipilih melalui panel');
  await tab.locator('textarea').fill('Uji lokal');
  await tab.getByRole('button').click();
  await panel.locator('#result-box').waitFor({timeout:12000});
  const result = await tab.locator('user-query').allTextContents();
  assert.equal(result.length, 2);
  assert.match(result[1], /^HASIL jalankan_perintah:[\s\S]*GCONNECT_OK/);
  assert.match(await panel.locator('#send-note').textContent(), /Terkirim/);
  assert.equal(await panel.locator('#resend').isVisible(), false);
  assert.equal(await panel.locator('#pending-box').isVisible(), false);
  console.log('PASS  balasan tiruan -> ekstensi -> bridge -> PowerShell -> satu pesan hasil');
  // Tiru struktur Gemini yang teramati, termasuk label pembaca layar dan
  // perubahan URL antara halaman awal dan balasan pertama.
  const effectCraft = 'C:\\Program Files\\ArtCraft\\EffectCraft';
  const installed = existsSync(effectCraft);
  await tab.goto('https://gemini.google.com/app');
  await tab.evaluate(lokasi => {
    document.querySelector('main').replaceChildren();
    document.querySelector('button').remove();
    document.querySelector('textarea').outerHTML =
      '<rich-textarea><div role="textbox" class="ql-editor" contenteditable="true" style="height:70px"></div></rich-textarea><button aria-label="Send message">Send</button>';
    const box = document.querySelector('.ql-editor');
    const button = document.querySelector('button');
    button.onclick = () => {
      const q = document.createElement('user-query');
      q.innerHTML = '<div class="query-content"><div class="query-text"><h5 class="cdk-visually-hidden">You said…</h5><p class="query-text-line"></p></div></div>';
      q.querySelector('p').textContent = box.innerText;
      box.textContent = '';
      document.querySelector('main').append(q);
      if (q.querySelector('p').textContent.startsWith('HASIL')) return;
      button.ariaLabel = 'Stop response';
      history.replaceState(null, '', '/app/fixture');
      setTimeout(() => {
        const m = document.createElement('model-response');
        m.innerHTML = '<message-content><code-block>gemini-pc<pre><code class="code-container"></code></pre></code-block></message-content>';
        m.querySelector('code').textContent = JSON.stringify({aksi:'lihat_folder',ringkasan:'Gconnect QA folder',data:{lokasi}},null,2);
        document.querySelector('main').append(m);
        setTimeout(() => { button.ariaLabel = 'Send message'; }, 900);
      }, 150);
    };
  }, installed ? effectCraft : dir);
  await tab.locator('.ql-editor').fill('Uji daftar folder');
  await tab.evaluate(() => document.querySelector('button').click());
  await tab.locator('user-query').nth(1).waitFor({timeout:9000});
  await panel.locator('#result').filter({hasText:'HASIL lihat_folder:'}).waitFor();
  const folderMessages = await tab.locator('.query-text-line').allTextContents();
  assert.equal(folderMessages.length, 2);
  assert.match(folderMessages[1], /^HASIL lihat_folder:/);
  assert.match(folderMessages[1], installed ? /effectcraft-cli\.exe/i : /manifest\.json/);
  assert.match(await panel.locator('#send-note').textContent(), /Terkirim/);
  const version = await worker.evaluate(() => chrome.runtime.getManifest().version);
  assert.equal(await panel.locator('#version').textContent(), 'Ekstensi v' + version);
  console.log('PASS  submit tanpa klik tepercaya, chat baru, daftar folder dan satu hasil otomatis', installed ? '(EffectCraft)' : '(extension)');
  await panel.evaluate(() => document.querySelector('#pause').click());
  await panel.locator('#paused-banner').waitFor();
  assert.equal(await panel.locator('[value="ask"]').isChecked(), true);
  assert.deepEqual(errors, []);
  console.log('PASS  tombol Jeda mencabut mode penuh, panel tanpa pengecualian JS');
} finally {
  await ctx.close();
  await bridge.close();
}
