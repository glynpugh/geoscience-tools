/* My First Depth Conversion — model + rendering.
 * Mirrors the spreadsheet: zA = tA*V1/2000, zB = zA + (tB-tA)*V2/2000,
 * oil column = max(0, OWC - zB). Adds local-closure / fill-to-spill analysis.
 */
(function () {
  'use strict';

  // ---------- Data ----------
  const CDP = SEISMIC_DATA.cdp;
  const TA = SEISMIC_DATA.horizonA_twt;
  const TB = SEISMIC_DATA.horizonB_twt;
  const N = CDP.length;
  // Positions along the line in metres (10 m per CDP number, so the line is 41 km long).
  const X = CDP.map((c) => (c - CDP[0]) * 10);
  const X_STEP = X[1] - X[0];

  const DEFAULTS = { v1: 2070, v2: 5616, owc: 1950 };
  const TWT_MAX = 2000;       // spreadsheet time axis limit (ms)
  const DEPTH_MAX_MIN = 4500; // spreadsheet depth axis limit (m); extended if needed
  const MIN_RELIEF = 10;      // metres of column needed before a pool counts as a closure

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const el = {
    v1: $('v1'), v1num: $('v1num'),
    v2: $('v2'), v2num: $('v2num'),
    owc: $('owc'), owcnum: $('owcnum'),
    fillBtn: $('fillBtn'), autoSpill: $('autoSpill'), resetBtn: $('resetBtn'),
    stats: $('stats'), closures: $('closures'), status: $('status'),
    time: $('timeSection'), depth: $('depthSection'),
    r: {
      cdp: $('r-cdp'), ta: $('r-ta'), tb: $('r-tb'), za: $('r-za'), zb: $('r-zb'),
      l2: $('r-l2'), oil: $('r-oil')
    }
  };

  // ---------- State ----------
  const state = { v1: DEFAULTS.v1, v2: DEFAULTS.v2, owc: DEFAULTS.owc, auto: false, hover: -1 };
  let model = null;

  // ---------- Model ----------
  function argmin(arr) {
    let k = 0;
    for (let i = 1; i < arr.length; i++) if (arr[i] < arr[k]) k = i;
    return k;
  }
  /* Closures = the pools left when horizon B is filled to spill with the ends of the line open.
   * Each sample fills to the lower of the highest wall to its west and to its east
   * (min(prefixMax, suffixMax)). Saddles below that level are submerged, so neighbouring highs
   * merge into one pool; saddles above it separate pools. Pools with less than MIN_RELIEF of
   * column are ignored as noise. A high at the very end of the line has no wall on that side,
   * so it is open, not a closure.
   */
  function findClosures(zB) {
    const pre = new Array(N), suf = new Array(N);
    for (let i = 0; i < N; i++) pre[i] = Math.max(zB[i], i ? pre[i - 1] : -Infinity);
    for (let i = N - 1; i >= 0; i--) suf[i] = Math.max(zB[i], i < N - 1 ? suf[i + 1] : -Infinity);
    const level = zB.map((z, i) => Math.min(pre[i], suf[i]));
    const closures = [];
    let i = 0;
    while (i < N) {
      if (level[i] - zB[i] > 0) {
        let j = i;
        while (j + 1 < N && level[j + 1] - zB[j + 1] > 0) j++;
        const spillDepth = level[i];
        let crest = i;
        for (let k = i + 1; k <= j; k++) if (zB[k] < zB[crest]) crest = k;
        const relief = spillDepth - zB[crest];
        if (relief >= MIN_RELIEF) {
          const west = pre[i] <= suf[i];
          const spillIdx = west ? i - 1 : j + 1;
          closures.push({ crest, crestDepth: zB[crest], spillIdx, spillDepth, side: west ? 'west' : 'east',
            spillAtEnd: spillIdx === 0 || spillIdx === N - 1, relief, a: i, b: j });
        }
        i = j + 1;
      } else i++;
    }
    return closures;
  }

  function computeModel(v1, v2, owc, auto) {
    const zA = new Array(N), zB = new Array(N);
    for (let i = 0; i < N; i++) {
      zA[i] = TA[i] * v1 / 2000;
      zB[i] = zA[i] + (TB[i] - TA[i]) * v2 / 2000;
    }
    const crestT = argmin(TB);
    const crestZ = argmin(zB);
    const closures = findClosures(zB);
    const openAtEnd = (zB[0] < zB[1] ? 'west' : '') || (zB[N - 1] < zB[N - 2] ? 'east' : '');

    // Pools: solid green accumulations. Each pool has a contact, an index range and a crest.
    const pools = [];
    const openRuns = [];   // below the OWC but connected to the end of the line (hatched)
    const trapped = new Array(N).fill(0);   // trapped column per sample
    const oil = new Array(N);               // spreadsheet's max(0, OWC - zB), used for hatching

    if (auto) {
      // every closure filled to its own spill point
      for (let i = 0; i < N; i++) oil[i] = 0;
      for (const c of closures) {
        pools.push({ a: c.a, b: c.b, contact: c.spillDepth, crest: c.crest, closure: c });
      }
    } else {
      for (let i = 0; i < N; i++) oil[i] = Math.max(0, owc - zB[i]);
      let i = 0;
      while (i < N) {
        if (oil[i] > 0) {
          let j = i;
          while (j + 1 < N && oil[j + 1] > 0) j++;
          if (i === 0 || j === N - 1) openRuns.push({ a: i, b: j });
          else {
            let crest = i;
            for (let k = i + 1; k <= j; k++) if (zB[k] < zB[crest]) crest = k;
            const closure = closures.find((c) => c.crest === crest) || null;
            pools.push({ a: i, b: j, contact: owc, crest, closure });
          }
          i = j + 1;
        } else i++;
      }
    }
    for (const p of pools) for (let i = p.a; i <= p.b; i++) trapped[i] = Math.max(trapped[i], p.contact - zB[i]);

    // primary closure = the one that would hold the most oil when filled to its own spill
    let primary = null, bestArea = -1;
    for (const c of closures) {
      let area = 0;
      for (let i = c.a; i <= c.b; i++) area += c.spillDepth - zB[i];
      c.areaAtSpill = area;
      if (area > bestArea) { bestArea = area; primary = c; }
    }
    for (const p of pools) {
      let area = 0, col = 0;
      for (let i = p.a; i <= p.b; i++) { area += p.contact - zB[i]; col = Math.max(col, p.contact - zB[i]); }
      p.area = area; p.column = col;
    }

    return { v1, v2, owc, auto, zA, zB, oil, trapped, crestT, crestZ, closures, primary, pools, openRuns, openAtEnd };
  }

  // ---------- Geometry helpers ----------
  const VW = 960, VH = 300;
  const M = { l: 62, r: 22, t: 14, b: 36 };
  const PW = VW - M.l - M.r, PH = VH - M.t - M.b;
  const x0 = X[0], x1 = X[N - 1];
  const xOf = (x) => M.l + (x - x0) / (x1 - x0) * PW;
  const yScale = (ymax) => (v) => M.t + (v / ymax) * PH;

  const fmt = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '–');
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

  function bandPath(top, bottom, y, from = 0, to = N - 1) {
    let d = '';
    for (let i = from; i <= to; i++) d += (i === from ? 'M' : 'L') + xOf(X[i]).toFixed(2) + ',' + y(top[i]).toFixed(2);
    for (let i = to; i >= from; i--) d += 'L' + xOf(X[i]).toFixed(2) + ',' + y(bottom[i]).toFixed(2);
    return d + 'Z';
  }
  function linePath(arr, y) {
    let d = '';
    for (let i = 0; i < N; i++) d += (i ? 'L' : 'M') + xOf(X[i]).toFixed(2) + ',' + y(arr[i]).toFixed(2);
    return d;
  }
  function axes(y, ymax, yStep, yLabel) {
    let s = '';
    for (let v = 0; v <= ymax + 1e-9; v += yStep) {
      const yy = y(v);
      s += `<line x1="${M.l}" x2="${VW - M.r}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" class="grid"/>`;
      s += `<text x="${M.l - 8}" y="${(yy + 4).toFixed(1)}" text-anchor="end" class="tick">${v}</text>`;
    }
    for (let c = 0; c <= x1; c += 5000) {
      const xx = xOf(c);
      s += `<line x1="${xx.toFixed(1)}" x2="${xx.toFixed(1)}" y1="${M.t}" y2="${M.t + PH}" class="grid"/>`;
      s += `<text x="${xx.toFixed(1)}" y="${M.t + PH + 16}" text-anchor="middle" class="tick">${c}</text>`;
    }
    s += `<text x="${M.l + PW / 2}" y="${VH - 6}" text-anchor="middle" class="axis">Distance along line (m)</text>`;
    s += `<text transform="translate(14 ${M.t + PH / 2}) rotate(-90)" text-anchor="middle" class="axis">${yLabel}</text>`;
    s += `<rect x="${M.l}" y="${M.t}" width="${PW}" height="${PH}" class="frame"/>`;
    return s;
  }
  const defs = `
    <defs>
      <pattern id="hatch" patternUnits="userSpaceOnUse" width="6" height="6">
        <rect width="6" height="6" fill="#b7dfb7"/>
        <path d="M-1,7 L7,-1 M-1,1 L1,-1 M5,7 L7,5" stroke="#006600" stroke-width="1.4"/>
      </pattern>
      <clipPath id="clipT"><rect x="${M.l}" y="${M.t}" width="${PW}" height="${PH}"/></clipPath>
      <clipPath id="clipZ"><rect x="${M.l}" y="${M.t}" width="${PW}" height="${PH}"/></clipPath>
    </defs>
    <style>
      .grid { stroke: #b8bcc4; stroke-width: 1; }
      .frame { fill: none; stroke: #333; stroke-width: 1; }
      .tick { font-size: 11px; fill: #5f6672; }
      .axis { font-size: 12px; fill: #1b1f24; font-weight: 600; }
      .horizon { fill: none; stroke: #000; stroke-width: 1.2; }
      .owc { fill: none; stroke: #004d00; stroke-width: 1.2; stroke-dasharray: 6 4; }
      .vline { stroke-width: 1.2; stroke-dasharray: 4 3; fill: none; }
      .label { font-size: 12px; font-weight: 600; paint-order: stroke; stroke: #fff; stroke-width: 3px; stroke-linejoin: round; }
      .label.small { font-size: 10px; }
      .label.onDark { stroke: none; fill: #fff; }
      .cursor { stroke: #111; stroke-width: 1; stroke-dasharray: 2 2; fill: none; pointer-events: none; }
    </style>`;

  const marker = (x, y, color, up, title, size = 7) =>
    `<path d="${up ? `M${x},${y - 2} l-${size},-${size * 1.7} h${size * 2} z` : `M${x},${y + 2} l-${size},${size * 1.7} h${size * 2} z`}" fill="${color}" stroke="#222" stroke-width="0.8"><title>${esc(title)}</title></path>`;

  // ---------- Rendering ----------
  function layerLabels(s, y, zA, zB, base, ymax, m) {
    const li = Math.round(N * 0.12);
    s += `<text x="${xOf(X[li])}" y="${y(zA[li] / 2) + 4}" class="label">Layer 1 · V₁ = ${m.v1} m/s</text>`;
    const mid2 = Math.round(N * 0.06);
    s += `<text x="${xOf(X[mid2])}" y="${y((zA[mid2] + zB[mid2]) / 2) + 4}" class="label onDark">Layer 2 · V₂ = ${m.v2} m/s</text>`;
    s += `<text x="${xOf(X[li])}" y="${y((base[li] + ymax) / 2) + 4}" class="label onDark">Layer 3 (reservoir)</text>`;
    s += `<text x="${xOf(X[N - 4])}" y="${y(zA[N - 4]) - 6}" text-anchor="end" class="label">A</text>`;
    s += `<text x="${xOf(X[N - 4])}" y="${y(zB[N - 4]) - 6}" text-anchor="end" class="label">B</text>`;
    return s;
  }

  function renderTime(m) {
    const y = yScale(TWT_MAX);
    const top = new Array(N).fill(0), bot = new Array(N).fill(TWT_MAX);
    let s = defs;
    s += `<g clip-path="url(#clipT)">`;
    s += `<path d="${bandPath(top, TA, y)}" fill="#e3e5e8"/>`;
    s += `<path d="${bandPath(TA, TB, y)}" fill="#1f497d"/>`;
    s += `<path d="${bandPath(TB, bot, y)}" fill="#c0504d"/>`;
    s += `<path d="${linePath(TA, y)}" class="horizon"/>`;
    s += `<path d="${linePath(TB, y)}" class="horizon"/>`;
    const xt = xOf(X[m.crestT]);
    if (m.primary) {
      const xz = xOf(X[m.primary.crest]);
      s += `<line x1="${xz.toFixed(1)}" x2="${xz.toFixed(1)}" y1="${M.t}" y2="${M.t + PH}" class="vline" stroke="#007a3d"/>`;
    }
    s += `<line x1="${xt.toFixed(1)}" x2="${xt.toFixed(1)}" y1="${M.t}" y2="${M.t + PH}" class="vline" stroke="#d98c00"/>`;
    s += marker(xt.toFixed(1), y(TB[m.crestT]).toFixed(1), '#d98c00', true, `Time crest of B: ${X[m.crestT]} m along line, ${fmt(TB[m.crestT])} ms`);
    s = layerLabels(s, y, TA, TB, TB, TWT_MAX, m);
    s += `</g>`;
    s += axes(y, TWT_MAX, 250, 'TWT (ms)');
    s += `<g id="cursorT"></g>`;
    el.time.innerHTML = s;
  }

  function renderDepth(m) {
    const contacts = m.pools.map((p) => p.contact);
    const maxZ = Math.max(...m.zB, m.auto ? 0 : m.owc, ...contacts);
    const ymax = Math.max(DEPTH_MAX_MIN, Math.ceil((maxZ + 200) / 500) * 500);
    const y = yScale(ymax);
    const top = new Array(N).fill(0), bot = new Array(N).fill(ymax);
    // base of the green: whatever is trapped or hatched at each sample
    const base = m.zB.map((z, i) => z + Math.max(m.trapped[i], m.oil[i]));
    let s = defs;
    s += `<g clip-path="url(#clipZ)">`;
    s += `<path d="${bandPath(top, m.zA, y)}" fill="#e3e5e8"/>`;
    s += `<path d="${bandPath(m.zA, m.zB, y)}" fill="#1f497d"/>`;
    s += `<path d="${bandPath(base, bot, y)}" fill="#c0504d"/>`;

    // hatched: below the OWC but connected to the end of the line (manual mode only)
    if (!m.auto) {
      const owcBase = m.zB.map((z) => Math.max(z, m.owc));
      for (const r of m.openRuns) {
        const a = Math.max(0, r.a - 1), b = Math.min(N - 1, r.b + 1);
        s += `<path d="${bandPath(m.zB, owcBase, y, a, b)}" fill="url(#hatch)"/>`;
      }
    }
    // solid pools
    for (const p of m.pools) {
      const pb = m.zB.map((z) => Math.max(z, p.contact));
      const a = Math.max(0, p.a - 1), b = Math.min(N - 1, p.b + 1);
      s += `<path d="${bandPath(m.zB, pb, y, a, b)}" fill="#006600"/>`;
    }

    // contact line(s)
    if (m.auto) {
      for (const p of m.pools) {
        const yo = y(p.contact);
        const xa = xOf(X[Math.max(0, p.a - 1)]), xb = xOf(X[Math.min(N - 1, p.b + 1)]);
        s += `<line x1="${xa.toFixed(1)}" x2="${xb.toFixed(1)}" y1="${yo.toFixed(1)}" y2="${yo.toFixed(1)}" class="owc"/>`;
        s += `<text x="${((xa + xb) / 2).toFixed(1)}" y="${(yo + 12).toFixed(1)}" text-anchor="middle" class="label small">${fmt(p.contact)} m</text>`;
      }
    } else {
      const yo = y(m.owc);
      s += `<line x1="${M.l}" x2="${VW - M.r}" y1="${yo.toFixed(1)}" y2="${yo.toFixed(1)}" class="owc"/>`;
      s += `<text x="${M.l + PW * 0.55}" y="${(yo - 5).toFixed(1)}" text-anchor="middle" class="label">OWC ${fmt(m.owc)} m</text>`;
    }

    s += `<path d="${linePath(m.zA, y)}" class="horizon"/>`;
    s += `<path d="${linePath(m.zB, y)}" class="horizon"/>`;

    // crest / spill markers
    const xt = xOf(X[m.crestT]);
    s += `<line x1="${xt.toFixed(1)}" x2="${xt.toFixed(1)}" y1="${M.t}" y2="${M.t + PH}" class="vline" stroke="#d98c00"/>`;
    if (m.primary) {
      const xz = xOf(X[m.primary.crest]);
      s += `<line x1="${xz.toFixed(1)}" x2="${xz.toFixed(1)}" y1="${M.t}" y2="${M.t + PH}" class="vline" stroke="#007a3d"/>`;
    }
    m.closures.forEach((c, k) => {
      const big = c === m.primary;
      s += marker(xOf(X[c.crest]).toFixed(1), y(c.crestDepth).toFixed(1), '#007a3d', true,
        `Closure ${k + 1}${big ? ' (largest)' : ''}: crest at ${X[c.crest]} m along line, ${fmt(c.crestDepth)} m deep; ${fmt(c.relief)} m of closure`, big ? 7 : 5);
      s += marker(xOf(X[c.spillIdx]).toFixed(1), y(c.spillDepth).toFixed(1), '#8a2be2', false,
        `Spill point of closure ${k + 1}: ${X[c.spillIdx]} m along line, ${fmt(c.spillDepth)} m deep (${c.side})`, big ? 7 : 5);
    });
    s = layerLabels(s, y, m.zA, m.zB, base, ymax, m);
    s += `</g>`;
    s += axes(y, ymax, ymax > 3000 ? 500 : 250, 'Depth (m)');
    s += `<g id="cursorZ"></g>`;
    el.depth.innerHTML = s;
    el.depth._y = y;
  }

  function renderStats(m) {
    const rows = [];
    rows.push(['Time crest', `${X[m.crestT]} m · ${fmt(TB[m.crestT])} ms`]);
    rows.push(['Depth crest', `${X[m.crestZ]} m · ${fmt(m.zB[m.crestZ])} m deep`]);
    rows.push(['Closures found', `${m.closures.length}`]);
    const maxCol = m.pools.reduce((t, p) => Math.max(t, p.column), 0);
    rows.push(['Trapped pools', `${m.pools.length}`]);
    rows.push(['Largest column', `${fmt(maxCol)} m`]);
    el.stats.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');

    // closure table
    if (m.closures.length) {
      let t = `<table class="closures"><thead><tr><th>#</th><th>Crest</th><th>Spill point</th><th>Max column</th><th>Now</th></tr></thead><tbody>`;
      let merged = false;
      m.closures.forEach((c, k) => {
        const pool = m.pools.find((p) => p.a <= c.crest && c.crest <= p.b);
        let now;
        if (!pool) now = 'dry';
        else {
          const col = pool.contact - c.crestDepth;
          now = `${fmt(col)} m (${fmt(Math.min(100, col / c.relief * 100))}%)`;
          if (pool.crest !== c.crest) { now += ' *'; merged = true; }
        }
        t += `<tr class="${c === m.primary ? 'primary' : ''}"><td>${k + 1}</td>` +
          `<td>${X[c.crest]} m<br>${fmt(c.crestDepth)} m deep</td>` +
          `<td>${X[c.spillIdx]} m<br>${fmt(c.spillDepth)} m deep, ${c.side}</td>` +
          `<td>${fmt(c.relief)} m</td><td>${now}</td></tr>`;
      });
      t += `</tbody></table>`;
      const notes = [];
      if (merged) notes.push('* merged into a larger pool whose crest is elsewhere');
      el.closures.innerHTML = t + (notes.length ? `<p class="hint">${esc(notes.join(' · '))}</p>` : '');
    } else {
      el.closures.innerHTML = '';
    }

    // status message
    let cls = '', msg = '';
    if (!m.closures.length) {
      cls = 'bad';
      msg = 'No closed structure within the section.';
    } else if (m.auto) {
      cls = 'ok';
      msg = `${m.closures.length} closure${m.closures.length > 1 ? 's' : ''} filled to spill. `;
      const p = m.primary;
      msg += `Largest: crest at ${X[p.crest]} m along the line (${fmt(p.crestDepth)} m deep) holding a ${fmt(p.relief)} m column down to its spill point at ${X[p.spillIdx]} m.`;
    } else {
      const p = m.primary;
      const pool = m.pools.find((q) => q.a <= p.crest && p.crest <= q.b);
      if (!m.pools.length) {
        cls = m.openRuns.length ? 'warn' : 'bad';
        msg = m.openRuns.length
          ? `No closed accumulation: the area below the OWC is not sealed and would have leaked away (hatched).`
          : `No accumulation: the OWC (${fmt(m.owc)} m) is above every closure crest (shallowest ${fmt(Math.min(...m.closures.map((c) => c.crestDepth)))} m).`;
      } else if (!pool) {
        cls = 'warn';
        msg = `${m.pools.length} pool${m.pools.length > 1 ? 's' : ''} trapped, but the largest closure (crest at ${X[p.crest]} m, ${fmt(p.crestDepth)} m deep) is dry: move the OWC below it to fill it.`;
      } else if (m.owc > p.spillDepth + 0.5) {
        cls = 'warn';
        msg = `OWC is ${fmt(m.owc - p.spillDepth)} m below the spill point of the largest closure, so it has merged with its neighbour(s) into one pool with a ${fmt(pool.column)} m column.`;
        if (m.openRuns.length) msg += ' Hatched areas are not sealed and would have leaked.';
      } else if (p.spillDepth - m.owc < 1) {
        cls = 'ok';
        msg = `Largest closure filled to spill: ${fmt(p.relief)} m column at ${X[p.crest]} m along the line.`;
      } else {
        cls = 'ok';
        msg = `Largest closure under-filled: ${fmt(pool.column)} m column, ${fmt(p.spillDepth - m.owc)} m of closure still available before it spills ${p.side}wards.`;
      }
    }
    el.status.className = 'status ' + cls;
    el.status.textContent = msg;
  }

  function renderCursor() {
    const i = state.hover;
    const gT = $('cursorT'), gZ = $('cursorZ');
    if (!gT || !gZ) return;
    if (i < 0) { gT.innerHTML = ''; gZ.innerHTML = ''; return; }
    const x = xOf(X[i]).toFixed(1);
    const yT = yScale(TWT_MAX), yZ = el.depth._y;
    gT.innerHTML = `<line x1="${x}" x2="${x}" y1="${M.t}" y2="${M.t + PH}" class="cursor"/>` +
      `<circle cx="${x}" cy="${yT(TA[i]).toFixed(1)}" r="3.5" fill="#fff" stroke="#000"/>` +
      `<circle cx="${x}" cy="${yT(TB[i]).toFixed(1)}" r="3.5" fill="#fff" stroke="#000"/>`;
    gZ.innerHTML = `<line x1="${x}" x2="${x}" y1="${M.t}" y2="${M.t + PH}" class="cursor"/>` +
      `<circle cx="${x}" cy="${yZ(model.zA[i]).toFixed(1)}" r="3.5" fill="#fff" stroke="#000"/>` +
      `<circle cx="${x}" cy="${yZ(model.zB[i]).toFixed(1)}" r="3.5" fill="#fff" stroke="#000"/>`;
  }

  function renderReadout() {
    const i = state.hover, r = el.r, m = model;
    if (i < 0) { Object.values(r).forEach((td) => (td.textContent = '–')); return; }
    r.cdp.textContent = `${X[i]} m`;
    r.ta.textContent = `${fmt(TA[i])} ms`;
    r.tb.textContent = `${fmt(TB[i])} ms`;
    r.za.textContent = `${fmt(m.zA[i])} m`;
    r.zb.textContent = `${fmt(m.zB[i])} m`;
    r.l2.textContent = `${fmt(TB[i] - TA[i])} ms / ${fmt(m.zB[i] - m.zA[i])} m`;
    if (m.trapped[i] > 0) r.oil.textContent = `${fmt(m.trapped[i])} m`;
    else if (m.oil[i] > 0) r.oil.textContent = `0 m (${fmt(m.oil[i])} m below OWC, but not sealed)`;
    else r.oil.textContent = '0 m';
  }

  // ---------- Update cycle ----------
  function syncInputs() {
    el.v1.value = state.v1; el.v1num.value = state.v1;
    el.v2.value = state.v2; el.v2num.value = state.v2;
    el.owc.value = state.owc; el.owcnum.value = state.owc;
    el.owc.disabled = state.auto; el.owcnum.disabled = state.auto;
    el.fillBtn.disabled = state.auto;
    el.autoSpill.checked = state.auto;
  }

  function update() {
    syncInputs();
    model = computeModel(state.v1, state.v2, state.owc, state.auto);
    renderTime(model);
    renderDepth(model);
    renderStats(model);
    renderCursor();
    renderReadout();
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  function bindPair(range, num, key, lo, hi) {
    range.addEventListener('input', () => { state[key] = clamp(+range.value, lo, hi); update(); });
    num.addEventListener('change', () => {
      const v = parseFloat(num.value);
      if (Number.isFinite(v)) state[key] = clamp(v, lo, hi);
      update();
    });
  }
  bindPair(el.v1, el.v1num, 'v1', 1500, 6000);
  bindPair(el.v2, el.v2num, 'v2', 1500, 6000);
  bindPair(el.owc, el.owcnum, 'owc', 0, 4500);

  el.fillBtn.addEventListener('click', () => {
    // single OWC set to the spill point of the largest closure
    const probe = computeModel(state.v1, state.v2, 0, false);
    if (probe.primary) { state.owc = Math.floor(probe.primary.spillDepth); update(); }
  });
  el.autoSpill.addEventListener('change', () => { state.auto = el.autoSpill.checked; update(); });
  el.resetBtn.addEventListener('click', () => {
    Object.assign(state, DEFAULTS, { auto: false });
    update();
  });

  // hover / cursor linking
  function indexFromEvent(svg, ev) {
    const rect = svg.getBoundingClientRect();
    const vx = (ev.clientX - rect.left) / rect.width * VW;
    if (vx < M.l || vx > VW - M.r) return -1;
    const xm = x0 + (vx - M.l) / PW * (x1 - x0);
    return clamp(Math.round((xm - x0) / X_STEP), 0, N - 1);
  }
  [el.time, el.depth].forEach((svg) => {
    svg.addEventListener('pointermove', (ev) => {
      const i = indexFromEvent(svg, ev);
      if (i !== state.hover) { state.hover = i; renderCursor(); renderReadout(); }
    });
    svg.addEventListener('pointerleave', () => { state.hover = -1; renderCursor(); renderReadout(); });
  });

  // keyboard nudges for the OWC while the depth section is focused
  el.depth.setAttribute('tabindex', '0');
  el.depth.addEventListener('keydown', (ev) => {
    if (state.auto) return;
    if (ev.key === 'ArrowDown') { state.owc = clamp(state.owc + 10, 0, 4500); update(); ev.preventDefault(); }
    if (ev.key === 'ArrowUp') { state.owc = clamp(state.owc - 10, 0, 4500); update(); ev.preventDefault(); }
  });

  update();
})();
