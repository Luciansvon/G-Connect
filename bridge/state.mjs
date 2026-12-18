// Token + history untuk bridge. Semua tulisan dilakukan atomik: .tmp lalu rename.
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DIR = path.dirname(fileURLToPath(import.meta.url));
export const STATE_FILE = path.join(DIR, 'state.json');
export const HISTORY_FILE = path.join(DIR, 'history.json');
const MAX_HISTORY = 200;

async function atomicWrite(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, data, 'utf8');
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await fs.rename(tmp, file); // Di Windows Node mengganti file tujuan yang sudah ada.
      return;
    } catch (e) {
      if ((e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EACCES') && attempt < 3) {
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
        continue;
      }
      await fs.unlink(tmp).catch(() => {});
      throw e;
    }
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    return fallback;
  }
}

let cachedToken = null;

// Semua tulis lewat satu antrean: di Windows dua rename ke file .tmp yang sama balapan (EPERM/ENOENT).
let writeQueue = Promise.resolve();
function serial(fn) {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => {});
  return run;
}

export async function getToken() {
  if (cachedToken) return cachedToken;
  return serial(async () => {
    if (cachedToken) return cachedToken;
    const state = await readJson(STATE_FILE, {});
    if (state && typeof state.token === 'string' && state.token) {
      cachedToken = state.token;
      return cachedToken;
    }
    cachedToken = randomBytes(24).toString('hex');
    await atomicWrite(STATE_FILE, `${JSON.stringify({ token: cachedToken }, null, 2)}\n`);
    return cachedToken;
  });
}

export async function getHistory() {
  const items = await readJson(HISTORY_FILE, []);
  return Array.isArray(items) ? items.slice(0, MAX_HISTORY) : [];
}

export async function addHistory(entry) {
  return serial(async () => {
    const items = await getHistory();
    items.unshift({ waktu: new Date().toISOString(), ...entry });
    await atomicWrite(HISTORY_FILE, `${JSON.stringify(items.slice(0, MAX_HISTORY), null, 2)}\n`);
  });
}
