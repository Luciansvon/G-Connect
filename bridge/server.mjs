// Gconnect v0.5.0 — bridge HTTP lokal (127.0.0.1 saja, tanpa dependency npm).
import { createServer } from 'node:http';
import net from 'node:net';
import { promises as fs } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIR, getToken, getHistory, addHistory } from './state.mjs';
import { executeAction } from './actions.mjs';
import { listServers, reloadServers, executeTool, closeAll } from './mcp.mjs';

const ERROR_LOG = path.join(DIR, 'error.log');
const MAX_BODY = 2 * 1024 * 1024;
const PORTS = [38471, 38472, 38473, 38474, 38475];

function record(line) {
  const s = `${new Date().toISOString()} ${line}\n`;
  process.stdout.write(s);
}

function recordError(where, err) {
  const s = `${new Date().toISOString()} ${where}: ${err?.stack || err}\n`;
  process.stderr.write(s);
  fs.appendFile(ERROR_LOG, s).catch(() => {});
}

// Satu aksi yang gagal tidak boleh mematikan server.
if (!globalThis.__bridgeHandlersInstalled) {
  globalThis.__bridgeHandlersInstalled = true;
  process.on('uncaughtException', (e) => recordError('uncaughtException', e));
  process.on('unhandledRejection', (e) => recordError('unhandledRejection', e));
}

function tokenOk(header, token) {
  if (typeof header !== 'string') return false;
  const got = Buffer.from(header);
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

function originOk(origin) {
  if (!origin || typeof origin !== 'string') return true;
  return /^(chrome-extension|extension):\/\//i.test(origin);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
  }
  if (size > MAX_BODY) return { code: 413, error: 'body terlalu besar (maks 2 MB)' };
  try {
    return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { code: 400, error: 'JSON invalid' };
  }
}

export async function createBridgeServer() {
  const token = await getToken();
  // Idempotency: requestId yang sama memutar ulang hasil tanpa menjalankan aksi lagi.
  const done = new Map();
  const inflight = new Map();
  const server = createServer(async (req, res) => {
    const ctx = { route: `${req.method || 'GET'} ${pathnameOf(req)}`, aksi: '-' };
    const send = (code, obj) => {
      record(`${ctx.route} aksi=${ctx.aksi} hasil=${obj.ok ? 'ok' : 'gagal'} status=${code}`);
      if (res.headersSent) return;
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };

    try {
      if (!originOk(req.headers.origin)) return send(403, { ok: false, error: 'origin ditolak' });

      // Preflight browser tidak mengirim header token, jadi OPTIONS sengaja dibebaskan.
      if (req.method === 'OPTIONS') {
        record(`${ctx.route} aksi=- hasil=ok status=204`);
        res.writeHead(204);
        return res.end();
      }

      if (!tokenOk(req.headers['x-bridge-token'], token)) {
        return send(401, { ok: false, error: 'token salah' });
      }

      const route = pathnameOf(req);
      const method = req.method || 'GET';
      ctx.route = `${method} ${route}`;

      if (method === 'GET' && route === '/status') {
        return send(200, { ok: true, aktif: true, nama: 'Gconnect', versi: '0.5.0', port: server.address()?.port });
      }

      if (method === 'GET' && route === '/history') {
        return send(200, { ok: true, items: await getHistory() });
      }

      if (method === 'POST' && route === '/execute') {
        const body = await readBody(req);
        if (body.error) return send(body.code, { ok: false, error: body.error });
        const msg = body.value || {};
        ctx.aksi = typeof msg.aksi === 'string' ? msg.aksi : '-';
        if (msg.disetujui !== true) return send(403, { ok: false, error: 'aksi belum disetujui' });
        const rid = typeof msg.requestId === 'string' && msg.requestId ? msg.requestId : null;
        if (rid && done.has(rid)) return send(done.get(rid).code, done.get(rid).body);
        const runOnce = async () => {
          let code;
          let out;
          try {
            const result = await executeAction({ aksi: msg.aksi, data: msg.data });
            await addHistory({ route, aksi: msg.aksi, ringkasan: msg.ringkasan || '', risiko: msg.risiko || '', hasil: 'ok' });
            code = 200;
            out = { ok: true, ...result };
          } catch (e) {
            await addHistory({ route, aksi: msg.aksi, ringkasan: msg.ringkasan || '', risiko: msg.risiko || '', hasil: 'gagal', error: e.message });
            code = 400;
            out = { ok: false, error: e.message };
          }
          if (rid) {
            done.set(rid, { code, body: out });
            if (done.size > 100) done.delete(done.keys().next().value);
          }
          return { code, body: out };
        };
        let task;
        if (rid) {
          task = inflight.get(rid);
          if (!task) {
            task = runOnce();
            inflight.set(rid, task);
            task.finally(() => inflight.delete(rid)).catch(() => {});
          }
        } else {
          task = runOnce();
        }
        const result = await task;
        return send(result.code, result.body);
      }

      if (method === 'POST' && route === '/reject') {
        const body = await readBody(req);
        if (body.error) return send(body.code, { ok: false, error: body.error });
        const msg = body.value || {};
        ctx.aksi = typeof msg.aksi === 'string' ? msg.aksi : '-';
        const hasil = msg.hasil === 'kedaluwarsa' ? 'kedaluwarsa' : 'ditolak';
        await addHistory({ route, aksi: msg.aksi, ringkasan: msg.ringkasan || '', risiko: msg.risiko || '', hasil });
        return send(200, { ok: true });
      }

      if (method === 'GET' && route === '/mcp/servers') {
        return send(200, { ok: true, servers: await listServers() });
      }

      if (method === 'POST' && route === '/mcp/reload') {
        return send(200, { ok: true, servers: await reloadServers() });
      }

      if (method === 'POST' && route === '/mcp/execute') {
        const body = await readBody(req);
        if (body.error) return send(body.code, { ok: false, error: body.error });
        const msg = body.value || {};
        ctx.aksi = `mcp:${msg.server || '-'}:${msg.tool || '-'}`;
        if (msg.disetujui !== true) return send(403, { ok: false, error: 'aksi belum disetujui' });
        try {
          const result = await executeTool(msg);
          const ringkasanHasil = JSON.stringify(result.result);
          await addHistory({ route, aksi: ctx.aksi, ringkasan: msg.ringkasan || '', risiko: msg.risiko || '', hasil: 'ok' });
          return send(200, { ok: true, ringkasanHasil, ...result });
        } catch (e) {
          await addHistory({ route, aksi: ctx.aksi, ringkasan: msg.ringkasan || '', risiko: msg.risiko || '', hasil: 'gagal', error: e.message });
          return send(400, { ok: false, error: e.message });
        }
      }

      return send(404, { ok: false, error: 'route tidak dikenal' });
    } catch (e) {
      recordError('request', e);
      send(400, { ok: false, error: e.message || String(e) });
    }
  });

  return {
    server,
    token,
    listen(port = 0) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve(server.address().port);
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function pathnameOf(req) {
  try {
    return new URL(req.url || '/', 'http://127.0.0.1').pathname;
  } catch {
    return String(req.url || '/');
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function main() {
  const bridge = await createBridgeServer();
  for (const port of PORTS) {
    if (!(await portFree(port))) continue;
    try {
      const used = await bridge.listen(port);
      console.log(`\n  Gconnect bridge v0.5.0 — http://127.0.0.1:${used}`);
      console.log(`  Token: ${bridge.token}`);
      console.log('  Ctrl+C untuk stop.\n');
      const stop = () => { closeAll(); bridge.close().finally(() => process.exit(0)); };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
    }
  }
  console.error(`Gagal start: port ${PORTS.join(', ')} semuanya terpakai. Tutup salah satu lalu jalankan lagi.`);
  process.exit(1);
}

const here = path.resolve(fileURLToPath(import.meta.url));
if (process.argv[1] && path.resolve(process.argv[1]) === here) main().catch((e) => recordError('startup', e));
