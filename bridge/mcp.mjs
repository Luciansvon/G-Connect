// Klien MCP stdio minimal: JSON-RPC 2.0, satu objek JSON per baris.
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = path.join(DIR, 'mcp-servers.json');
const TIMEOUT_MS = 60_000;

const activeClients = new Set();

// shell:true di Windows menggabungkan command+args tanpa kutip, jadi path berspasi pecah.
// shortcut: hanya kutip ganda sederhana; arg dengan tanda kutip ganda literal belum didukung.
export function buildWindowsSpawnLine(command, args = []) {
  const q = (s) => {
    const str = String(s);
    return /^[A-Za-z0-9_./:\\-]+$/.test(str) ? str : `"${str.replace(/"/g, '\\"')}"`;
  };
  return [command, ...args].map(q).join(' ');
}

export function closeAll() {
  for (const client of [...activeClients]) client.close();
}

class McpClient {
  constructor(config) {
    this.config = config;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';
    this.closed = false;
    this.child = null;
  }

  async start() {
    const isWin = process.platform === 'win32';
    const opts = {
      cwd: this.config.cwd || undefined,
      env: { ...process.env, ...(this.config.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // Di Windows, shell:true membuat "npx"/"node" teresolvi lewat PATH (.cmd/.exe).
      shell: isWin,
    };
    this.child = isWin
      ? spawn(buildWindowsSpawnLine(this.config.command, this.config.args || []), [], opts)
      : spawn(this.config.command, this.config.args || [], opts);
    activeClients.add(this);
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let i;
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, i).trim();
        this.buffer = this.buffer.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        p.resolve(msg);
      }
    });
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-4000);
    });
    this.child.on('error', (err) => this.failAll(err));
    this.child.on('exit', (code) => {
      this.failAll(new Error(`proses MCP keluar (code ${code}): ${this.stderr.trim()}`));
    });
  }

  failAll(err) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  write(obj) {
    if (this.closed || !this.child?.stdin) return;
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  request(method, params = {}) {
    if (this.closed || !this.child?.stdin) {
      return Promise.reject(new Error('klien MCP sudah ditutup'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout ${TIMEOUT_MS / 1000} detik: ${method}`));
        this.close();
      }, TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (err) => {
        if (!err) return;
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  notify(method, params = {}) {
    this.write({ jsonrpc: '2.0', method, params });
  }

  async initialize() {
    const res = await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'gconnect-bridge', version: '0.5.0' },
    });
    if (res.error) throw new Error(res.error.message || 'initialize gagal');
    this.notify('notifications/initialized', {});
    return res;
  }

  async listTools() {
    const res = await this.request('tools/list', {});
    if (res.error) throw new Error(res.error.message || 'tools/list gagal');
    return (res.result?.tools || []).map((t) => ({ name: t.name, description: t.description || '' }));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    activeClients.delete(this);
    this.failAll(new Error('klien MCP ditutup'));
    try { this.child?.stdin.end(); } catch { /* sudah tertutup */ }
    try { this.child?.kill(); } catch { /* sudah mati */ }
  }
}

async function readConfig() {
  let raw;
  try {
    raw = await fs.readFile(CONFIG_FILE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {}; // Tidak ada config = tidak ada server.
    throw new Error(`gagal membaca mcp-servers.json: ${e.message}`);
  }
  let obj;
  try { obj = JSON.parse(raw); } catch (e) { throw new Error(`mcp-servers.json invalid: ${e.message}`); }
  return obj?.mcpServers && typeof obj.mcpServers === 'object' ? obj.mcpServers : {};
}

let cache = null;
const publicServer = (s) => ({ name: s.name, enabled: s.enabled, tools: s.tools });

export async function reloadServers() {
  const cfg = await readConfig();
  const out = [];
  for (const [name, config] of Object.entries(cfg)) {
    if (!config || typeof config !== 'object') continue;
    if (config.enabled === false) {
      out.push({ name, enabled: false, tools: [], error: null });
      continue;
    }
    const client = new McpClient(config);
    let tools = [];
    let error = null;
    try {
      await client.start();
      await client.initialize();
      tools = await client.listTools();
    } catch (e) {
      error = e.message;
    } finally {
      client.close();
    }
    out.push({ name, enabled: true, tools, error });
  }
  cache = out;
  return out.map(publicServer); // error tidak bocor ke kontrak HTTP
}

export async function listServers() {
  if (!cache) return reloadServers();
  return cache.map(publicServer);
}

export async function executeTool({ server, tool, arguments: args } = {}) {
  if (!server || !tool) throw new Error('server dan tool wajib diisi');
  const cfg = await readConfig();
  const config = cfg[server];
  if (!config) throw new Error(`server tidak dikenal: ${server}`);
  if (config.enabled === false) throw new Error(`server ${server} tidak aktif`);

  const client = new McpClient(config);
  try {
    await client.start();
    await client.initialize();
    const res = await client.request('tools/call', { name: tool, arguments: args || {} });
    if (res.error) throw new Error(res.error.message || 'tools/call gagal');
    return { server, tool, result: res.result || {} };
  } finally {
    client.close();
  }
}
