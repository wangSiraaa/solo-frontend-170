// 纺织样布借阅处 · 裁样席 —— 零依赖静态服务 + 库房 JSON API。
//
// 静态策略：
//   * HTML/CSS 不缓存（首屏每次取最新）；
//   * JS / JSON 以 immutable 长缓存提供 —— 关掉裁样席再打开时浏览器直接复用
//     原来的代码，不再传输字节。
//
// 库房口径（与 public/core.js 完全一致，浏览器与 Node 共用同一份几何逻辑）：
//   * 被选申请只有在整张纸样均未相撞时才可交出；
//   * 封存的卷一律退回；
//   * 收下的单据冻结快照，之后的挪样只影响新申请。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTestSheet, Seat, Warehouse } from './public/core.js';

const ROOT = path.join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const PORT = Number(process.env.PORT) || 5179;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// ---------------------------------------------------------------------------
// 会话态：服务器持有一份权威的裁样席（几何 + 两套引擎 + 库房）。
// ---------------------------------------------------------------------------

function freshSeat() {
  return new Seat({ sheet: buildTestSheet(), strategy: 'index', warehouse: new Warehouse() });
}

let seat = freshSeat();

function snapshotState() {
  const both = seat.conflictsBoth();
  const conflicts = both[seat.strategy];
  const sealed = [...seat.warehouse.sealed].sort();
  return {
    strategy: seat.strategy,
    grid: seat.sheet.grid,
    rolls: seat.sheet.rolls,
    sides: seat.sheet.sides,
    patterns: seat.sheet.patterns,
    requests: seat.listRequests(),
    sealed,
    ledger: seat.warehouse.toJSON().documents,
    current: seat.warehouse.current(),
    conflicts: {
      index: both.index,
      segments: both.segments,
      agree: both.agree,
    },
    conflictKeys: conflicts.map((c) => c.key),
    timing: { indexMs: both.indexMs, segmentsMs: both.segmentsMs },
  };
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1 << 20) reject(new Error('body too large'));
      else chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
      catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400); res.end('bad path'); return; }
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.normalize(path.join(ROOT, pathname));
  if (!filePath.startsWith(ROOT)) { res.writeHead(403); res.end('forbidden'); return; }
  let info;
  try { info = await stat(filePath); }
  catch { res.writeHead(404); res.end('not found'); return; }
  if (info.isDirectory()) { res.writeHead(404); res.end('not found'); return; }

  const ext = path.extname(filePath).toLowerCase();
  const type = TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Content-Length': String(info.size),
    'X-Content-Type-Options': 'nosniff',
    'X-File-Bytes': String(info.size),
  };
  if (ext === '.js' || ext === '.json') {
    // 关掉再打开：同样的 URL 命中长缓存，0 字节重传。
    headers['Cache-Control'] = 'public, max-age=31536000, immutable';
  } else {
    headers['Cache-Control'] = 'no-cache';
  }
  res.writeHead(200, headers);
  createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  const route = url.pathname;
  const method = req.method;

  if (method === 'GET' && (route === '/api/healthz' || route === '/healthz')) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  if (method === 'GET' && route === '/api/sheet') {
    sendJson(res, 200, {
      sheet: seat.sheet,
      state: snapshotState(),
    });
    return;
  }

  if (method === 'GET' && route === '/api/state') {
    sendJson(res, 200, snapshotState());
    return;
  }

  if (method === 'POST' && route === '/api/reset') {
    seat = freshSeat();
    sendJson(res, 200, { ok: true, state: snapshotState() });
    return;
  }

  if (method === 'POST' && route === '/api/move') {
    const body = await readBody(req).catch(() => ({}));
    const id = String(body.id || '');
    const dx = Number(body.dx || 0);
    const dy = Number(body.dy || 0);
    const rec = seat.moveRequest(id, dx, dy);
    if (!rec) return sendJson(res, 404, { ok: false, code: 'UNKNOWN_REQUEST', id });
    sendJson(res, 200, { ok: true, moved: rec, state: snapshotState() });
    return;
  }

  if (method === 'POST' && route === '/api/setPosition') {
    const body = await readBody(req).catch(() => ({}));
    const id = String(body.id || '');
    const rec = seat.setPosition(id, Number(body.x || 0), Number(body.y || 0));
    if (!rec) return sendJson(res, 404, { ok: false, code: 'UNKNOWN_REQUEST', id });
    sendJson(res, 200, { ok: true, moved: rec, state: snapshotState() });
    return;
  }

  if (method === 'POST' && route === '/api/strategy') {
    const body = await readBody(req).catch(() => ({}));
    const strategy = seat.setStrategy(String(body.strategy || 'index'));
    sendJson(res, 200, { ok: true, strategy, state: snapshotState() });
    return;
  }

  if (method === 'POST' && route === '/api/seal') {
    const body = await readBody(req).catch(() => ({}));
    const roll = String(body.roll || '');
    if (!seat.sheet.rolls.includes(roll)) return sendJson(res, 400, { ok: false, code: 'UNKNOWN_ROLL' });
    seat.sealRoll(roll);
    sendJson(res, 200, { ok: true, state: snapshotState() });
    return;
  }

  if (method === 'POST' && route === '/api/unseal') {
    const body = await readBody(req).catch(() => ({}));
    const roll = String(body.roll || '');
    seat.unsealRoll(roll);
    sendJson(res, 200, { ok: true, state: snapshotState() });
    return;
  }

  if (method === 'POST' && route === '/api/submit') {
    const body = await readBody(req).catch(() => ({}));
    const requestId = String(body.requestId || '');
    const result = seat.submit(requestId);
    const status = result.ok ? 201 : result.code === 'ROLL_SEALED' ? 409
      : result.code === 'CONFLICT' ? 409 : 404;
    sendJson(res, status, { ...result, state: snapshotState() });
    return;
  }

  sendJson(res, 404, { ok: false, code: 'NOT_FOUND' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res);
    }
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { ok: false, code: 'SERVER_ERROR', error: String(err.message || err) });
    else res.end();
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  server.listen(PORT, () => {
    console.log(`[裁样席] http://127.0.0.1:${PORT}  (${seat.sheet.requests.length} 张申请 / ${seat.sheet.rolls.length} 卷)`);
  });
}

export { server, sendJson };
export function getSeat() { return seat; }
export function resetSeat() { seat = freshSeat(); return seat; }
