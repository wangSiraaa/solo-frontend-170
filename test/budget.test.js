// 首屏脚本预算与代码资产口径。
//
// 需求："卷号初次可见时传来的脚本上限为 32 kB" —— 卷号页是静态标记，
// 首帧真正执行的脚本只有 index.html 里的那段内联引导代码。
// "关掉裁样席再打开应直接用原来的代码" —— JS/JSON 以 immutable 长缓存提供，
// 复访命中原代码、不再传输字节（服务端 X-File-Bytes / Content-Length 可核）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(fileURLToPath(new URL('..', import.meta.url)));

const FIRST_PAINT_LIMIT = 32 * 1024; // 32 kB

function inlineScriptBytes(html) {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let total = 0;
  let m;
  while ((m = re.exec(html))) total += Buffer.byteLength(m[1]);
  return total;
}

test('卷号页首屏内联脚本 ≤ 32 kB', () => {
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const bytes = inlineScriptBytes(html);
  assert.ok(bytes > 0, '存在内联引导脚本');
  assert.ok(bytes <= FIRST_PAINT_LIMIT, `内联首屏脚本 ${bytes} B 超过 ${FIRST_PAINT_LIMIT} B`);
});

test('卷号页静态标记里已列出全部 8 个卷号（首帧无需脚本即可见）', () => {
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  for (let i = 1; i <= 8; i++) {
    const roll = `卷-${String(i).padStart(2, '0')}`;
    assert.ok(html.includes(roll), `静态标记缺少 ${roll}`);
  }
});

test('index.html 不含内联第三方脚本，也不远程引用', () => {
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(!/https?:\/\//.test(html), '无远程资源引用');
  assert.ok(!/cdn|unpkg|jsdelivr/i.test(html), '无第三方 CDN');
});

test('裁样模块以独立文件按需加载，入口 import 目标存在', () => {
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(html, /import\(appUrl\)/, '引导脚本按需 import');
  assert.ok(statSync(path.join(ROOT, 'public', 'app.js')).size > 0);
  assert.ok(statSync(path.join(ROOT, 'public', 'core.js')).size > 0);
  // app.js 的 import 必须是相对说明符（无打包器也能冷开）。
  const app = readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const re = /^\s*import[\s\S]*?from\s+['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(app))) {
    assert.ok(m[1].startsWith('./') || m[1].startsWith('../'), `裸说明符：${m[1]}`);
    assert.ok(statSync(path.resolve(path.join(ROOT, 'public'), m[1])).isFile(), `目标缺失：${m[1]}`);
  }
});

test('core.js 不引用浏览器全局，便于 Node 与浏览器共用', () => {
  const core = readFileSync(path.join(ROOT, 'public', 'core.js'), 'utf8');
  // 允许注释里出现 window/document 字样，但不得真的访问它们。
  const code = core.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/\bdocument\./.test(code), 'core.js 不应访问 document');
  assert.ok(!/\bwindow\./.test(code), 'core.js 不应访问 window');
});

test('试卷脚本（app.js + core.js）适合冷开，规模在合理预算内', () => {
  const total = statSync(path.join(ROOT, 'public', 'app.js')).size +
    statSync(path.join(ROOT, 'public', 'core.js')).size;
  // 冷开首屏不含这两份（按需）；这里仅给出按需 chunk 的规模上界，远小于 1 MB。
  assert.ok(total <= 512 * 1024, `按需脚本合计 ${total} B 过大`);
});
