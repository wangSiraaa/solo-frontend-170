// 纺织样布借阅处 · 裁样席 — 纯逻辑核心。
//
// 几何口径（整格坐标，半开矩形）：
//   * 每张申请画成一个矩形，上边与左边落在取样范围内，下边与右边让给相邻格。
//     即矩形覆盖的格是 [x, x+w) × [y, y+h)（列 x..x+w-1，行 y..y+h-1）。
//   * 两张申请只有【同卷 + 同面】并且【共同覆盖至少一格】才相撞。
//     同卷不同面（翻面）同坐标、不同卷同坐标，都不算相撞。
//   * 宽或高为零只是位置标记，不占任何格，永不参与冲突。
//   * 一张完全包住另一张时，共用格数为正，仍属冲突（不能漏报）。
//
// 两套等价引擎（结果必须完全一致）：
//   * IndexEngine  ——「贴标」：建图时把每一格归了哪些纸样登记下来；
//                     临裁读冲突几乎 O(格)，但挪一张要改很多格。
//   * FrameEngine  ——「外框」：只保留每张纸样的外框（矩形），
//                     临裁时才逐对找相交的纸样；挪样只改一条记录。
//
// 本文件同时被浏览器（ES Module）与 Node 服务端 / 测试导入，必须保持纯净，
// 不得引用 window / document。

export const GRID = 64;

export const ROLLS = [
  '卷-01', '卷-02', '卷-03', '卷-04',
  '卷-05', '卷-06', '卷-07', '卷-08',
];

export const SIDES = [
  { code: '正', label: '正面' },
  { code: '反', label: '反面' },
];

// 规范版面（16 张申请），坐标均为整格，64×64 内。
// clean = 无冲突版面：相接只贴边、标记零尺寸、跨卷/翻面用同坐标都不相撞。
// dirty = 在 clean 的基础上，把第 2/6/10/16 张挪进相邻那张内部/重叠，制造 4 对冲突。
const LAYOUT = [
  //  no  note                clean rect           dirty rect
  { no: 1,  note: '大块外框',   clean: [2, 2, 20, 20],  dirty: [2, 2, 20, 20] },
  { no: 2,  note: '内嵌/相接',  clean: [22, 2, 6, 6],   dirty: [6, 6, 6, 6] },   // dirty：被 #1 完全包住
  { no: 3,  note: '相邻左片',   clean: [2, 28, 8, 8],   dirty: [2, 28, 8, 8] },
  { no: 4,  note: '相邻右片',   clean: [10, 28, 8, 8],  dirty: [10, 28, 8, 8] },// 与 #3 恰在 x=10 相接
  { no: 5,  note: '叠合左片',   clean: [20, 28, 8, 8],  dirty: [20, 28, 8, 8] },
  { no: 6,  note: '叠合/相接',  clean: [28, 28, 8, 8],  dirty: [24, 32, 8, 8] },// dirty：与 #5 正长度重叠
  { no: 7,  note: '零宽标记',   clean: [2, 58, 0, 8],   dirty: [2, 58, 0, 8] }, // 宽 0，仅位置标记
  { no: 8,  note: '零高标记',   clean: [6, 58, 8, 0],   dirty: [6, 58, 8, 0] }, // 高 0，仅位置标记
  { no: 9,  note: '整段外框',   clean: [30, 2, 10, 10], dirty: [30, 2, 10, 10] },
  { no: 10, note: '内嵌/相接',  clean: [40, 2, 4, 4],   dirty: [34, 6, 4, 4] }, // dirty：被 #9 完全包住
  { no: 11, note: '边框甲',     clean: [30, 15, 10, 8], dirty: [30, 15, 10, 8] },
  { no: 12, note: '边框乙',     clean: [40, 15, 4, 8],  dirty: [40, 15, 4, 8] },// 与 #11 恰在 x=40 相接
  { no: 13, note: '整幅甲',     clean: [2, 42, 12, 12], dirty: [2, 42, 12, 12] },
  { no: 14, note: '整幅乙',     clean: [14, 42, 12, 12],dirty: [14, 42, 12, 12] },// 与 #13 恰在 x=14 相接
  { no: 15, note: '窄条甲',     clean: [30, 42, 8, 4],  dirty: [30, 42, 8, 4] },
  { no: 16, note: '窄条乙',     clean: [38, 42, 8, 4],  dirty: [32, 44, 8, 4] },// dirty：与 #15 正长度重叠
];

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 第 patternIndex 个（卷·面）是否为带冲突的版面。 */
export function isDirtyPattern(patternIndex) {
  return patternIndex % 3 === 0;
}

/**
 * 生成 64×64 的本地试卷：8 卷 × 2 面 = 16 个纸样，每个 16 张申请，共 256 张。
 * 全部确定性，便于浏览器与 Node 校验共用同一份数据。
 */
export function buildTestSheet() {
  const requests = [];
  const patterns = [];
  let p = 0;
  for (const roll of ROLLS) {
    for (const side of SIDES) {
      const patternId = `${roll}-${side.code}`;
      const dirty = isDirtyPattern(p);
      patterns.push({ id: patternId, roll, side: side.code, sideLabel: side.label, dirty });
      for (const entry of LAYOUT) {
        const [x, y, w, h] = dirty ? entry.dirty : entry.clean;
        requests.push({
          id: `${roll}-${side.code}-${pad2(entry.no)}`,
          patternId,
          roll,
          side: side.code,
          sideLabel: side.label,
          no: entry.no,
          x, y, w, h,
          note: entry.note,
        });
      }
      p += 1;
    }
  }
  return { grid: GRID, rolls: ROLLS.slice(), sides: SIDES.slice(), patterns, requests };
}

// --------------------------------------------------------------------------
// 几何判定
// --------------------------------------------------------------------------

/** 零尺寸矩形只是位置标记，不占任何格。 */
export function isMarker(r) {
  return !(r.w > 0 && r.h > 0);
}

/** 把矩形裁到 [0,grid)×[0,grid) 内；只用于覆盖率判定的对齐。 */
function clipToGrid(r, grid = GRID) {
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(grid, r.x + r.w);
  const y1 = Math.min(grid, r.y + r.h);
  return { x0, y0, x1, y1 };
}

/**
 * 两张申请共用的格区域；null 表示不相撞。
 * 同卷同面 + 双方都有正尺寸 + 横纵都正长度重叠，才返回共用区。
 * 覆盖率裁到取样范围内，使外框扫描与贴标索引对越界挪样也逐格一致。
 */
export function overlapOf(a, b) {
  if (a.roll !== b.roll || a.side !== b.side) return null;
  if (isMarker(a) || isMarker(b)) return null;
  const ca = clipToGrid(a);
  const cb = clipToGrid(b);
  const x0 = Math.max(ca.x0, cb.x0);
  const y0 = Math.max(ca.y0, cb.y0);
  const x1 = Math.min(ca.x1, cb.x1);
  const y1 = Math.min(ca.y1, cb.y1);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null; // 只贴边（=0）不算共用
  return { x0, y0, x1, y1, cells: (x1 - x0) * (y1 - y0) };
}

export function rectsConflict(a, b) {
  return overlapOf(a, b) !== null;
}

function containsRect(outer, inner) {
  const o = clipToGrid(outer);
  const i = clipToGrid(inner);
  return o.x0 <= i.x0 && o.y0 <= i.y0 && o.x1 >= i.x1 && o.y1 >= i.y1;
}

/** 构造一条规范化的冲突记录；aId 恒为字典序较小者。 */
export function makeConflict(a, b) {
  const ov = overlapOf(a, b);
  if (!ov) return null;
  const [first, second] = a.id <= b.id ? [a, b] : [b, a];
  return {
    key: `${first.id}|${second.id}`,
    aId: first.id,
    bId: second.id,
    patternId: first.patternId,
    roll: first.roll,
    side: first.side,
    cells: ov.cells,
    overlap: { x0: ov.x0, y0: ov.y0, x1: ov.x1, y1: ov.y1 },
    contains:
      containsRect(first, second) ||
      containsRect(second, first),
  };
}

function sortConflicts(list) {
  return list.sort((p, q) =>
    p.aId < q.aId ? -1 : p.aId > q.aId ? 1 : p.bId < q.bId ? -1 : p.bId > q.bId ? 1 : 0,
  );
}

// --------------------------------------------------------------------------
// 引擎一：贴标索引（每格登记归属）
// --------------------------------------------------------------------------

function patternKey(r) {
  return `${r.roll}\u0000${r.side}`;
}

export class IndexEngine {
  constructor(grid = GRID) {
    this.grid = grid;
    this.cellsPerPattern = grid * grid;
    this.records = new Map(); // id -> 记录副本（用于挪动时知道旧格）
    // patternKey -> 长度 grid*grid 的稠密数组：
    //   null = 空格；string = 只有一个纸样；Array<string> = 多个纸样共用该格。
    // 用稠密数组而非 Map<cell,Set>，按格贴标的常驻开销小得多。
    this.patternCells = new Map();
  }

  static fromRequests(requests, grid = GRID) {
    const eng = new IndexEngine(grid);
    for (const r of requests) eng.add(r);
    return eng;
  }

  _cellsOf(r) {
    if (isMarker(r)) return null;
    // 只登记落在 [0,grid) 内的格；越界部分两套引擎都按"格不存在"处理，
    // 且 register/unregister 用同一份过滤，保证对称。
    const x0 = Math.max(0, r.x);
    const y0 = Math.max(0, r.y);
    const x1 = Math.min(this.grid, r.x + r.w);
    const y1 = Math.min(this.grid, r.y + r.h);
    if (x1 <= x0 || y1 <= y0) return null;
    const cells = [];
    for (let y = y0; y < y1; y++) {
      const row = y * this.grid;
      for (let x = x0; x < x1; x++) cells.push(row + x);
    }
    return cells;
  }

  _slotsFor(r) {
    const key = patternKey(r);
    let arr = this.patternCells.get(key);
    if (!arr) { arr = new Array(this.cellsPerPattern).fill(null); this.patternCells.set(key, arr); }
    return arr;
  }

  _register(r) {
    const cells = this._cellsOf(r);
    if (!cells) return;
    const arr = this._slotsFor(r);
    for (const c of cells) {
      const cur = arr[c];
      if (cur === null) arr[c] = r.id;
      else if (typeof cur === 'string') { if (cur !== r.id) arr[c] = [cur, r.id]; }
      else if (!cur.includes(r.id)) cur.push(r.id);
    }
  }

  _unregister(r) {
    const cells = this._cellsOf(r);
    if (!cells) return;
    const arr = this.patternCells.get(patternKey(r));
    if (!arr) return;
    for (const c of cells) {
      const cur = arr[c];
      if (cur === null) continue;
      if (typeof cur === 'string') { if (cur === r.id) arr[c] = null; }
      else {
        const at = cur.indexOf(r.id);
        if (at >= 0) {
          cur.splice(at, 1);
          if (cur.length === 1) arr[c] = cur[0];
          else if (cur.length === 0) arr[c] = null;
        }
      }
    }
  }

  add(rec) {
    const copy = { id: rec.id, patternId: rec.patternId, roll: rec.roll, side: rec.side,
      x: rec.x, y: rec.y, w: rec.w, h: rec.h };
    this.records.set(copy.id, copy);
    this._register(copy);
    return copy;
  }

  remove(id) {
    const rec = this.records.get(id);
    if (!rec) return false;
    this._unregister(rec);
    this.records.delete(id);
    return true;
  }

  move(id, dx, dy) {
    const rec = this.records.get(id);
    if (!rec) return null;
    this._unregister(rec); // 挪一张：先把旧格全部撤销（要改很多格）
    rec.x += dx;
    rec.y += dy;
    this._register(rec);   // 再把新格全部登记
    return rec;
  }

  setPosition(id, x, y) {
    const rec = this.records.get(id);
    if (!rec) return null;
    return this.move(id, x - rec.x, y - rec.y);
  }

  conflicts() {
    const out = [];
    const seen = new Set();
    for (const arr of this.patternCells.values()) {
      for (let c = 0; c < arr.length; c++) {
        const slot = arr[c];
        if (slot === null || typeof slot === 'string') continue; // <2 张不可能冲突
        for (let i = 0; i < slot.length; i++) {
          for (let j = i + 1; j < slot.length; j++) {
            const a = this.records.get(slot[i]);
            const b = this.records.get(slot[j]);
            if (!a || !b) continue;
            const key = a.id <= b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
            if (seen.has(key)) continue;
            const cf = makeConflict(a, b);
            if (cf) { seen.add(key); out.push(cf); }
          }
        }
      }
    }
    return sortConflicts(out);
  }
}

// --------------------------------------------------------------------------
// 引擎二：外框扫描（保留外框，临裁时才找相交）
// --------------------------------------------------------------------------

export class FrameEngine {
  constructor() {
    this.records = new Map();          // id -> 记录副本
    this.byPattern = new Map();        // patternId -> [id]
  }

  static fromRequests(requests) {
    const eng = new FrameEngine();
    for (const r of requests) eng.add(r);
    return eng;
  }

  add(rec) {
    const copy = { id: rec.id, patternId: rec.patternId, roll: rec.roll, side: rec.side,
      x: rec.x, y: rec.y, w: rec.w, h: rec.h };
    this.records.set(copy.id, copy);
    let list = this.byPattern.get(copy.patternId);
    if (!list) { list = []; this.byPattern.set(copy.patternId, list); }
    list.push(copy.id);
    return copy;
  }

  remove(id) {
    const rec = this.records.get(id);
    if (!rec) return false;
    this.records.delete(id);
    const list = this.byPattern.get(rec.patternId);
    if (list) {
      const at = list.indexOf(id);
      if (at >= 0) list.splice(at, 1);
    }
    return true;
  }

  move(id, dx, dy) {
    const rec = this.records.get(id);
    if (!rec) return null;
    rec.x += dx; // 挪样：只改这一条外框，代价极小
    rec.y += dy;
    return rec;
  }

  setPosition(id, x, y) {
    const rec = this.records.get(id);
    if (!rec) return null;
    rec.x = x;
    rec.y = y;
    return rec;
  }

  conflicts() {
    const out = [];
    for (const ids of this.byPattern.values()) {
      for (let i = 0; i < ids.length; i++) {
        const a = this.records.get(ids[i]);
        for (let j = i + 1; j < ids.length; j++) {
          const b = this.records.get(ids[j]);
          const c = makeConflict(a, b);
          if (c) out.push(c); // 临裁现算相交
        }
      }
    }
    return sortConflicts(out);
  }
}

// --------------------------------------------------------------------------
// 库房 / 布管员
// --------------------------------------------------------------------------

let docCounter = 0;
function nextDocId(now) {
  docCounter += 1;
  return `料单-${now.toString(36)}-${docCounter.toString(36)}`;
}

/**
 * 布管员与库房单据。
 *   * 掌握哪些卷已封存；封存的卷一律退回（ROLL_SEALED）。
 *   * 被选申请只有在【整张纸样】均未相撞时才可交给布管员，否则退回（CONFLICT）。
 *   * 收下的单据按当时纸样冻结快照；此后挪样只影响新申请，已裁单据按原纸样读回。
 */
export class Warehouse {
  constructor(state = null) {
    this.sealed = new Set(state?.sealed ?? []);
    this.documents = (state?.documents ?? []).map((d) => freezeDocument(d));
    this.counter = state?.counter ?? 0;
  }

  seal(roll) { this.sealed.add(roll); }
  unseal(roll) { this.sealed.delete(roll); }
  isSealed(roll) { return this.sealed.has(roll); }

  ledger() { return this.documents; }

  current() {
    const doc = this.documents[this.documents.length - 1];
    return doc ? { roll: doc.roll, requestId: doc.requestId, documentId: doc.id } : null;
  }

  /**
   * 交出（或退回）一张申请。
   * @param {{requestId:string, requests:Map<string,object>, conflicts:Array}} ctx
   */
  submit({ requestId, requests, conflicts, now = Date.now() }) {
    const req = requests.get(requestId);
    if (!req) return { ok: false, code: 'UNKNOWN_REQUEST' };
    if (this.sealed.has(req.roll)) {
      return { ok: false, code: 'ROLL_SEALED', roll: req.roll, requestId };
    }

    // 整张纸样（同卷同面）不得有任何冲突。
    const members = [];
    for (const r of requests.values()) {
      if (r.patternId === req.patternId) members.push(r);
    }
    const memberIds = new Set(members.map((r) => r.id));
    const involved = conflicts.filter((c) => memberIds.has(c.aId) || memberIds.has(c.bId));
    if (involved.length > 0) {
      return { ok: false, code: 'CONFLICT', requestId, patternId: req.patternId, conflicts: involved };
    }

    this.counter += 1;
    const document = freezeDocument({
      id: nextDocId(now),
      requestId,
      patternId: req.patternId,
      roll: req.roll,
      side: req.side,
      at: now,
      // 按原纸样冻结快照：读回的是此刻的坐标，日后再挪也改不了它。
      snapshot: members.map((r) => ({
        id: r.id, roll: r.roll, side: r.side, no: r.no,
        x: r.x, y: r.y, w: r.w, h: r.h, note: r.note,
      })),
    });
    this.documents.push(document);
    return { ok: true, document };
  }

  toJSON() {
    return {
      sealed: [...this.sealed],
      counter: this.counter,
      documents: this.documents.map((d) => ({
        id: d.id, requestId: d.requestId, patternId: d.patternId,
        roll: d.roll, side: d.side, at: d.at,
        snapshot: d.snapshot.map((s) => ({ ...s })),
      })),
    };
  }

  static fromJSON(json) {
    return new Warehouse(json ?? null);
  }
}

function freezeDocument(doc) {
  const snapshot = Object.freeze((doc.snapshot ?? []).map((s) => Object.freeze({ ...s })));
  return Object.freeze({ ...doc, snapshot });
}

// --------------------------------------------------------------------------
// 裁样席：把试卷、两套引擎、库房串起来
// --------------------------------------------------------------------------

export class Seat {
  constructor({ sheet = null, requests = null, strategy = 'index', warehouse = null } = {}) {
    if (!sheet && !requests) sheet = buildTestSheet();
    this.sheet = sheet || { grid: GRID, rolls: ROLLS.slice(), sides: SIDES.slice(), patterns: [], requests: requests || [] };
    this.strategy = strategy === 'segments' ? 'segments' : 'index';
    const source = requests || this.sheet.requests;
    this.requests = new Map();
    for (const r of source) this.requests.set(r.id, { ...r });
    this.index = IndexEngine.fromRequests(this.requests.values(), this.sheet.grid || GRID);
    this.segments = FrameEngine.fromRequests(this.requests.values());
    this.warehouse = warehouse || new Warehouse();
  }

  patternIdOf(requestId) {
    return this.requests.get(requestId)?.patternId ?? null;
  }

  listRequests() { return [...this.requests.values()]; }

  patternRequests(patternId) {
    return this.listRequests().filter((r) => r.patternId === patternId);
  }

  engineFor(strategy) {
    return strategy === 'segments' ? this.segments : this.index;
  }

  /** 指定策略的冲突清单。 */
  conflictsFor(strategy = this.strategy) {
    return this.engineFor(strategy).conflicts();
  }

  /** 两套引擎同时算，返回对比与各自的耗时（毫秒）。 */
  conflictsBoth() {
    const t0 = nowMs();
    const index = this.index.conflicts();
    const t1 = nowMs();
    const segments = this.segments.conflicts();
    const t2 = nowMs();
    return {
      index, segments,
      indexMs: t1 - t0,
      segmentsMs: t2 - t1,
      agree: sameConflictSet(index, segments),
    };
  }

  setStrategy(strategy) {
    this.strategy = strategy === 'segments' ? 'segments' : 'index';
    return this.strategy;
  }

  /** 挪动一张申请（整格），两套引擎保持同步。 */
  moveRequest(id, dx, dy) {
    const req = this.requests.get(id);
    if (!req) return null;
    req.x += dx;
    req.y += dy;
    this.index.move(id, dx, dy);
    this.segments.move(id, dx, dy);
    return req;
  }

  setPosition(id, x, y) {
    const req = this.requests.get(id);
    if (!req) return null;
    const dx = x - req.x;
    const dy = y - req.y;
    return this.moveRequest(id, dx, dy);
  }

  conflictsOfRequestIds() {
    const set = new Set();
    for (const c of this.conflictsFor()) { set.add(c.aId); set.add(c.bId); }
    return set;
  }

  /** 交给布管员（当前策略的冲突清单作为判定依据，两套引擎一致）。 */
  submit(requestId) {
    return this.warehouse.submit({
      requestId,
      requests: this.requests,
      conflicts: this.conflictsFor(),
    });
  }

  sealRoll(roll) { this.warehouse.seal(roll); }
  unsealRoll(roll) { this.warehouse.unseal(roll); }
  isRollSealed(roll) { return this.warehouse.isSealed(roll); }
  ledger() { return this.warehouse.ledger(); }
}

function nowMs() {
  return typeof performance !== 'undefined' && performance.now
    ? performance.now()
    : Date.now();
}

/** 两套引擎的冲突集合是否完全相同（按规范 key）。 */
export function sameConflictSet(a, b) {
  if (a.length !== b.length) return false;
  const ka = a.map((c) => c.key).join('\n');
  const kb = b.map((c) => c.key).join('\n');
  return ka === kb;
}

/**
 * 独立参考实现（O(n²) 逐对比较，只走几何判定，不借助任何引擎）。
 * 供校验脚本在随机/边界用例上对拍两套引擎，绝不进入浏览器主路径。
 */
export function oracleConflicts(requests) {
  const out = [];
  for (let i = 0; i < requests.length; i++) {
    for (let j = i + 1; j < requests.length; j++) {
      const c = makeConflict(requests[i], requests[j]);
      if (c) out.push(c);
    }
  }
  return sortConflicts(out);
}
