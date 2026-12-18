// Lima aksi lokal yang dipanggil browser extension lewat bridge.
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
export const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));

const MAX_LIST = 200;
const MAX_READ_BYTES = 1024 * 1024;
const MAX_READ_CHARS = 12000;
const MAX_SHELL_CHARS = 8000;
const PS_OPTS = { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true, cwd: os.homedir() };

export function getSpecialFolders() {
  const home = os.homedir();
  return {
    home,
    '~': home,
    desktop: path.join(home, 'Desktop'),
    documents: path.join(home, 'Documents'),
    dokumen: path.join(home, 'Documents'),
    downloads: path.join(home, 'Downloads'),
    unduhan: path.join(home, 'Downloads'),
    pictures: path.join(home, 'Pictures'),
    gambar: path.join(home, 'Pictures'),
    music: path.join(home, 'Music'),
    musik: path.join(home, 'Music'),
    videos: path.join(home, 'Videos'),
    video: path.join(home, 'Videos'),
  };
}

export function resolvePath(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('lokasi wajib diisi');
  const raw = input.trim();
  const clean = raw.replace(/[\\/]+$/, '');
  const folders = getSpecialFolders();
  if (folders[clean.toLowerCase()]) return path.resolve(folders[clean.toLowerCase()]);
  const m = clean.match(/^([^\\/]+)([\\/].*)?$/);
  if (m && folders[m[1].toLowerCase()]) {
    const rest = (m[2] || '').replace(/^[\\/]+/, '');
    return path.resolve(folders[m[1].toLowerCase()], rest);
  }
  return path.resolve(raw);
}

function inside(target, root) {
  const t = path.resolve(target).toLowerCase();
  const r = path.resolve(root).toLowerCase();
  return t === r || t.startsWith(`${r}${path.sep}`);
}

const BLOCKED_WRITE = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
  'C:\\$Recycle.Bin',
  'C:\\System Volume Information',
  path.join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
  BRIDGE_DIR, // jangan sampai aksi menimpa token/history sendiri
];

function assertWritable(p) {
  if (BLOCKED_WRITE.some((root) => inside(p, root))) throw new Error(`tulis ke ${p} diblokir`);
}

function assertReadable(p) {
  // Seluruh isi folder bridge diblokir, termasuk state.json/history.json/mcp-servers.json.
  if (inside(p, BRIDGE_DIR)) throw new Error(`baca ${p} diblokir (folder bridge bersifat privat)`);
}

// Satu string perintah dikirim sebagai SATU argumen ke powershell.exe, sehingga
// spasi di path tidak memecah argumen. Kutip tunggal di dalam path di-escape jadi ''.
export function buildStartProcessCommand(target) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('target wajib diisi');
  if (/[\r\n]/.test(target)) throw new Error('target mengandung baris baru');
  if (/[;&|`$]/.test(target)) throw new Error('target mengandung karakter terlarang (; & | ` $)');
  return `Start-Process -FilePath '${target.trim().replace(/'/g, "''")}'`;
}

const BLOCKED_COMMAND = [
  [/\bformat\s+[a-z]:/i, 'format disk diblokir'],
  [/\bdiskpart\b/i, 'diskpart diblokir'],
  [/\bbcdedit\b/i, 'bcdedit diblokir'],
  [/\bshutdown\b/i, 'shutdown diblokir'],
  [/\b(del|erase|remove-item|rmdir|rd)\b[\s\S]*\\windows\b/i, 'penghapusan yang menyasar \\windows diblokir'],
];

function checkCommand(perintah) {
  if (typeof perintah !== 'string' || !perintah.trim()) throw new Error('perintah wajib diisi');
  for (const [re, pesan] of BLOCKED_COMMAND) if (re.test(perintah)) throw new Error(pesan);
  if (/\breg\s+delete\b/i.test(perintah) && /\bHKLM\b/i.test(perintah)) throw new Error('reg delete pada HKLM diblokir');
}

const cap = (s, n) => (s.length > n ? `${s.slice(0, n)}\n...[dipotong, total ${s.length} char]` : s);

export async function executeAction(payload = {}) {
  const aksi = payload?.aksi;
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {};

  switch (aksi) {
    case 'lihat_folder': {
      const p = resolvePath(data.lokasi);
      const entries = await fs.readdir(p, { withFileTypes: true });
      const items = await Promise.all(entries.slice(0, MAX_LIST).map(async (e) => {
        if (e.isDirectory()) return `[Folder] ${e.name}`;
        let size = 0;
        try { size = (await fs.stat(path.join(p, e.name))).size; } catch { /* file bisa hilang saat dibaca */ }
        return `[File] ${e.name} (${size} B)`;
      }));
      const ringkasanHasil = [p, ...items, entries.length > MAX_LIST ? `...[dipotong, ${entries.length} item]` : '']
        .filter(Boolean).join('\n');
      return { ringkasanHasil, lokasi: p, jumlah: entries.length, items };
    }

    case 'baca_file': {
      const p = resolvePath(data.lokasi);
      assertReadable(p);
      const st = await fs.stat(p);
      if (!st.isFile()) throw new Error('bukan file');
      if (st.size > MAX_READ_BYTES) throw new Error('file terlalu besar (maks 1 MB)');
      const buf = await fs.readFile(p);
      if (buf.length > MAX_READ_BYTES) throw new Error('file terlalu besar (maks 1 MB)');
      if (buf.includes(0)) throw new Error('file mengandung byte null (bukan teks)');
      const penuh = buf.toString('utf8');
      const isi = penuh.slice(0, MAX_READ_CHARS);
      return { ringkasanHasil: isi, lokasi: p, isi, terpotong: penuh.length > MAX_READ_CHARS };
    }

    case 'tulis_file': {
      const p = resolvePath(data.lokasi);
      assertWritable(p);
      if (typeof data.isi !== 'string') throw new Error('isi wajib berupa string');
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, data.isi, 'utf8');
      return { ringkasanHasil: `OK, ${data.isi.length} char ditulis ke ${p}`, lokasi: p, panjang: data.isi.length };
    }

    case 'buka_aplikasi': {
      const command = buildStartProcessCommand(data.target);
      try {
        await run('powershell.exe', ['-NoProfile', '-Command', command], PS_OPTS);
      } catch (e) {
        throw new Error(`gagal membuka ${data.target}: ${e.message}`);
      }
      return { ringkasanHasil: `OK, membuka ${data.target}`, target: data.target, command };
    }

    case 'jalankan_perintah': {
      checkCommand(data.perintah);
      try {
        const { stdout, stderr } = await run('powershell.exe', ['-NoProfile', '-Command', data.perintah], PS_OPTS);
        const output = cap([stdout, stderr].filter(Boolean).join('\n').trim() || '(tanpa output)', MAX_SHELL_CHARS);
        return { ringkasanHasil: output, output };
      } catch (e) {
        if (e.killed) throw new Error('timeout 30 detik');
        if (e.code === 'ENOBUFS') throw new Error('output melebihi 1 MB');
        const detail = cap([e.stdout, e.stderr].filter(Boolean).join('\n').trim(), MAX_SHELL_CHARS);
        throw new Error(`perintah gagal: ${detail || e.message}`);
      }
    }

    default:
      throw new Error(`aksi tidak dikenal: ${String(aksi)}`);
  }
}
