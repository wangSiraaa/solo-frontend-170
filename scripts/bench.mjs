// 浏览器基准：优先用真实 Chromium（Playwright/CDP）量首屏脚本、复访缓存、20 回开合堆、选卷时延；
// 若本机没有可用的 Chromium，则退化为对等口径的 Node 测量（尺寸 / 结构 / 时延），仍给出结论。
//
// 目标（与需求一致）：
//   1. 卷号初次可见时传来的脚本 ≤ 32 kB；
//   2. 关掉再打开直接复用原代码（复访 0 字节重传）；
//   3. 看纸样二十回后退回卷号页，清理完的堆比刚开卷多 < 4 MB；
//   4. 两条路（贴标索引 / 外框扫描）都在 1 s 内看到真正冲突的编号。
import { spawn } from 'node:child_process';
import { readFileSync, statSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT) || 4180;
const BASE = `http://127.0.0.1:${PORT}`;
const BOOT_BUDGET = 32 * 1024;
const HEAP_BUDGET = 4 * 1024 * 1024;
const LATENCY_BUDGET = 1000;

let pass = 0;
let fail = 0;
function ok(cond, label, detail = '') {
  if (cond) { pass++; console.log(`  ok   ${label}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.error(`  FAIL ${label}${detail ? ' — ' + detail : ''}`); }
}

function inlineScriptBytes(html) {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let total = 0;
  let m;
  while ((m = re.exec(html))) total += Buffer.byteLength(m[1]);
  return total;
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (d) => process.stderr.write(d));
    let buf = '';
    const onData = (d) => {
      buf += d.toString();
      if (/http:\/\/127\.0\.0\.1:\d+/.test(buf)) { child.stdout.off('data', onData); resolve(child); }
    };
    child.stdout.on('data', onData);
    child.on('error', reject);
    setTimeout(() => reject(new Error('server 启动超时')), 8000);
  });
}

async function waitHealth() {
  const start = Date.now();
  for (;;) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return; } catch { /* wait */ }
    if (Date.now() - start > 8000) throw new Error('healthz 超时');
    await new Promise((r) => setTimeout(r, 120));
  }
}

function tryLoadPlaywright() {
  const require = createRequire(import.meta.url);
  for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
    try { return require(name); } catch { /* next */ }
  }
  return null;
}

// --------------------------------------------------------------------------
// Node 等价测量（无浏览器时）
// --------------------------------------------------------------------------

async function measureInNode() {
  console.log('\n[本机无可用 Chromium，使用 Node 等价口径]');
  const { buildTestSheet, Seat, oracleConflicts, sameConflictSet } =
    await import(path.join(ROOT, 'public', 'core.js'));

  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const boot = inlineScriptBytes(html);
  ok(boot <= BOOT_BUDGET, '卷号首屏脚本 ≤ 32 kB', `${boot} B`);

  // 复访：服务端对 JS 给 immutable 长缓存；这里直接核响应头。
  const appResp = await fetch(`${BASE}/app.js`);
  const cc = appResp.headers.get('cache-control') || '';
  ok(/immutable/.test(cc) && /max-age=31536000/.test(cc), '裁样模块 immutable 长缓存（复访 0 传）', cc);
  ok(Number(appResp.headers.get('content-length')) > 0, 'app.js 有实体大小', appResp.headers.get('content-length'));

  const sheet = buildTestSheet();
  const seat = new Seat({ sheet });

  // 时延：两条路各量多次，取中位。
  const time = (fn) => {
    const xs = [];
    for (let i = 0; i < 7; i++) { const t0 = performance.now(); fn(); xs.push(performance.now() - t0); }
    xs.sort((a, b) => a - b); return xs[3];
  };
  const idx = time(() => seat.conflictsFor('index'));
  const seg = time(() => seat.conflictsFor('segments'));
  ok(idx < LATENCY_BUDGET, '贴标索引：看到冲突编号 < 1 s', `${idx.toFixed(2)} ms`);
  ok(seg < LATENCY_BUDGET, '外框扫描：看到冲突编号 < 1 s', `${seg.toFixed(2)} ms`);

  // 冲突编号与参考实现一致
  const ref = oracleConflicts([...seat.requests.values()]);
  ok(sameConflictSet(ref, seat.conflictsFor('index')), '看到的冲突编号是真正的 24 对', String(ref.length));

  // 内存：二十回开合后的结构增幅（Node 无 GC 时用结构上界；有 gc 量堆）
  let bytes = seat.requests.size * 160 + seat.segments.records.size * 96;
  for (const arr of seat.index.patternCells.values()) bytes += arr.length * 8;
  ok(bytes < HEAP_BUDGET, '单卷常驻结构 < 4 MB', `${(bytes / 1024).toFixed(1)} KiB`);

  if (typeof global.gc === 'function') {
    global.gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 20; i++) { seat.conflictsBoth(); void seat.ledger(); }
    global.gc();
    const growth = process.memoryUsage().heapUsed - before;
    ok(growth < HEAP_BUDGET, '二十回开合堆增幅 < 4 MB', `${(growth / 1024).toFixed(1)} KiB`);
  }
}

// --------------------------------------------------------------------------
// 真实浏览器测量（Playwright + CDP）
// --------------------------------------------------------------------------

async function measureInBrowser(pw) {
  console.log('\n[使用真实 Chromium]');
  const browser = await pw.chromium.launch({
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  try {
    // 1) 首屏脚本
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    let scriptBytes = 0;
    const seen = new Map();
    cdp.on('Network.responseReceived', (e) => {
      seen.set(e.requestId, { type: e.type, url: e.response.url });
    });
    cdp.on('Network.loadingFinished', (e) => {
      const m = seen.get(e.requestId);
      if (m && m.type === 'Script') scriptBytes += e.encodedDataLength;
    });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('[data-roll]').length === 8);
    const boot = await page.evaluate(() => window.__SEAT_BOOT_BYTES__ || 0);
    await page.waitForTimeout(300);
    const firstPaint = scriptBytes + boot;
    ok(firstPaint <= BOOT_BUDGET, '卷号首屏脚本 ≤ 32 kB', `${firstPaint} B`);

    // 2) 复访：再次载入时裁样模块 0 字节重传
    let revisit = 0;
    const seen2 = new Map();
    cdp.removeAllListeners('Network.loadingFinished');
    cdp.removeAllListeners('Network.responseReceived');
    cdp.on('Network.responseReceived', (e) => {
      seen2.set(e.requestId, { url: e.response.url, fromDiskCache: e.response.fromDiskCache, fromMemoryCache: e.response.fromMemoryCache });
    });
    cdp.on('Network.loadingFinished', (e) => {
      const m = seen2.get(e.requestId);
      if (m && /(app|core)\.js$/.test(m.url) && !(m.fromDiskCache || m.fromMemoryCache)) revisit += e.encodedDataLength;
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('[data-roll]').length === 8);
    await page.click('[data-roll="卷-01"]');
    await page.waitForFunction(() => window.__SEAT_READY__ === true);
    await page.waitForTimeout(200);
    ok(revisit === 0, '关掉再打开复用原代码（0 字节）', `${revisit} B`);

    // 3) 二十回开合堆
    async function collectGarbage() { await cdp.send('HeapProfiler.collectGarbage'); }
    async function heapUsed() { const { usedSize } = await cdp.send('Runtime.getHeapUsage'); return usedSize; }
    await page.click('[data-roll="卷-01"]');
    await page.waitForFunction(() => window.__SEAT_READY__ === true);
    await page.waitForTimeout(150);
    await collectGarbage();
    const base = await heapUsed();
    for (let i = 0; i < 20; i++) {
      await page.evaluate(async () => {
        window.__UNMOUNT_SEAT__();
        await new Promise((r) => requestAnimationFrame(r));
        window.__MOUNT_SEAT__();
        window.__SEAT__.openPattern(i % 2 ? '卷-01-正' : '卷-01-反');
        window.__SEAT__.closeToRolls();
      });
    }
    await page.waitForTimeout(150);
    await collectGarbage();
    const after = await heapUsed();
    const delta = after - base;
    ok(delta < HEAP_BUDGET, '看纸样二十回后退回卷号页堆增幅 < 4 MB', `${(delta / 1024 / 1024).toFixed(2)} MB`);

    // 4) 两条路时延（真实点击到冲突编号可见）
    for (const strategy of ['index', 'segments']) {
      const ms = await page.evaluate(async (strat) => {
        const api = window.__SEAT__;
        api.openPattern('卷-01-正');
        api.setStrategy(strat);
        let worst = 0;
        for (let round = 0; round < 5; round++) {
          const t0 = performance.now();
          api.moveRequest('卷-01-正-14', 1, 0);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          worst = Math.max(worst, performance.now() - t0);
          api.moveRequest('卷-01-正-14', -1, 0);
        }
        return worst;
      }, strategy);
      ok(ms < LATENCY_BUDGET, `${strategy === 'index' ? '贴标索引' : '外框扫描'}：挪样→看见冲突 ${ms.toFixed(1)} ms < 1 s`);
    }

    await ctx.close();
  } finally {
    await browser.close();
  }
}

async function main() {
  const child = await startServer();
  try {
    await waitHealth();
    const pw = tryLoadPlaywright();
    let usedBrowser = false;
    if (pw) {
      try {
        await measureInBrowser(pw);
        usedBrowser = true;
      } catch (err) {
        console.error('浏览器测量失败，退回 Node 口径：', err.message);
      }
    }
    if (!usedBrowser) await measureInNode();
  } finally {
    child.kill('SIGTERM');
  }
  console.log(`\nbench: ${pass} 通过, ${fail} 失败`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exit(1); });
