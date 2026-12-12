// 裁样席 UI（按需加载）。
//
// 设计要点：
//   * 卷号页是静态首屏；本模块只在首次点选某一卷时才被 import（app.js → core.js），
//     以 immutable 长缓存提供，关掉再打开直接复用，不再传输字节。
//   * 只创建一次 Seat（试卷 + 两套引擎 + 库房），反复开合纸样都复用它；
//     监听在页面容器上绑定一次，开合只替换 DOM，20 次往返不残留对象。
//   * 两套等价引擎可切换：贴标索引 vs 外框扫描，二者冲突编号必须一致。
import {
  buildTestSheet,
  Seat,
  GRID,
} from './core.js';

// 试卷与 Seat 在模块级缓存：反复开合不重建几何，符合"看纸样二十回"内存口径。
const sheet = buildTestSheet();
const seat = new Seat({ sheet, strategy: 'index' });

const state = {
  hud: 'rolls',        // 'rolls' | 'pattern'
  roll: null,
  side: '正',
  strategy: 'index',
  selectedId: null,
  mounted: false,
  lastIndexMs: 0,
  lastSegmentsMs: 0,
  agree: true,
  renderCount: 0,
};

const listeners = { bound: false, view: null, onClick: null, onKey: null };

const $ = (sel, root = document) => root.querySelector(sel);

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'style') node.setAttribute('style', v);
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(typeof c === 'string' || typeof c === 'number'
      ? document.createTextNode(String(c))
      : c);
  }
  return node;
}

function toast(message, tone = 'ok') {
  const node = $('#toast');
  if (!node) return;
  node.textContent = message;
  node.className = `toast${tone === 'bad' ? ' bad' : ''}`;
  node.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { node.hidden = true; }, 4200);
}

// ---------------------------------------------------------------------------
// 状态查询
// ---------------------------------------------------------------------------

function patternIdFor(roll, side) {
  return `${roll}-${side}`;
}

function conflictsForPattern(patternId) {
  return seat.conflictsFor(state.strategy).filter((c) => c.patternId === patternId);
}

function conflictedIdSet(patternId) {
  const set = new Set();
  for (const c of conflictsForPattern(patternId)) { set.add(c.aId); set.add(c.bId); }
  return set;
}

function patternIsClean(patternId) {
  return conflictsForPattern(patternId).length === 0;
}

function requestsForPattern(patternId) {
  return seat.patternRequests(patternId).sort((a, b) => a.no - b.no);
}

function rollForPattern(patternId) {
  return seat.requests.get(`${patternId}-01`)?.roll ?? patternId.split('-').slice(0, 2).join('-');
}

// 记录一次"从改完到看见冲突编号"的耗时：两套引擎各算一遍。
function measureBoth() {
  const both = seat.conflictsBoth();
  state.lastIndexMs = both.indexMs;
  state.lastSegmentsMs = both.segmentsMs;
  state.agree = both.agree;
  return both;
}

// ---------------------------------------------------------------------------
// 渲染：卷号页
// ---------------------------------------------------------------------------

function renderRolls(view) {
  state.hud = 'rolls';
  state.selectedId = null;
  const sealed = new Set(seat.warehouse.toJSON().sealed);

  const cards = seat.sheet.rolls.map((roll) => {
    const isSealed = sealed.has(roll);
    // 每卷两面的冲突对合计（仅用于展示数字，不影响判定）。
    let conflictPairs = 0;
    for (const side of ['正', '反']) {
      conflictPairs += conflictsForPattern(patternIdFor(roll, side)).length;
    }
    return h('button', {
      type: 'button',
      class: `roll-card${isSealed ? ' sealed' : ''}${conflictPairs ? ' has-conflict' : ''}`,
      dataset: { roll, action: 'open-roll' },
      'data-testid': 'roll-card',
      'data-roll': roll,
      'data-conflicts': String(conflictPairs),
      'aria-label': `打开 ${roll} 纸样`,
    },
      h('b', { text: roll }),
      h('small', { text: isSealed ? '已封存' : '打开纸样' }),
      h('span', { class: 'roll-meta', text: `${conflictPairs} 对冲突` })
    );
  });

  view.replaceChildren(
    h('section', { class: 'panel', 'data-testid': 'rolls-panel' },
      h('div', { class: 'panel-head' },
        h('h2', { text: '卷号' }),
        h('span', { class: 'muted', text: '点选一卷打开其纸样，核对哪两份申请会剪到同一块材料' })
      ),
      h('div', { class: 'roll-grid', dataset: { role: 'roll-grid' }, 'data-testid': 'roll-grid' }, cards),
      h('p', { class: 'muted hint', text: '每卷 2 面，每面 16 张申请；试卷 64 × 64 格。' })
    )
  );

  updateBadges();
  renderFoot();
}

// ---------------------------------------------------------------------------
// 渲染：纸样视图
// ---------------------------------------------------------------------------

function renderPattern(view) {
  state.hud = 'pattern';
  const roll = state.roll;
  const side = state.side;
  const patternId = patternIdFor(roll, side);
  const reqs = requestsForPattern(patternId);
  const conflicts = conflictsForPattern(patternId);
  const hot = conflictedIdSet(patternId);
  const sealed = seat.isRollSealed(roll);
  const clean = conflicts.length === 0;

  // ---- 网格 ----
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `-2 -2 ${GRID + 4} ${GRID + 4}`);
  svg.setAttribute('class', 'grid-svg');
  svg.dataset.role = 'grid';
  svg.setAttribute('data-testid', 'pattern-grid');

  const defs = document.createElementNS(svgNS, 'defs');
  svg.appendChild(defs);

  // 每 8 格一条浅线
  for (let g = 0; g <= GRID; g += 8) {
    const vline = document.createElementNS(svgNS, 'line');
    vline.setAttribute('x1', String(g)); vline.setAttribute('y1', '0');
    vline.setAttribute('x2', String(g)); vline.setAttribute('y2', String(GRID));
    vline.setAttribute('class', 'grid-line');
    svg.appendChild(vline);
    const hline = document.createElementNS(svgNS, 'line');
    hline.setAttribute('x1', '0'); hline.setAttribute('y1', String(g));
    hline.setAttribute('x2', String(GRID)); hline.setAttribute('y2', String(g));
    hline.setAttribute('class', 'grid-line');
    svg.appendChild(hline);
  }

  for (const r of reqs) {
    const isConflicted = hot.has(r.id);
    const isSelected = r.id === state.selectedId;
    if (r.w > 0 && r.h > 0) {
      const rect = document.createElementNS(svgNS, 'rect');
      rect.setAttribute('x', String(r.x));
      rect.setAttribute('y', String(r.y));
      rect.setAttribute('width', String(r.w));
      rect.setAttribute('height', String(r.h));
      rect.setAttribute('rx', '0.6');
      rect.setAttribute('class', `req${isConflicted ? ' conflict' : ''}${isSelected ? ' selected' : ''}`);
      rect.dataset.id = r.id;
      rect.dataset.role = 'req';
      const title = document.createElementNS(svgNS, 'title');
      title.textContent = `#${r.no} ${r.id}  (${r.x},${r.y}) ${r.w}×${r.h}${isConflicted ? ' · 冲突' : ''}`;
      rect.appendChild(title);
      svg.appendChild(rect);
      // 标号
      if (r.w >= 3 && r.h >= 3) {
        const label = document.createElementNS(svgNS, 'text');
        label.setAttribute('x', String(r.x + 0.6));
        label.setAttribute('y', String(r.y + Math.min(r.h - 0.6, 2.4)));
        label.setAttribute('class', 'req-label');
        label.textContent = String(r.no);
        label.dataset.role = 'req-label';
        svg.appendChild(label);
      }
    } else {
      // 零宽 / 零高：位置标记，不占格。
      const mark = document.createElementNS(svgNS, 'line');
      if (r.w === 0) {
        mark.setAttribute('x1', String(r.x)); mark.setAttribute('y1', String(r.y));
        mark.setAttribute('x2', String(r.x)); mark.setAttribute('y2', String(r.y + Math.max(r.h, 1)));
      } else {
        mark.setAttribute('x1', String(r.x)); mark.setAttribute('y1', String(r.y));
        mark.setAttribute('x2', String(r.x + Math.max(r.w, 1))); mark.setAttribute('y2', String(r.y));
      }
      mark.setAttribute('class', `req-marker${isSelected ? ' selected' : ''}`);
      mark.dataset.id = r.id;
      mark.dataset.role = 'req-marker';
      svg.appendChild(mark);
    }
  }

  // ---- 冲突清单 ----
  const conflictItems = conflicts.length
    ? conflicts.map((c) => h('li', { class: 'conflict-item', dataset: { key: c.key } },
        h('b', { text: `${c.aId} ↔ ${c.bId}` }),
        h('span', { class: 'muted', text: `共用 ${c.cells} 格${c.contains ? ' · 含完全包住' : ''}` }),
        h('span', { class: 'muted mono', text: `[${c.overlap.x0},${c.overlap.y0})–(${c.overlap.x1},${c.overlap.y1})` })
      ))
    : [h('li', { class: 'empty', text: '整张纸样没有相撞的申请。' })];

  const conflictIds = conflicts.flatMap((c) => [c.aId, c.bId]);

  // ---- 申请清单（带移样控件）----
  const listRows = reqs.map((r) => {
    const isConflicted = hot.has(r.id);
    const isSelected = r.id === state.selectedId;
    return h('li', {
      class: `req-row${isConflicted ? ' conflict' : ''}${isSelected ? ' selected' : ''}`,
      dataset: { id: r.id },
      'data-testid': 'request-row',
      'data-req-id': r.id,
      'data-conflict': isConflicted ? '1' : '0',
    },
      h('button', {
        type: 'button', class: 'req-pick', dataset: { action: 'select', id: r.id },
        'data-testid': 'select-request',
        title: '选中该申请',
      }, h('b', { text: `#${r.no}` }), h('span', { class: 'mono', text: r.id })),
      h('span', { class: 'muted mono', text: `(${r.x},${r.y}) ${r.w}×${r.h}` }),
      h('span', { class: 'row-tags' },
        isConflicted ? h('span', { class: 'pill bad', text: '冲突' }) : null,
        r.w === 0 || r.h === 0 ? h('span', { class: 'pill warn', text: '位置标记' }) : null
      ),
      isSelected ? h('span', { class: 'move-ctl' },
        h('button', { type: 'button', class: 'mini', dataset: { action: 'move', id: r.id, dx: '-1', dy: '0' }, title: '左移一格' }, '←'),
        h('button', { type: 'button', class: 'mini', dataset: { action: 'move', id: r.id, dx: '1', dy: '0' }, title: '右移一格' }, '→'),
        h('button', { type: 'button', class: 'mini', dataset: { action: 'move', id: r.id, dx: '0', dy: '-1' }, title: '上移一格' }, '↑'),
        h('button', { type: 'button', class: 'mini', dataset: { action: 'move', id: r.id, dx: '0', dy: '1' }, title: '下移一格' }, '↓')
      ) : null
    );
  });

  // ---- 引擎切换 ----
  const engineBtn = (code, label) => h('button', {
    type: 'button',
    class: `seg${state.strategy === code ? ' on' : ''}`,
    dataset: { action: 'strategy', strategy: code },
    'data-testid': `engine-${code}`,
    'aria-pressed': String(state.strategy === code),
  }, label);

  // ---- 库房单据 ----
  const docs = seat.ledger();
  const docRows = docs.length
    ? docs.slice().reverse().map((d) => h('li', { class: 'doc-item', dataset: { id: d.id } },
        h('b', { text: d.id }),
        h('span', { class: 'muted', text: `${d.roll} · ${d.patternId} · ${d.requestId}` }),
        h('span', { class: 'muted mono', text: `快照 ${d.snapshot.length} 张` }),
        h('details', {},
          h('summary', { text: '按原纸样读回' }),
          h('ul', { class: 'snap-list' }, d.snapshot.map((s) =>
            h('li', { class: 'mono', text: `#${s.no} ${s.id} (${s.x},${s.y}) ${s.w}×${s.h}` })
          ))
        )
      ))
    : [h('li', { class: 'empty', text: '库房尚未收下任何单据。' })];

  const selected = state.selectedId ? seat.requests.get(state.selectedId) : null;
  const selectedInThisPattern = selected && selected.patternId === patternId;
  const submitBlocked = !selectedInThisPattern;

  view.replaceChildren(
    h('div', { class: 'crumb', 'data-testid': 'pattern-crumb' },
      h('button', { type: 'button', class: 'link', dataset: { action: 'back' }, 'data-testid': 'back-to-rolls' }, '← 卷号页'),
      h('span', { class: 'sep', text: '/' }),
      h('b', { text: roll }),
      h('span', { class: `pill ${sealed ? 'bad' : 'ok'}`, dataset: { role: 'seal-state' },
        'data-testid': 'seal-state', text: sealed ? '该卷已封存' : '该卷可借' }),
      h('button', {
        type: 'button', class: 'mini wide',
        dataset: { action: sealed ? 'unseal' : 'seal', roll },
        'data-testid': 'toggle-seal',
        title: sealed ? '解封该卷' : '封存该卷（封存后该卷单据一律退回）',
      }, sealed ? '解封' : '封存')
    ),

    h('div', { class: 'pattern-layout' },
      // 左：纸样 + 冲突
      h('section', { class: 'panel paper', 'data-testid': 'pattern-view', 'data-pattern': patternId },
        h('div', { class: 'panel-head' },
          h('h2', { text: `${roll} · ${side === '正' ? '正面' : '反面'} 纸样` }),
          h('div', { class: 'side-tabs' },
            h('button', { type: 'button', class: `seg${side === '正' ? ' on' : ''}`, dataset: { action: 'side', side: '正' }, 'data-testid': 'side-zheng' }, '正面'),
            h('button', { type: 'button', class: `seg${side === '反' ? ' on' : ''}`, dataset: { action: 'side', side: '反' }, 'data-testid': 'side-fan' }, '反面')
          )
        ),
        h('div', { class: 'grid-wrap' }, svg),
        h('div', { class: 'legend' },
          h('span', {}, h('i', { class: 'swatch normal' }), '申请'),
          h('span', {}, h('i', { class: 'swatch conflict' }), '冲突'),
          h('span', {}, h('i', { class: 'swatch marker' }), '零尺寸位置标记')
        )
      ),

      // 右：冲突清单 + 引擎 + 库房
      h('section', { class: 'panel side-panel' },
        h('div', { class: 'panel-head' },
          h('h3', { text: `冲突编号（${conflictIds.length} 个 / ${conflicts.length} 对）` }),
          h('span', { class: `pill ${clean ? 'ok' : 'bad'}`, dataset: { role: 'clean-state' },
            'data-testid': 'clean-state', text: clean ? '整张无冲突' : '存在冲突' })
        ),
        h('ul', { class: 'conflict-list', dataset: { role: 'conflict-list' }, 'data-testid': 'conflict-list' }, conflictItems),

        h('div', { class: 'engine-bar' },
          h('span', { class: 'muted', text: '判定方式' }),
          engineBtn('index', '贴标索引（每格登记）'),
          engineBtn('segments', '外框扫描（临裁找相交）'),
          h('span', { class: 'pill', dataset: { role: 'engine-timing' }, 'data-testid': 'engine-timing',
            text: `贴标 ${state.lastIndexMs.toFixed(2)}ms · 外框 ${state.lastSegmentsMs.toFixed(2)}ms · ${state.agree ? '一致' : '不一致!'}` })
        ),

        h('div', { class: 'submit-bar' },
          h('button', {
            type: 'button', class: 'primary',
            dataset: { action: 'submit', id: selectedInThisPattern ? state.selectedId : '' },
            'data-testid': 'submit-button',
            disabled: submitBlocked ? 'disabled' : null,
          }, selectedInThisPattern ? `交给布管员：${state.selectedId}` : '先选中一张申请'),
          h('span', { class: `pill ${sealed ? 'bad' : 'ok'}` },
            sealed ? '封存卷将退回' : (clean ? '可交出' : '有冲突将退回')),
        ),

        h('div', { class: 'ledger' },
          h('h3', { text: `库房单据（${docs.length}）` }),
          h('ul', { class: 'doc-list', dataset: { role: 'doc-list' } }, docRows)
        )
      )
    ),

    // 下方：申请清单
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' },
        h('h3', { text: `本面申请（${reqs.length}）` }),
        h('span', { class: 'muted', text: '选中后可用方向键或按钮整格挪动；挪样后冲突编号即时刷新' })
      ),
      h('ul', { class: 'req-list', dataset: { role: 'req-list' } }, listRows)
    )
  );

  updateBadges();
  renderFoot();
}

function renderFoot() {
  const foot = $('#foot');
  if (!foot) return;
  const docs = seat.ledger().length;
  foot.textContent =
    `试卷 ${seat.sheet.requests.length} 张申请 · ${seat.sheet.rolls.length} 卷 · ` +
    `${state.strategy === 'index' ? '贴标索引' : '外框扫描'} · ` +
    `已收单据 ${docs} 张 · 冲突判定与库房口径一致`;
}

function updateBadges() {
  const sealedBadge = $('[data-role="sealed-badge"]');
  if (sealedBadge) {
    const n = seat.warehouse.toJSON().sealed.length;
    sealedBadge.hidden = n === 0;
    sealedBadge.textContent = n ? `已封存 ${n} 卷` : '';
    sealedBadge.className = `pill ${n ? 'bad' : ''}`;
  }
}

// ---------------------------------------------------------------------------
// 行为
// ---------------------------------------------------------------------------

function openPattern(rollOrPattern) {
  if (!state.mounted) mount();
  let roll = rollOrPattern;
  let side = state.side;
  if (typeof rollOrPattern === 'string' && /-(正|反)$/.test(rollOrPattern)) {
    const m = rollOrPattern.match(/^(.*)-(正|反)$/);
    roll = m[1]; side = m[2];
  }
  if (!seat.sheet.rolls.includes(roll)) {
    toast(`未知卷号：${rollOrPattern}`, 'bad');
    return false;
  }
  state.roll = roll;
  state.side = side || '正';
  state.selectedId = null;
  measureBoth();
  renderPattern($('#view'));
  state.renderCount += 1;
  return true;
}

function closeToRolls() {
  if (!state.mounted) mount();
  renderRolls($('#view'));
}

function setStrategy(strategy) {
  const next = seat.setStrategy(strategy);
  state.strategy = next;
  measureBoth();
  if (state.hud === 'pattern') renderPattern($('#view'));
  return next;
}

function moveSelected(dx, dy) {
  if (!state.selectedId) return false;
  return moveRequest(state.selectedId, dx, dy);
}

function moveRequest(id, dx, dy) {
  if (!Number.isInteger(dx) || !Number.isInteger(dy) || (dx === 0 && dy === 0)) return false;
  const rec = seat.moveRequest(id, dx, dy);
  if (!rec) return false;
  // 挪样后立即重算两套引擎，让裁样人看到最新冲突编号。
  measureBoth();
  mirror('move', { id, dx, dy });
  if (state.hud === 'pattern') renderPattern($('#view'));
  return true;
}

function sealRoll(roll) {
  seat.sealRoll(roll);
  mirror('seal', { roll });
  refreshAfterWarehouse();
  return seat.isRollSealed(roll);
}

function unsealRoll(roll) {
  seat.unsealRoll(roll);
  mirror('unseal', { roll });
  refreshAfterWarehouse();
  return seat.isRollSealed(roll);
}

function submitSelected() {
  if (!state.selectedId) return { ok: false, code: 'NO_SELECTION' };
  const id = state.selectedId;
  // 提交前以当前几何重算，确保判定基于最新的两套引擎。
  measureBoth();
  const result = seat.submit(id);
  mirror('submit', { requestId: id });
  if (result.ok) {
    toast(`已交给布管员：${result.document.id}（快照 ${result.document.snapshot.length} 张，此后挪样不改它）。`);
  } else if (result.code === 'ROLL_SEALED') {
    toast(`卷 ${result.roll} 已封存，此单退回。`, 'bad');
  } else if (result.code === 'CONFLICT') {
    toast(`整张纸样存在 ${result.conflicts.length} 对冲突，此单退回。`, 'bad');
  } else {
    toast(`无法交给布管员：${result.code}`, 'bad');
  }
  renderPattern($('#view'));
  return result;
}

function refreshAfterWarehouse() {
  updateBadges();
  if (state.hud === 'pattern') renderPattern($('#view'));
  else if (state.hud === 'rolls') renderRolls($('#view'));
}

// ---------------------------------------------------------------------------
// 与服务端镜像（尽力而为，本地始终权威且立即可用）
// ---------------------------------------------------------------------------

function mirror(kind, payload) {
  try {
    const map = {
      move: ['/api/move', payload],
      seal: ['/api/seal', payload],
      unseal: ['/api/unseal', payload],
      submit: ['/api/submit', payload],
      strategy: ['/api/strategy', { strategy: state.strategy }],
    };
    const entry = map[kind];
    if (!entry) return;
    fetch(entry[0], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry[1]),
      keepalive: true,
    }).catch(() => { /* 离线也能操作，本地结果权威 */ });
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// 事件（在页面容器上只绑定一次，反复开合不新增监听）
// ---------------------------------------------------------------------------

function onClick(event) {
  const btn = event.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'open-roll') {
    openPattern(btn.dataset.roll);
  } else if (action === 'back') {
    closeToRolls();
  } else if (action === 'side') {
    state.side = btn.dataset.side;
    state.selectedId = null;
    measureBoth();
    renderPattern($('#view'));
  } else if (action === 'strategy') {
    setStrategy(btn.dataset.strategy);
  } else if (action === 'select') {
    state.selectedId = btn.dataset.id;
    renderPattern($('#view'));
  } else if (action === 'move') {
    moveRequest(btn.dataset.id, Number(btn.dataset.dx), Number(btn.dataset.dy));
  } else if (action === 'submit') {
    if (btn.dataset.id) { state.selectedId = btn.dataset.id; submitSelected(); }
  } else if (action === 'seal') {
    sealRoll(btn.dataset.roll);
  } else if (action === 'unseal') {
    unsealRoll(btn.dataset.roll);
  }
}

function onKey(event) {
  if (state.hud !== 'pattern' || !state.selectedId) return;
  const map = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  };
  const d = map[event.key];
  if (!d) return;
  if (event.target && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
  event.preventDefault();
  moveRequest(state.selectedId, d[0], d[1]);
}

// ---------------------------------------------------------------------------
// 挂载 / 卸载（供内存基准反复开合）
// ---------------------------------------------------------------------------

function bind() {
  if (listeners.bound) return;
  const view = $('#view');
  listeners.view = view;
  listeners.onClick = onClick;
  listeners.onKey = onKey;
  view.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);
  listeners.bound = true;
}

function unbind() {
  if (!listeners.bound) return;
  listeners.view.removeEventListener('click', listeners.onClick);
  document.removeEventListener('keydown', listeners.onKey);
  listeners.bound = false;
}

export function mount() {
  if (state.mounted) return api;
  state.mounted = true;
  bind();
  measureBoth();
  if (state.hud === 'pattern' && state.roll) renderPattern($('#view'));
  else renderRolls($('#view'));
  window.__SEAT_READY__ = true;
  return api;
}

export function dispose() {
  if (!state.mounted) return;
  state.mounted = false;
  unbind();
  const view = $('#view');
  if (view) view.replaceChildren();
  state.selectedId = null;
  // 保留 sheet / seat / 引擎（模块级缓存）：再次打开直接复用，零额外分配。
}

export { openPattern, closeToRolls, setStrategy, moveRequest, moveSelected,
  sealRoll, unsealRoll, submitSelected };

// ---------------------------------------------------------------------------
// 验收 / 排障钩子
// ---------------------------------------------------------------------------

function conflictsJson(strategy = state.strategy) {
  return seat.conflictsFor(strategy).map((c) => ({
    key: c.key, aId: c.aId, bId: c.bId, patternId: c.patternId, cells: c.cells, contains: c.contains,
  }));
}

const api = {
  mount,
  dispose,
  openPattern,
  closeToRolls,
  setStrategy,
  moveRequest,
  moveSelected,
  sealRoll,
  unsealRoll,
  submitSelected,
  // 只读运行态
  get state() {
    return {
      hud: state.hud, roll: state.roll, side: state.side, strategy: state.strategy,
      selectedId: state.selectedId, renderCount: state.renderCount,
    };
  },
  get seat() { return seat; },
  get sheet() { return sheet; },
  // 冲突对比与计时：两套引擎各算一遍，供验收读取。
  conflicts(strategy = state.strategy) { return conflictsJson(strategy); },
  conflictsBoth() {
    const both = seat.conflictsBoth();
    state.lastIndexMs = both.indexMs;
    state.lastSegmentsMs = both.segmentsMs;
    state.agree = both.agree;
    return {
      agree: both.agree,
      index: both.index.map((c) => c.key),
      segments: both.segments.map((c) => c.key),
      indexMs: both.indexMs,
      segmentsMs: both.segmentsMs,
    };
  },
  patternConflicts(patternId, strategy = state.strategy) {
    return seat.conflictsFor(strategy).filter((c) => c.patternId === patternId)
      .map((c) => c.key);
  },
  ledger() { return seat.ledger(); },
  warehouseJson() { return seat.warehouse.toJSON(); },
  metrics() {
    return {
      renderCount: state.renderCount,
      lastIndexMs: state.lastIndexMs,
      lastSegmentsMs: state.lastSegmentsMs,
      agree: state.agree,
      strategy: state.strategy,
    };
  },
};

// 首次加载（由极小的引导脚本 import 本模块时）自动挂载并停在卷号页。
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  window.__SEAT_LOADED__ = true;
  mount();
}

if (typeof window !== 'undefined') {
  window.__SEAT__ = api;
  window.__MOUNT_SEAT__ = () => mount();
  window.__UNMOUNT_SEAT__ = () => dispose();
}

export default api;
