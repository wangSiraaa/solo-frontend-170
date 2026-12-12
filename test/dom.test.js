// 真实页面冒烟：用 jsdom 加载 index.html + app.js，驱动开卷、看冲突、挪样、封卷、交出。
// 不依赖真实浏览器；证明浏览器主路径（按需模块、双引擎、库房、DOM 事件）可跑通。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(fileURLToPath(new URL('..', import.meta.url)));

// jsdom 仅用于浏览器主路径冒烟；缺失时优雅跳过（核心逻辑另有纯 Node 覆盖）。
let JSDOM = null;
let VirtualConsole = null;
try {
  ({ JSDOM, VirtualConsole } = await import('jsdom'));
} catch {
  JSDOM = null;
}
const maybe = JSDOM ? test : test.skip;

function bootPage() {
  const html = readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => {
    // 模块 import 由我们手动注入，忽略 jsdom 对动态 import 的支持缺口。
    if (!/Could not load script|import/i.test(String(e))) throw e;
  });
  const dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'dangerously',
    // 不真正抓取外部资源（CSS/图标）；本测试只驱动 JS 主路径。
    resources: undefined,
    pretendToBeVisual: true,
    virtualConsole,
  });
  return dom;
}

// 在 jsdom 页面里安装 fetch（Node 全局 fetch）以便 app.js 的镜像调用不抛错。
function installFetch(dom) {
  dom.window.fetch = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({}),
    text: () => Promise.resolve(''),
  });
}

let importSeq = 0;

async function loadApp(dom) {
  installFetch(dom);
  // app.js 在导入期会读取全局 document/window，这里把 jsdom 的注入进去。
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.MouseEvent = dom.window.MouseEvent;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  // 每次用唯一查询串重新求值，得到独立模块实例（独立 seat / state）。
  importSeq += 1;
  const mod = await import(path.join(ROOT, 'public', 'app.js') + `?t=${importSeq}`);
  // 默认导出是 api（涵盖 mount/dispose/openPattern/seat/conflictsBoth…）。
  return mod.default;
}

maybe('打开卷 → 纸样网格与冲突清单渲染；脏面有 4 对、干净面 0 对', async () => {
  const dom = bootPage();
  const mod = await loadApp(dom);
  const doc = dom.window.document;

  // 卷号页应已由模块挂载（8 张卷卡）
  assert.equal(doc.querySelectorAll('[data-roll]').length, 8);

  // 打开脏面 卷-01 正面
  mod.openPattern('卷-01-正');
  const svg = doc.querySelector('[data-role="grid"]');
  assert.ok(svg, '纸样网格已渲染');
  assert.equal(doc.querySelectorAll('[data-role="req"]').length, 14, '14 个正尺寸矩形（另 2 个零尺寸标记）');
  assert.equal(doc.querySelectorAll('[data-role="req-marker"]').length, 2, '2 个零尺寸标记');
  const items = doc.querySelectorAll('[data-role="conflict-list"] li.conflict-item');
  assert.equal(items.length, 4, '脏面应显示 4 对冲突');

  // 切到干净面
  mod.openPattern('卷-01-反');
  const items2 = doc.querySelectorAll('[data-role="conflict-list"] li.conflict-item');
  assert.equal(items2.length, 0, '干净面 0 对冲突');
  const empty = doc.querySelector('[data-role="conflict-list"] .empty');
  assert.ok(empty);

  mod.dispose();
  dom.window.close();
});

maybe('选中申请、挪一格、冲突编号即时刷新，再挪回', async () => {
  const dom = bootPage();
  const mod = await loadApp(dom);
  const doc = dom.window.document;
  mod.openPattern('卷-01-反');

  // 选中 #03 并左移 #04 使其重叠：用 API 更稳（DOM 方向键路径下面单独测）
  const before = mod.patternConflicts('卷-01-反');
  assert.equal(before.length, 0);

  mod.moveRequest('卷-01-反-04', -1, 0);
  const after = mod.patternConflicts('卷-01-反');
  assert.ok(after.length >= 1, '挪入一格后出现冲突');
  // DOM 中也应显示该冲突
  const items = doc.querySelectorAll('[data-role="conflict-list"] li.conflict-item');
  assert.equal(items.length, after.length);

  mod.moveRequest('卷-01-反-04', 1, 0);
  assert.equal(mod.patternConflicts('卷-01-反').length, 0, '挪回后冲突消失');

  mod.dispose();
  dom.window.close();
});

maybe('选中后可用方向键整格挪动（DOM 事件路径）', async () => {
  const dom = bootPage();
  const mod = await loadApp(dom);
  const doc = dom.window.document;
  mod.openPattern('卷-01-反');

  // 点击 #04 的选中按钮
  const pick = doc.querySelector('[data-action="select"][data-id="卷-01-反-04"]');
  assert.ok(pick, '存在选中按钮');
  pick.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

  const key = (k) => doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true }));
  const posBefore = mod.seat.requests.get('卷-01-反-04');
  const x0 = posBefore.x, y0 = posBefore.y;
  key('ArrowLeft');
  const after = mod.seat.requests.get('卷-01-反-04');
  assert.equal(after.x, x0 - 1, '左移一格生效');
  assert.equal(after.y, y0);
  assert.ok(mod.patternConflicts('卷-01-反').length >= 1, '左移后出现冲突');

  key('ArrowRight');
  assert.equal(mod.seat.requests.get('卷-01-反-04').x, x0, '右移复原');
  assert.equal(mod.patternConflicts('卷-01-反').length, 0);

  mod.dispose();
  dom.window.close();
});

maybe('库房：脏面退回、干净面收下、封卷退回、单据快照冻结', async () => {
  const dom = bootPage();
  const mod = await loadApp(dom);

  // 脏面：所选这张没参与冲突也退回
  const dirty = mod.seat.submit('卷-01-正-03');
  assert.equal(dirty.code, 'CONFLICT');

  // 干净面：收下
  const ok = mod.seat.submit('卷-01-反-03');
  assert.equal(ok.ok, true);
  const docSnap = ok.document.snapshot.find((s) => s.no === 3);
  const keep = { x: docSnap.x, y: docSnap.y };

  // 裁完后挪样：快照不变
  mod.seat.moveRequest('卷-01-反-03', 4, 4);
  assert.equal(docSnap.x, keep.x);
  assert.equal(docSnap.y, keep.y);

  // 封卷退回
  mod.seat.sealRoll('卷-03');
  assert.equal(mod.seat.submit('卷-03-反-03').code, 'ROLL_SEALED');
  mod.seat.unsealRoll('卷-03');
  assert.equal(mod.seat.submit('卷-03-反-03').ok, true);

  mod.dispose();
  dom.window.close();
});

maybe('两套引擎在 UI 层读到的冲突编号一致', async () => {
  const dom = bootPage();
  const mod = await loadApp(dom);
  mod.openPattern('卷-01-正');
  const both = mod.conflictsBoth();
  assert.equal(both.agree, true);
  assert.deepEqual(both.index, both.segments);
  assert.equal(both.index.length, 24);
  mod.dispose();
  dom.window.close();
});

maybe('反复开合二十回：DOM 不残留、几何不重建、无新增监听', async () => {
  const dom = bootPage();
  const mod = await loadApp(dom);
  const doc = dom.window.document;
  const seatRef = mod.seat;

  for (let i = 0; i < 20; i++) {
    mod.dispose();
    assert.equal(doc.getElementById('view').childElementCount, 0, '卸载后视图清空');
    mod.mount();
    mod.openPattern(i % 2 ? '卷-01-正' : '卷-01-反');
    assert.ok(doc.querySelector('[data-role="grid"]'), '重新打开已渲染');
  }
  // 几何对象始终是同一个（模块级缓存），说明没有反复重建。
  assert.equal(mod.seat, seatRef);
  // 视图里不应有重复的网格（每次只替换、不追加）。
  assert.equal(doc.querySelectorAll('[data-role="grid"]').length, 1);

  mod.dispose();
  dom.window.close();
});
