// 服务端库房 API 与静态服务：封卷退回、冲突退回、挪样、缓存头。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(fileURLToPath(new URL('..', import.meta.url)));

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '';
    const onData = (d) => {
      buf += d.toString();
      const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        child.stdout.off('data', onData);
        resolve({ child, base: `http://127.0.0.1:${m[1]}` });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('error', reject);
    setTimeout(() => reject(new Error('server did not start')), 8000);
  });
}

async function withServer(fn) {
  const { child, base } = await startServer();
  try { await fn(base); } finally { child.kill('SIGTERM'); }
}

const post = (base, p, body) => fetch(base + p, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
}).then(async (r) => ({ status: r.status, json: await r.json() }));
const get = (base, p) => fetch(base + p).then(async (r) => ({ status: r.status, json: await r.json() }));

test('静态资源与缓存头：JS/JSON 长缓存，HTML 不缓存', async () => {
  await withServer(async (base) => {
    const html = await fetch(base + '/');
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type'), /text\/html/);
    assert.match(html.headers.get('cache-control') || '', /no-cache/);

    const js = await fetch(base + '/app.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('cache-control') || '', /immutable/);
    assert.match(js.headers.get('cache-control') || '', /max-age=31536000/);

    const core = await fetch(base + '/core.js');
    assert.equal(core.status, 200);
    assert.match(core.headers.get('cache-control') || '', /immutable/);
  });
});

test('整卷 256 张 / 16 纸样，两套引擎冲突编号一致', async () => {
  await withServer(async (base) => {
    const { json } = await get(base, '/api/state');
    assert.equal(json.requests.length, 256);
    assert.equal(json.patterns.length, 16);
    assert.equal(json.conflicts.index.length, 24);
    assert.equal(json.conflicts.segments.length, 24);
    assert.equal(json.conflicts.agree, true);
    assert.equal(json.conflictKeys.length, 24);
  });
});

test('脏纸样退回 CONFLICT，干净纸样收下', async () => {
  await withServer(async (base) => {
    const bad = await post(base, '/api/submit', { requestId: '卷-01-正-03' });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.code, 'CONFLICT');
    const good = await post(base, '/api/submit', { requestId: '卷-01-反-03' });
    assert.equal(good.status, 201);
    assert.equal(good.json.ok, true);
  });
});

test('封卷退回该卷单据，另一卷正常', async () => {
  await withServer(async (base) => {
    await post(base, '/api/seal', { roll: '卷-02' });
    const sealed = await post(base, '/api/submit', { requestId: '卷-02-反-03' });
    assert.equal(sealed.status, 409);
    assert.equal(sealed.json.code, 'ROLL_SEALED');
    const other = await post(base, '/api/submit', { requestId: '卷-03-反-03' });
    assert.equal(other.json.ok, true);
  });
});

test('挪一张进一格后原单退回，挪回后又可交出', async () => {
  await withServer(async (base) => {
    await post(base, '/api/move', { id: '卷-04-反-04', dx: -1, dy: 0 });
    const blocked = await post(base, '/api/submit', { requestId: '卷-04-反-03' });
    assert.equal(blocked.json.code, 'CONFLICT');
    await post(base, '/api/move', { id: '卷-04-反-04', dx: 1, dy: 0 });
    const ok = await post(base, '/api/submit', { requestId: '卷-04-反-03' });
    assert.equal(ok.json.ok, true);
  });
});

test('已裁单据按原纸样读回：挪样不改快照', async () => {
  await withServer(async (base) => {
    const sub = await post(base, '/api/submit', { requestId: '卷-01-反-03' });
    const before = sub.json.document.snapshot.find((s) => s.no === 3);
    await post(base, '/api/move', { id: '卷-01-反-03', dx: 5, dy: 5 });
    const { json } = await get(base, '/api/state');
    const live = json.requests.find((r) => r.id === '卷-01-反-03');
    const doc = json.ledger[0].snapshot.find((s) => s.no === 3);
    assert.equal(live.x, before.x + 5);
    assert.equal(doc.x, before.x);
    assert.equal(doc.y, before.y);
  });
});

test('切换策略返回的冲突编号与另一策略一致', async () => {
  await withServer(async (base) => {
    const a = (await get(base, '/api/state')).json;
    const switched = await post(base, '/api/strategy', { strategy: 'segments' });
    assert.equal(switched.json.strategy, 'segments');
    const keysA = new Set(a.conflictKeys);
    const keysB = new Set(switched.json.state.conflictKeys);
    assert.deepEqual([...keysA].sort(), [...keysB].sort());
  });
});

test('reset 清空库房并恢复几何', async () => {
  await withServer(async (base) => {
    await post(base, '/api/seal', { roll: '卷-01' });
    await post(base, '/api/submit', { requestId: '卷-03-反-03' });
    const reset = await post(base, '/api/reset', {});
    assert.equal(reset.json.ok, true);
    assert.equal(reset.json.state.ledger.length, 0);
    assert.deepEqual(reset.json.state.sealed, []);
  });
});

test('路径穿越被拒绝', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/..%2f..%2fpackage.json');
    assert.ok(r.status === 403 || r.status === 404);
  });
});
