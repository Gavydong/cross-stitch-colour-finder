/* 十字绣图纸 PDF 解析器：只用固定规则读 PDF 里的符号、线条和色块，不调用任何 AI。
   依赖 pdf.js 3.11.174（浏览器里是 window.pdfjsLib，测试时是 Node 版）。

   给用户看的话都不在这里写：报错只给代号（code），提示只给 { id, 参数 }，由网页按当前语言显示。

   认符号靠“画出来的形状 + 颜色”，不靠字符编码：同一份图纸经过不同软件另存后，
   同一个符号的编码常常不一样，但形状不变。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.createXSParser = factory;
})(typeof self !== 'undefined' ? self : this, function (pdfjsLib) {
  'use strict';
  const OPS = pdfjsLib.OPS;
  const EMPTY = 0xffff;
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const hex = c => (c >>> 0).toString(16).padStart(6, '0');
  const isNum = t => /^\d+$/.test(t);
  const alpha = x => /^[A-Za-z][A-Za-z.&'-]{1,14}$/.test(x);
  const numeric = x => /^[\d.]+$/.test(x);
  const isCode = x => /^(?:[A-Za-z]{0,3}\d{1,5}[A-Za-z]{0,2}|white|blanc|ecru|snow)$/i.test(x);
  const BRANDS = /^(DMC|Anchor|Madeira|Cosmo|Olympus|Sullivans|Riolis|Gamma|CXC|JPC|Venus|Kreinik|Mill|Weeks|Classic)$/i;
  const autoColour = i => { const h = (i * 137.508) % 360, sat = 0.55, li = 0.42 + 0.22 * ((i * 7) % 3) / 2, f = n => { const k = (n + h / 30) % 12, a = sat * Math.min(li, 1 - li); return Math.round(255 * (li - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }; return f(0) + f(8) + f(4); };
  const mode = arr => { const m = new Map(); let best, bn = 0; for (const v of arr) { const n = (m.get(v) || 0) + 1; m.set(v, n); if (n > bn) { bn = n; best = v; } } return { value: best, n: bn, total: arr.length }; };
  const median = a => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
  const ROT = [[1, 0, 0, 1, 0, 0], [0, 1, -1, 0, 0, 0], [-1, 0, 0, -1, 0, 0], [0, -1, 1, 0, 0, 0]];   /* 旋转 0/90/180/270 度 */
  const rotOf = G => ((Math.round(Math.atan2(G[1], G[0]) / (Math.PI / 2)) % 4) + 4) % 4;
  class XSError extends Error { constructor(code, msg, info) { super(msg); this.code = code; this.info = info || null; } }

  /* 把 pdf.js 给的字形绘制指令还原成轮廓（单位：字号 = 1，y 向下） */
  function outlineOf(cmds) {
    let m = [1, 0, 0, 1, 0, 0]; const st = [], ops = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const P = (x, y) => { const p = ap(m, x, y); if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; return p; };
    for (const c of cmds) {
      const a = c.args || [];
      switch (c.cmd) {
        case 'save': st.push(m); break;
        case 'restore': if (st.length) m = st.pop(); break;
        case 'transform': m = mul(m, a); break;
        case 'translate': m = mul(m, [1, 0, 0, 1, a[0], a[1]]); break;
        case 'scale': { const s = a.map(v => v === 'size' ? 1 : v === '-size' ? -1 : +v); m = mul(m, [s[0], 0, 0, s[1], 0, 0]); break; }
        case 'moveTo': ops.push(['M', P(a[0], a[1])]); break;
        case 'lineTo': ops.push(['L', P(a[0], a[1])]); break;
        case 'quadraticCurveTo': ops.push(['Q', P(a[0], a[1]), P(a[2], a[3])]); break;
        case 'bezierCurveTo': ops.push(['C', P(a[0], a[1]), P(a[2], a[3]), P(a[4], a[5])]); break;
        case 'closePath': ops.push(['Z']); break;
      }
    }
    if (!ops.length || !(x1 > x0) && !(y1 > y0)) return null;
    let sig = '';
    for (const op of ops) { sig += op[0]; for (let i = 1; i < op.length; i++) sig += Math.round(op[i][0] * 500) + ',' + Math.round(op[i][1] * 500) + ';'; }
    return { ops, box: [x0, y0, x1, y1], sig };
  }

  /* 读一页：得到每个字形（形状、颜色、位置）、填充的小色块、水平/竖直线段。
     整页内容如果是横着或倒着放的（经过手机“打印/存储为 PDF”后常见），先转正。 */
  async function scanPage(page, sigIds) {
    const vp = page.getViewport({ scale: 1 });
    const ol = await page.getOperatorList();
    const fn = ol.fnArray, ar = ol.argsArray, objs = page.commonObjs;
    const fonts = new Map();
    for (let i = 0; i < fn.length; i++) {
      let ref = null;
      if (fn[i] === OPS.setFont) ref = ar[i][0];
      else if (fn[i] === OPS.setGState) for (const kv of ar[i][0]) if (kv[0] === 'Font') ref = kv[1][0];
      if (ref && !fonts.has(ref)) fonts.set(ref, null);
    }
    for (const ref of fonts.keys()) fonts.set(ref, await new Promise(res => { let done = false; const t = setTimeout(() => { if (!done) { done = true; res(null); } }, 4000); try { objs.get(ref, f => { if (!done) { done = true; clearTimeout(t); res(f); } }); } catch (e) { clearTimeout(t); res(null); } }));

    let glyphs = [], fills = [], segs = [];
    let hasImage = false;
    let s = { ctm: vp.transform.slice(), fill: 0, stroke: 0, font: null, size: 0, dir: 1, fm0: 0.001, cs: 0, ws: 0, hs: 1, lead: 0, rise: 0, tm: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lx: 0, ly: 0 };
    const stack = [];
    let path = [];
    const setFont = (ref, size) => { const f = fonts.get(ref) || null; s.font = f; s.fm0 = f && f.fontMatrix ? f.fontMatrix[0] : 0.001; if (size < 0) { s.size = -size; s.dir = -1; } else { s.size = size; s.dir = 1; } };
    const moveText = (x, y) => { s.x = s.lx += x; s.y = s.ly += y; };
    const paint = (doFill, doStroke, close) => {
      for (const sp of path) {
        if (close) sp.closed = true;
        const n = sp.pts.length; if (n < 2) continue;
        if (doStroke) { const m = sp.closed ? n : n - 1; for (let i = 0; i < m; i++) segs.push([sp.pts[i], sp.pts[(i + 1) % n]]); }
        if (doFill && !sp.curved && n >= 3 && n <= 5) {
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const p of sp.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
          if (x1 - x0 < 1.2 && y1 - y0 > 4) segs.push([[(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1]]);          /* 细长的填充矩形当作线 */
          else if (y1 - y0 < 1.2 && x1 - x0 > 4) segs.push([[x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2]]);
          else fills.push({ a: [x0, y0], b: [x1, y1], col: s.fill });
        }
      }
      path = [];
    };
    for (let i = 0; i < fn.length; i++) {
      const a = ar[i];
      switch (fn[i]) {
        case OPS.save: stack.push(Object.assign({}, s, { tm: s.tm.slice(), ctm: s.ctm.slice() })); break;
        case OPS.restore: if (stack.length) s = stack.pop(); break;
        case OPS.transform: s.ctm = mul(s.ctm, a); break;
        case OPS.paintFormXObjectBegin: stack.push(Object.assign({}, s, { tm: s.tm.slice(), ctm: s.ctm.slice() })); if (Array.isArray(a[0]) && a[0].length === 6) s.ctm = mul(s.ctm, a[0]); break;
        case OPS.paintFormXObjectEnd: if (stack.length) s = stack.pop(); break;
        case OPS.setFillRGBColor: s.fill = (a[0] << 16 | a[1] << 8 | a[2]) >>> 0; break;
        case OPS.setStrokeRGBColor: s.stroke = (a[0] << 16 | a[1] << 8 | a[2]) >>> 0; break;
        case OPS.setGState: for (const kv of a[0]) if (kv[0] === 'Font') setFont(kv[1][0], kv[1][1]); break;
        case OPS.beginText: s.tm = [1, 0, 0, 1, 0, 0]; s.x = s.y = s.lx = s.ly = 0; break;
        case OPS.setFont: setFont(a[0], a[1]); break;
        case OPS.setTextMatrix: s.tm = [a[0], a[1], a[2], a[3], a[4], a[5]]; s.x = s.y = s.lx = s.ly = 0; break;
        case OPS.moveText: moveText(a[0], a[1]); break;
        case OPS.setLeadingMoveText: s.lead = -a[1]; moveText(a[0], a[1]); break;
        case OPS.setLeading: s.lead = -a[0]; break;
        case OPS.nextLine: moveText(0, s.lead); break;
        case OPS.setCharSpacing: s.cs = a[0]; break;
        case OPS.setWordSpacing: s.ws = a[0]; break;
        case OPS.setHScale: s.hs = a[0] / 100; break;
        case OPS.setTextRise: s.rise = a[0]; break;
        case OPS.showText: {
          const f = s.font; if (!f || !s.size || f.isType3Font) break;
          const hsc = s.hs * s.dir;
          const M = mul(mul(mul(s.ctm, s.tm), [1, 0, 0, 1, s.x, s.y + s.rise]), [hsc, 0, 0, s.dir > 0 ? -1 : 1, 0, 0]);
          const was = s.size * s.fm0, vert = !!f.vertical;
          let X = 0;
          for (const g of a[0]) {
            if (typeof g === 'number') { X += (vert ? 1 : -1) * g * s.size / 1000; continue; }
            const cw = g.width * was + ((g.isSpace ? s.ws : 0) + s.cs) * s.dir;
            if (!vert) glyphs.push({ u: g.unicode == null ? '' : String(g.unicode), k: (f.loadedName || f.name || '') + '\u0001' + g.fontChar, fn: f.name || '', we: g.width * s.fm0, col: s.fill, G: mul(M, [s.size, 0, 0, s.size, X, 0]), adv: g.width * was * Math.hypot(M[0], M[1]), sz: s.size * Math.hypot(M[2], M[3]) });
            X += cw;
          }
          if (vert) s.y -= X; else s.x += X * hsc;
          break;
        }
        case OPS.constructPath: {
          const ops = a[0], c = a[1]; let j = 0, cur = null;
          const start = (x, y) => { cur = { pts: [ap(s.ctm, x, y)], closed: false, curved: false }; path.push(cur); };
          for (const op of ops) {
            if (op === OPS.rectangle) { const x = c[j++], y = c[j++], w = c[j++], h = c[j++]; start(x, y); cur.pts.push(ap(s.ctm, x + w, y), ap(s.ctm, x + w, y + h), ap(s.ctm, x, y + h)); cur.closed = true; cur = null; }
            else if (op === OPS.moveTo) start(c[j++], c[j++]);
            else if (op === OPS.lineTo) { const x = c[j++], y = c[j++]; if (!cur) start(x, y); else cur.pts.push(ap(s.ctm, x, y)); }
            else if (op === OPS.curveTo) { j += 4; const x = c[j++], y = c[j++]; if (cur) { cur.pts.push(ap(s.ctm, x, y)); cur.curved = true; } }
            else if (op === OPS.curveTo2 || op === OPS.curveTo3) { j += 2; const x = c[j++], y = c[j++]; if (cur) { cur.pts.push(ap(s.ctm, x, y)); cur.curved = true; } }
            else if (op === OPS.closePath) { if (cur) cur.closed = true; }
          }
          break;
        }
        case OPS.stroke: paint(false, true, false); break;
        case OPS.closeStroke: paint(false, true, true); break;
        case OPS.fill: case OPS.eoFill: paint(true, false, false); break;
        case OPS.fillStroke: case OPS.eoFillStroke: paint(true, true, false); break;
        case OPS.closeFillStroke: case OPS.closeEOFillStroke: paint(true, true, true); break;
        case OPS.endPath: path = []; break;
        case OPS.paintImageXObject: case OPS.paintJpegXObject: case OPS.paintInlineImageXObject: case OPS.paintImageXObjectRepeat: hasImage = true; break;
      }
    }
    /* 字形轮廓 → 形状编号 */
    const outlines = new Map();
    for (const g of glyphs) {
      let o = outlines.get(g.k);
      if (o === undefined) {
        o = null;
        try { const id = g.k.replace('\u0001', '_path_'); if (objs.has(id)) o = outlineOf(objs.get(id)); } catch (e) { o = null; }
        if (o) { let id = sigIds.get(o.sig); if (id === undefined) { id = sigIds.size; sigIds.set(o.sig, id); } o.id = id; }
        outlines.set(g.k, o);
      }
      g.o = o;
      const vis = !!(g.u && g.u.trim());
      g.sp = !o && !vis;                                   /* 没有轮廓也不是可见字符：空格 */
      if (o) g.sid = o.id;
      else if (vis) { const t = 'T:' + g.fn + ':' + g.u; let id = sigIds.get(t); if (id === undefined) { id = sigIds.size; sigIds.set(t, id); } g.sid = id; }   /* 字体没内嵌、拿不到形状时，按“字体 + 字符”认 */
    }
    /* 整页转正 */
    const rc = [0, 0, 0, 0]; for (const g of glyphs) if (!g.sp) rc[rotOf(g.G)]++;
    const k = rc.indexOf(Math.max(...rc));
    let N = ROT[(4 - k) % 4], w = vp.width, h = vp.height;
    if (k) {
      const cs = [[0, 0], [w, 0], [0, h], [w, h]].map(p => ap(N, p[0], p[1]));
      const mx = Math.min(...cs.map(p => p[0])), my = Math.min(...cs.map(p => p[1]));
      N = [N[0], N[1], N[2], N[3], -mx, -my];
      w = Math.max(...cs.map(p => p[0])) - mx; h = Math.max(...cs.map(p => p[1])) - my;
    }
    const hs = [], vs = [];
    for (const sg of segs) {
      const a = ap(N, sg[0][0], sg[0][1]), b = ap(N, sg[1][0], sg[1][1]);
      if (Math.abs(a[1] - b[1]) < 0.02 && Math.abs(a[0] - b[0]) > 0.5) hs.push({ y: (a[1] + b[1]) / 2, x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]) });
      else if (Math.abs(a[0] - b[0]) < 0.02 && Math.abs(a[1] - b[1]) > 0.5) vs.push({ x: (a[0] + b[0]) / 2, y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) });
    }
    fills = fills.map(f => { const a = ap(N, f.a[0], f.a[1]), b = ap(N, f.b[0], f.b[1]); const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]); return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, col: f.col }; });
    for (const g of glyphs) {
      g.G = mul(N, g.G); g.rot = rotOf(g.G);
      const org = ap(g.G, 0, 0); g.x = org[0]; g.y = org[1];
      const c = g.o ? ap(g.G, (g.o.box[0] + g.o.box[2]) / 2, (g.o.box[1] + g.o.box[3]) / 2) : ap(g.G, g.we / 2, -0.35); g.cx = c[0]; g.cy = c[1];
    }
    return { glyphs, fills, hs, vs, hasImage, w, h, turned: k };
  }

  /* 把同一基线上挨着的字形拼成词；竖排的数字（页边行号）按它自己的方向拼 */
  function wordsOf(glyphs) {
    const out = [];
    for (let r = 0; r < 4; r++) {
      const inv = ROT[(4 - r) % 4], fwd = ROT[r];
      const gs = glyphs.filter(g => g.rot === r && (!g.sp || g.u)).map(g => { const p = ap(inv, g.x, g.y); return { g, x: p[0], y: p[1] }; }).sort((a, b) => (Math.round(a.y * 2) - Math.round(b.y * 2)) || (a.x - b.x));
      let w = null, pe = 0;
      for (const e of gs) {
        const g = e.g, gap = w ? e.x - pe : 0;
        if (g.u && !g.u.trim()) { if (g.o) out.push({ t: ' ', x0: e.x, x1: e.x + g.adv, y: e.y, s: g.sz, col: g.col, g, n: 1, rot: r, ws: true }); if (w && e.x > pe - 0.25 * g.sz) w = null; continue; }   /* 空格：断词 */
        if (w && Math.abs(e.y - w.y) < 0.3 * g.sz && Math.abs(g.sz - w.s) < 0.2 * w.s && gap < 0.33 * g.sz && gap > -0.6 * g.sz) { w.t += g.u || '\ufffd'; w.x1 = e.x + g.adv; w.n++; }
        else { w = { t: g.u || '\ufffd', x0: e.x, x1: e.x + g.adv, y: e.y, s: g.sz, col: g.col, g, n: 1, rot: r }; out.push(w); }
        pe = e.x + g.adv;
      }
    }
    for (const q of out) { const c = ap(ROT[q.rot], (q.x0 + q.x1) / 2, q.y - 0.36 * q.s); q.cx = c[0]; q.cy = c[1]; }
    return out;
  }
  function rowsOf(words) {
    const ws = words.filter(w => w.rot === 0 && !w.ws).sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const rows = []; let r = null;
    for (const w of ws) { if (r && Math.abs(w.y - r.y) < 2.2) r.w.push(w); else { r = { y: w.y, w: [w] }; rows.push(r); } }
    for (const q of rows) q.w.sort((a, b) => a.x0 - b.x0);
    return rows;
  }

  /* 在线段里找等间距的网格线（中间夹着别的线也不怕） */
  function progression(vals) {
    const xs = []; for (const v of vals.slice().sort((a, b) => a - b)) if (!xs.length || v - xs[xs.length - 1] > 0.05) xs.push(v);
    if (xs.length < 5) return null;
    const d = []; for (let i = 1; i < xs.length; i++) d.push(xs[i] - xs[i - 1]);
    const p0 = mode(d.filter(v => v >= 2).map(v => Math.round(v * 50) / 50)).value; if (!p0) return null;
    const near = d.filter(v => Math.abs(v - p0) < 0.03); const p = near.reduce((a, b) => a + b, 0) / near.length;
    const tol = 0.06 * p;
    let on = [];
    for (const ref of xs) { const c = xs.filter(x => Math.abs((x - ref) - Math.round((x - ref) / p) * p) < tol); if (c.length > on.length) on = c; }
    let best = null, st = 0;
    for (let i = 1; i <= on.length; i++) if (i === on.length || on[i] - on[i - 1] > 3.2 * p) { if (!best || i - st > best.n) best = { i0: st, n: i - st }; st = i; }
    if (!best || best.n < 5) return null;
    const a = on[best.i0], b = on[best.i0 + best.n - 1], n = Math.round((b - a) / p) + 1;
    return { a, b, n, pitch: (b - a) / (n - 1) };
  }
  function findLattice(pg) {
    const X = progression(pg.vs.filter(v => v.y1 - v.y0 > 20).map(v => v.x)), Y = progression(pg.hs.filter(h => h.x1 - h.x0 > 20).map(h => h.y));
    if (!X || !Y || Math.abs(X.pitch - Y.pitch) > 0.04 * X.pitch) return null;
    return { x0: X.a, y0: Y.a, pitch: (X.pitch + Y.pitch) / 2, nc: X.n - 1, nr: Y.n - 1, x1: X.b, y1: Y.b };
  }
  /* 页边的数字（每 10 格一个）→ 这一页第一列/第一行在整幅图里的序号 */
  function axisVote(vals) {
    if (vals.length < 1) return null;
    const m = median(vals), fr = m - Math.floor(m);
    const off = fr > 0.3 && fr < 0.7 ? 0.5 : 0;                      /* 数字对着格子中间还是对着线 */
    const v = mode(vals.map(x => Math.round(x - off)));
    return v.n >= Math.max(1, 0.6 * v.total) ? v.value : null;
  }

  async function parse(data, onProgress) {
    const say = onProgress || (() => { });
    let doc;
    try { doc = await pdfjsLib.getDocument({ data, disableFontFace: true, isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise; }
    catch (e) { throw new XSError('BAD_PDF', '这个文件打不开，可能不是 PDF 或文件已损坏。', String(e && e.message || e)); }
    const NP = doc.numPages;
    const sigIds = new Map(), keyIds = new Map(), keySig = [], keyCol = [], keySample = [], keyU = [];
    const keyOf = (sig, col, u) => { const s = sig + '|' + col; let k = keyIds.get(s); if (k === undefined) { k = keySig.length; keyIds.set(s, k); keySig.push(sig); keyCol.push(col); keySample.push(null); keyU.push(u); } return k; };
    const charts = [], cands = [], tableRows = [], warnings = [];
    let title = null, headTitle = null, sizeText = null, imagePages = 0, textGlyphs = 0;

    const scanLegend = (p, words, fills, pageW) => {
    /* 图例候选：小色块 + 右边紧挨着的单个符号 + 同一行（或紧接着的下一行）右边的文字。
       表格式（序号/色块/符号/线号，多栏）和列表式（色块/符号/股数/品牌/线号/色名）都按这个规则读 */
    const sw = fills.filter(f => f.w >= 4 && f.w <= 30 && f.h >= 4 && f.h <= 30 && f.w / f.h > 0.6 && f.w / f.h < 1.7);
    if (sw.length >= 3) {
      const cols = [];
      for (const q of sw.slice().sort((a, b) => a.x0 - b.x0)) { const c = cols[cols.length - 1]; if (c && q.x0 - c.x < 3) c.items.push(q); else cols.push({ x: q.x0, items: [q] }); }
      const singles = words.filter(w => w.n === 1 && w.rot === 0);
      cols.forEach((col, ci) => {
        const its = [];
        for (const q of col.items.sort((a, b) => a.cy - b.cy)) {
          if (its.length && q.cy - its[its.length - 1].q.cy < 1) continue;            /* 同一个色块画了两遍 */
          let sym = null, sp = 9, sd = 0;
          for (const w of singles) {
            const g = w.g; if (Math.abs(g.cy - q.cy) > 0.6 * Math.max(q.h, g.sz)) continue;
            let pr, d;
            if (g.cx >= q.x0 && g.cx <= q.x1 + 0.5) { pr = 0; d = Math.abs(g.cx - q.cx); }                 /* 符号画在色块里 */
            else if (g.cx > q.x1 && g.cx < q.x1 + 6 * q.w) { pr = 1; d = g.cx - q.x1; }                   /* 色块右边 */
            else if (g.cx < q.x0 && g.cx > q.x0 - 3 * q.w) { pr = 2; d = q.x0 - g.cx; }                   /* 色块左边 */
            else continue;
            if (pr < sp || pr === sp && d < sd) { sym = w; sp = pr; sd = d; }
          }
          if (sym) its.push({ q, sym, xt: Math.max(sym.x1, q.x1), rows: [] });
        }
        if (!its.length) return;
        const dy = []; for (let j = 1; j < its.length; j++) dy.push(its[j].q.cy - its[j - 1].q.cy);
        const lh = dy.length ? Math.min(...dy) : its[0].q.h * 1.4;
        const xr = ci + 1 < cols.length ? cols[ci + 1].x : pageW;
        const xl = Math.min(...its.map(e => e.xt));
        for (const r of rowsOf(words.filter(w => w.cx > xl && w.cx < xr && !/^\d+\.$/.test(w.t)))) {
          const cy = r.w[0].cy; let best = null, bd = Infinity;
          for (const e of its) { const s = cy - e.q.cy, d = Math.abs(s); if (s >= -0.75 * lh && s <= 1.5 * lh && d < bd - 0.25 * lh) { bd = d; best = e; } }   /* 差不多远时归上面那个色块 */
          if (!best) continue;
          const ws = r.w.filter(w => w !== best.sym && w.x0 > best.xt - 0.1), ts = [];
          for (let j = 0; j < ws.length; j++) { if (j && ws[j].x0 - ws[j - 1].x1 > 5 * ws[j].s) break; ts.push(ws[j].t); }      /* 隔得很远的是别的内容 */
          if (ts.length) best.rows.push(ts);
        }
        for (const e of its) if (e.rows.length) cands.push({ sig: e.sym.g.sid, col: e.sym.g.col, u: e.sym.g.u, lines: e.rows, rgb: hex(e.q.col), p, x: col.x, y: e.q.cy });
      });
    }
    };

    for (let p = 1; p <= NP; p++) {
      say({ stage: 'read', page: p, pages: NP });
      await new Promise(r => setTimeout(r, 0));          /* 让出一下，界面才能刷新进度 */
      const page = await doc.getPage(p);
      const pg = await scanPage(page, sigIds);
      if (pg.hasImage) imagePages++;
      textGlyphs += pg.glyphs.length;
      const lat = findLattice(pg);
      let isChart = false;
      if (lat && lat.nc >= 4 && lat.nr >= 4) {
        const inside = [], outside = [];
        for (const g of pg.glyphs) {
          if (g.sp) { if (g.u) outside.push(g); continue; }
          const fx = (g.cx - lat.x0) / lat.pitch, fy = (g.cy - lat.y0) / lat.pitch;
          if (fx >= 0 && fx < lat.nc && fy >= 0 && fy < lat.nr) { g.c = Math.floor(fx); g.r = Math.floor(fy); inside.push(g); } else outside.push(g);
        }
        const plaus = inside.filter(g => g.rot === 0 && g.sz > 0.45 * lat.pitch && g.sz < 1.45 * lat.pitch);
        if (plaus.length >= Math.min(20, 0.3 * lat.nc * lat.nr)) {
          isChart = true;
          /* 先记下每格里出现的符号（形状 + 颜色 + 大小），等图例读完再决定哪个算数 */
          const n = plaus.length, cell = new Uint32Array(n), key = new Uint32Array(n), size = new Float32Array(n);
          plaus.forEach((g, i) => {
            const k = keyOf(g.sid, g.col, g.u); cell[i] = g.r * lat.nc + g.c; key[i] = k; size[i] = g.sz / lat.pitch;
            if (!keySample[k]) keySample[k] = g.o ? { G: g.G, ops: g.o.ops, ox: lat.x0 + g.c * lat.pitch, oy: lat.y0 + g.r * lat.pitch, pitch: lat.pitch } : { ch: g.u };
          });
          const words = wordsOf(outside);
          const cv = [], rv = [];
          for (const w of words) {
            if (!isNum(w.t)) continue; const v = +w.t;
            if (w.cy < lat.y0 + 0.2 * lat.pitch && w.cy > lat.y0 - 2.2 * lat.pitch - 6 && w.cx > lat.x0 - lat.pitch && w.cx < lat.x1 + lat.pitch) cv.push(v - (w.cx - lat.x0) / lat.pitch);
            else if (w.cx < lat.x0 + 0.2 * lat.pitch && w.cx > lat.x0 - 3 * lat.pitch - 14 && w.cy > lat.y0 - lat.pitch && w.cy < lat.y1 + lat.pitch) rv.push(v - (w.cy - lat.y0) / lat.pitch);
          }
          let label = null;
          for (const r of rowsOf(words.filter(w => w.rot === 0 && w.y < lat.y0 - 2))) {
            for (let j = r.w.length - 1; j > 0; j--) if (r.w[j].x0 - r.w[j - 1].x1 < 0.12 * r.w[j].s && Math.abs(r.w[j].s - r.w[j - 1].s) < 0.5) { r.w[j - 1] = Object.assign({}, r.w[j - 1], { t: r.w[j - 1].t + r.w[j].t, x1: r.w[j].x1 }); r.w.splice(j, 1); }
            const i = r.w.findIndex(x => /^page$/i.test(x.t));
            if (i >= 0 && r.w[i + 1] && isNum(r.w[i + 1].t)) {
              label = r.w[i + 1].t;
              const nm = []; for (let j = i + 2; j < r.w.length; j++) { if (r.w[j].x0 - r.w[j - 1].x1 > 2.5 * r.w[j].s || /^\(\d+\)$/.test(r.w[j].t)) break; nm.push(r.w[j].t); }
              if (nm.length && !headTitle) headTitle = nm.join(' ');
            }
          }
          charts.push({ pdf: p, nc: lat.nc, nr: lat.nr, cell, key, size, c0: axisVote(cv), r0: axisVote(rv), label });
          const m = 0.5 * lat.pitch;   /* 小图常把图例放在同一页：网格以外的部分也找一遍 */
          scanLegend(p, words, pg.fills.filter(f => f.x1 < lat.x0 - m || f.x0 > lat.x1 + m || f.y1 < lat.y0 - m || f.y0 > lat.y1 + m), pg.w);
        }
      }
      if (!isChart) {
        const words = wordsOf(pg.glyphs);
        const rows = rowsOf(words);
        for (const r of rows) {
          const t = r.w.map(w => w.t); tableRows.push({ p, t });
          const i = t.findIndex(x => /^name:?$/i.test(x) || /名称[:：]?$/.test(x));
          if (i >= 0 && i <= 1 && t.length > i + 1 && !title) title = t.slice(i + 1).join(' ').replace(/^[:：]\s*/, '');
        }
        for (const w of words) { if (w.rot) continue; const mm = /^(\d+)w[xX×*](\d+)h$/.exec(w.t); if (mm && !sizeText) sizeText = { w: +mm[1], h: +mm[2], y: w.y, p }; const m = /^(\d+)w$/i.exec(w.t); if (m && !sizeText) sizeText = { w: +m[1], y: w.y, p }; const m2 = /^(\d+)h$/i.exec(w.t); if (m2 && sizeText && !sizeText.h && sizeText.p === p && Math.abs(w.y - sizeText.y) < 3) sizeText.h = +m2[1]; }
        scanLegend(p, words, pg.fills, pg.w);
      }
      page.cleanup();
    }
    say({ stage: 'build' });

    if (!charts.length) {
      if (textGlyphs < 50 && imagePages) throw new XSError('SCANNED', '这份 PDF 是扫描件或图片，里面没有可读取的符号。目前只支持由绣图软件直接导出的 PDF。', { pages: NP, imagePages });
      throw new XSError('NO_CHART', '没有在这份 PDF 里找到带符号的图纸网格。', { pages: NP, textGlyphs, imagePages });
    }

    /* 读图例每一行的文字。常见三种写法：“[股数] 品牌 线号 色名”、“线号 [色名]”、只有线号（合股时上下两行） */
    const names = new Map(), lead = [];
    const split = line => { const toks = [], st = []; for (const tk of line) { const m = /^(.*?)\((\d+)\)$/.exec(tk); if (m) { if (m[1]) toks.push(m[1]); st.push(+m[2]); } else toks.push(tk); } return { toks, st }; };
    const brandAt = t => t.length >= 2 && alpha(t[0]) && isCode(t[1]) ? 0 : t.length >= 3 && isNum(t[0]) && alpha(t[1]) && isCode(t[2]) ? 1 : -1;
    let nLines = 0;
    for (const c of cands) for (const line of c.lines) { nLines++; const t = split(line).toks, j = brandAt(t); if (j >= 0) lead.push(t[j]); }
    let brand = '';
    if (lead.length) { const m = mode(lead); if (BRANDS.test(m.value) || (m.n >= 3 && m.n >= 0.6 * nLines)) brand = m.value; }
    for (const c of cands) {
      c.codes = []; c.strands = []; c.names = [];
      for (const line of c.lines) {
        const { toks, st } = split(line); c.strands.push(...st);
        const j = brandAt(toks);
        if (j >= 0 && (toks[j] === brand || BRANDS.test(toks[j]))) {
          if (j) c.strands.push(+toks[0]);
          c.codes.push((toks[j] !== brand ? toks[j] + ' ' : '') + toks[j + 1]); c.names.push(toks.slice(j + 2).join(' '));
        } else if (toks.length && isCode(toks[0])) {
          const rest = toks.slice(1);
          if (rest.length && rest.every(x => /\d/.test(x) && isCode(x))) { c.codes.push(...toks); rest.forEach(() => c.names.push('')); c.names.push(''); }   /* 一行里并排几个线号 */
          else { c.codes.push(toks[0]); c.names.push(rest.join(' ')); }
        } else { const cs = toks.filter(x => /\d/.test(x) && isCode(x)); if (cs.length) cs.forEach(x => { c.codes.push(x); c.names.push(''); }); else if (!c.codes.length && toks.length) { c.codes.push(toks.join(' ').slice(0, 24)); c.names.push(''); } }
      }
    }
    if (!brand) { const bs = []; for (const r of tableRows) for (const x of r.t) if (BRANDS.test(x)) bs.push(x); if (bs.length) brand = mode(bs).value; }
    for (const c of cands) c.codes.forEach((code, i) => { if (c.names[i] && !names.has(code)) names.set(code, c.names[i]); });

    /* 哪些页是真正的图例：每次挑能对上最多图纸符号的那一页，直到对不上新的为止 */
    const need = new Set(); for (const c of charts) for (let i = 0; i < c.key.length; i++) need.add(c.key[i]);
    for (const c of cands) { const s = c.sig + '|' + c.col; c.k = keyIds.has(s) ? keyIds.get(s) : -1; }
    if (cands.length && !cands.some(c => c.k >= 0)) {
      /* 形状一个都对不上（图例和图纸不是同一套字形）：退一步按字符对 */
      const byU = new Map(); for (const k of need) { const u = keyU[k]; if (!u || !u.trim() || u === '\ufffd') continue; const s = u + '|' + keyCol[k]; byU.set(s, byU.has(s) ? -1 : k); }
      for (const c of cands) { const k = c.u ? byU.get(c.u + '|' + c.col) : undefined; if (k !== undefined && k >= 0) c.k = k; }
    }
    const byPage = new Map(); for (const c of cands) { if (!c.codes.length || c.k < 0) continue; if (!byPage.has(c.p)) byPage.set(c.p, []); byPage.get(c.p).push(c); }
    const legendEntries = [], taken = new Set();
    for (;;) {
      let bp = null, bn = 0;
      for (const [pp, list] of byPage) { const n = new Set(list.filter(c => need.has(c.k) && !taken.has(c.k)).map(c => c.k)).size; if (n > bn) { bn = n; bp = pp; } }
      if (bp == null) break;
      for (const c of byPage.get(bp)) if (!taken.has(c.k)) { taken.add(c.k); legendEntries.push(c); }
      byPage.delete(bp);
    }
    legendEntries.sort((a, b) => a.p - b.p || a.x - b.x || a.y - b.y);
    const legend = [], keyToLegend = new Int32Array(keySig.length).fill(-1), sigToLegend = new Map();
    for (const e of legendEntries) {
      keyToLegend[e.k] = legend.length;
      sigToLegend.set(e.sig, sigToLegend.has(e.sig) ? -1 : legend.length);          /* 同一形状只对应一种颜色时，才允许不看颜色 */
      legend.push({ code: e.codes.join('+'), name: '', rgb: e.rgb, d: '', sc: '#' + hex(e.col), count: 0, k: e.k });
    }
    /* 接缝处重复的几行几列常用灰色再画一遍：形状对得上、颜色对不上时，按形状认 */
    for (let k = 0; k < keySig.length; k++) if (keyToLegend[k] < 0) { const i = sigToLegend.get(keySig[k]); if (i !== undefined && i >= 0) keyToLegend[k] = i; }

    /* 拼页：页边的列号、行号定位置；读不出时按页序一页接一页排 */
    const sig = c => c.nc + 'x' + c.nr + ':' + c.key.length + ':' + Array.from(c.key.subarray(0, 40)).join(',');
    let pagesUsed = charts;
    {
      const ok = v => v != null && v >= 0, ovx = [], ovy = [], byC = new Map();
      for (let i = 1; i < charts.length; i++) { const a = charts[i - 1], b = charts[i]; if (ok(a.c0) && ok(b.c0) && ok(a.r0) && a.r0 === b.r0 && b.c0 > a.c0) ovx.push(a.c0 + a.nc - b.c0); }
      for (const c of charts) if (ok(c.c0) && ok(c.r0)) { if (!byC.has(c.c0)) byC.set(c.c0, []); byC.get(c.c0).push(c); }
      for (const l of byC.values()) { l.sort((a, b) => a.r0 - b.r0); for (let i = 1; i < l.length; i++) if (l[i].r0 > l[i - 1].r0) ovy.push(l[i - 1].r0 + l[i - 1].nr - l[i].r0); }
      let ox = ovx.length ? mode(ovx).value : 0, oy = ovy.length ? mode(ovy).value : 0;
      if (!(ox >= 0 && ox <= 12)) ox = 0; if (!(oy >= 0 && oy <= 12)) oy = 0;                 /* 相邻两页重复的行列数 */
      const bandH = r0 => Math.max(...charts.filter(c => c.r0 === r0).map(c => c.nr));
      const voted = charts.filter(c => ok(c.c0) || ok(c.r0)).length;
      for (let i = 0; i < charts.length && voted >= 0.5 * charts.length; i++) {
        const c = charts[i], q = charts[i - 1];
        if (ok(c.c0) && ok(c.r0)) continue;
        if (!q) { if (!ok(c.c0)) c.c0 = 0; if (!ok(c.r0)) c.r0 = 0; continue; }
        if (!ok(q.c0) || !ok(q.r0)) continue;
        if (!ok(c.c0) && ok(c.r0)) c.c0 = c.r0 === q.r0 ? q.c0 + q.nc - ox : 0;
        else if (ok(c.c0) && !ok(c.r0)) c.r0 = c.c0 > q.c0 ? q.r0 : q.r0 + bandH(q.r0) - oy;
        else if (sizeText && sizeText.w && q.c0 + q.nc >= sizeText.w) { c.c0 = 0; c.r0 = q.r0 + bandH(q.r0) - oy; }
        else { c.c0 = q.c0 + q.nc - ox; c.r0 = q.r0; }
      }
    }
    if (charts.some(c => c.c0 == null || c.r0 == null || c.c0 < 0 || c.r0 < 0)) {
      const seen = new Set(); pagesUsed = charts.filter(c => { const s = sig(c); if (seen.has(s)) return false; seen.add(s); return true; });   /* 去掉重复的页 */
      const Wt = sizeText && sizeText.w;
      if (pagesUsed.length === 1) { pagesUsed[0].c0 = 0; pagesUsed[0].r0 = 0; }
      else if (Wt) {
        let x = 0, y = 0, rh = 0;
        for (const c of pagesUsed) { c.c0 = x; c.r0 = y; rh = Math.max(rh, c.nr); x += c.nc; if (x >= Wt) { x = 0; y += rh; rh = 0; } }
        warnings.push({ id: 'tileSeq' });
      } else {
        const n0 = pagesUsed[0].nc, h0 = pagesUsed[0].nr; let per = 0;
        const i1 = pagesUsed.findIndex(c => c.nc < n0);                                    /* 每排最后一页通常窄一些 */
        if (i1 > 0) per = i1 + 1;
        else { const i2 = pagesUsed.findIndex(c => c.nr < h0); if (i2 > 0 && pagesUsed.length % i2 === 0) per = i2; }   /* 最后一排通常矮一些 */
        if (!per) throw new XSError('TILING', '读到了图纸页，但没能确定各页的拼接位置（页边的行列号读不出来，图纸上也没找到总尺寸）。', { pages: charts.map(c => ({ pdf: c.pdf, nc: c.nc, nr: c.nr, c0: c.c0, r0: c.r0 })) });
        let x = 0, y = 0, rh = 0;
        pagesUsed.forEach((c, i) => { c.c0 = x; c.r0 = y; rh = Math.max(rh, c.nr); x += c.nc; if ((i + 1) % per === 0) { x = 0; y += rh; rh = 0; } });
        warnings.push({ id: 'tileGuess' });
      }
    }
    let W = Math.max(...pagesUsed.map(c => c.c0 + c.nc)), H = Math.max(...pagesUsed.map(c => c.r0 + c.nr));
    if (W * H > 6e6 || W > 5000 || H > 5000) throw new XSError('TILING_SIZE', '拼出来的图纸尺寸不合理（' + W + '×' + H + '）。', { w: W, h: H, pages: charts.map(c => ({ pdf: c.pdf, c0: c.c0, r0: c.r0 })) });

    const grid = new Uint16Array(W * H).fill(EMPTY), best = new Float32Array(W * H);
    const at = (c, lc) => (c.r0 + ((lc / c.nc) | 0)) * W + c.c0 + lc % c.nc;
    let multi = 0;
    for (const c of pagesUsed) for (let i = 0; i < c.key.length; i++) {
      const li = keyToLegend[c.key[i]]; if (li < 0) continue;
      const a = at(c, c.cell[i]);
      if (grid[a] !== EMPTY && grid[a] !== li) multi++;
      if (grid[a] === EMPTY || c.size[i] >= best[a]) { grid[a] = li; best[a] = c.size[i]; }
    }
    /* 图例里没有的符号：不报错，单独列成“未知”，颜色自动配，照样可以选中查看位置 */
    const knownN = legend.length;
    {
      const sample = []; for (const c of pagesUsed) for (let i = 0; i < c.size.length; i += 17) sample.push(c.size[i]);
      const typ = sample.length ? median(sample) : 1;
      const uk = new Int32Array(W * H).fill(-1), ub = new Float32Array(W * H);
      for (const c of pagesUsed) for (let i = 0; i < c.key.length; i++) {
        if (keyToLegend[c.key[i]] >= 0) continue;
        const sz = c.size[i]; if (knownN && (sz < 0.68 * typ || sz > 1.5 * typ)) continue;          /* 水印之类的小字不算 */
        const a = at(c, c.cell[i]); if (grid[a] !== EMPTY) continue;
        if (uk[a] < 0 || sz > ub[a]) { uk[a] = c.key[i]; ub[a] = sz; }
      }
      const cnt = new Map(); for (let i = 0; i < uk.length; i++) if (uk[i] >= 0) cnt.set(uk[i], (cnt.get(uk[i]) || 0) + 1);
      const list = [...cnt].sort((a, b) => b[1] - a[1]);
      if (knownN + list.length >= EMPTY) throw new XSError('TOO_MANY', '图纸里的符号种类太多（' + (knownN + list.length) + ' 种），不像是正常的十字绣图纸。', { n: knownN + list.length });
      const toUnk = new Map();
      list.forEach(([k], n) => { toUnk.set(k, legend.length); legend.push({ code: '', name: '', rgb: autoColour(n), d: '', sc: '#' + hex(keyCol[k]), count: 0, k, unk: n + 1 }); });
      let cells = 0; for (let i = 0; i < uk.length; i++) if (uk[i] >= 0) { grid[i] = toUnk.get(uk[i]); cells++; }
      if (!knownN) warnings.push({ id: cands.length ? 'legendMismatch' : 'noLegend' });
      else if (list.length) warnings.push({ id: 'unknownSyms', n: list.length, cells });
    }
    let filled = 0;
    for (let i = 0; i < grid.length; i++) { const v = grid[i]; if (v !== EMPTY) { legend[v].count++; filled++; } }
    /* 末尾整行整列都是空白的部分裁掉；和图纸上写的尺寸对一下 */
    const rowEmpty = y => { for (let x = 0; x < W; x++) if (grid[y * W + x] !== EMPTY) return false; return true; };
    const colEmpty = x => { for (let y = 0; y < H; y++) if (grid[y * W + x] !== EMPTY) return false; return true; };
    let W2 = W, H2 = H; while (H2 > 1 && rowEmpty(H2 - 1)) H2--; while (W2 > 1 && colEmpty(W2 - 1)) W2--;
    if (sizeText && sizeText.h) { if (sizeText.w >= W2 && sizeText.w <= W) W2 = sizeText.w; if (sizeText.h >= H2 && sizeText.h <= H) H2 = sizeText.h; }
    let out = grid;
    if (W2 !== W || H2 !== H) { out = new Uint16Array(W2 * H2); for (let y = 0; y < H2; y++) out.set(grid.subarray(y * W, y * W + W2), y * W2); }
    if (sizeText && sizeText.h && (sizeText.w !== W2 || sizeText.h !== H2)) warnings.push({ id: 'sizeDiff', tw: sizeText.w, th: sizeText.h, w: W2, h: H2 });
    filled = 0; for (let i = 0; i < out.length; i++) if (out[i] !== EMPTY) filled++;

    /* 每种符号在格子里的画法（给网页显示用） */
    for (const e of legend) {
      const sm = keySample[e.k]; if (!sm) continue;
      if (!sm.ops) { e.ch = String(sm.ch || '').slice(0, 2); continue; }
      const f = 100 / sm.pitch; let d = '';
      for (const op of sm.ops) { d += op[0]; for (let q = 1; q < op.length; q++) { const pt = ap(sm.G, op[q][0], op[q][1]); d += (q > 1 ? ' ' : '') + +((pt[0] - sm.ox) * f).toFixed(1) + ' ' + +((pt[1] - sm.oy) * f).toFixed(1); } }
      e.d = d;
    }

    /* 色名和线量表（用来核对） */
    const usage = []; let lastUsage = null;
    for (const r of tableRows) {
      const t = r.t; let i = -1;
      for (let k = 0; k < Math.min(3, t.length - 1); k++) if (alpha(t[k]) && t.length - k >= 2) { i = k; break; }
      if (i < 0) { lastUsage = null; continue; }
      const code = (t[i] !== brand && brand ? t[i] + ' ' : '') + t[i + 1], rest = t.slice(i + 2);
      if (rest.length >= 5 && rest.every(numeric)) { lastUsage = { codes: [code], count: parseInt(rest[0], 10) }; usage.push(lastUsage); }
      else if (!rest.length && lastUsage && t.length === i + 2) lastUsage.codes.push(code);
      else { lastUsage = null; if (i >= 1 && isNum(t[i - 1]) && rest.length && !names.has(code)) names.set(code, rest.join(' ')); }
    }
    for (const e of legend) { if (!e.unk) e.name = e.code.split('+').map(c => names.get(c) || '').filter(Boolean).join(' + '); delete e.k; }
    const check = { found: false, ok: 0, total: knownN, bad: [] };
    if (knownN && usage.length >= 0.5 * knownN) {
      const um = new Map(usage.map(u => [u.codes.join('+'), u.count]));
      check.found = true;
      for (const e of legend) { if (e.unk) continue; const exp = um.get(e.code); if (exp === e.count) check.ok++; else check.bad.push({ code: e.code, got: e.count, expected: exp === undefined ? null : exp }); }
    }
    if (multi) warnings.push({ id: 'multi', n: multi });
    try { doc.destroy(); } catch (e) { }
    const pages = [], pseen = new Set();
    for (const c of pagesUsed) { const s = c.c0 + ',' + c.r0; if (pseen.has(s) || c.c0 >= W2 || c.r0 >= H2) continue; pseen.add(s); pages.push({ c0: c.c0, r0: c.r0, nc: Math.min(c.nc, W2 - c.c0), nr: Math.min(c.nr, H2 - c.r0), label: c.label || String(pages.length + 1), pdf: c.pdf }); }
    let name = (title || headTitle || '').trim(); if (/[\u0000-\u001f\ufffd]/.test(name) || !/[A-Za-z0-9\u00c0-\u024f\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]{2}/.test(name)) name = '';   /* 乱码的标题不要 */
    return { v: 3, name, w: W2, h: H2, brand, legend, noLegend: !knownN, grid: out, filled, pages, check, warnings, pdfPages: NP };
  }
  return { parse, XSError, EMPTY, _dbg: { scanPage, findLattice, wordsOf, rowsOf, progression } };
});
