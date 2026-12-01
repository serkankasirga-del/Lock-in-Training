/* plots.js \u2014 tiny canvas plotting helpers, number formatting and colour maps. */
(function () {
  'use strict';
  const LIT = (globalThis.LIT = globalThis.LIT || {});

  const PREFIX = [
    [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, '\u00b5'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f'], [1e-18, 'a'],
  ];
  function fmt(v, unit = '', sig = 3) {
    if (v === undefined || v === null || Number.isNaN(v)) return '\u2014';
    if (!Number.isFinite(v)) return (v > 0 ? '\u221e ' : '\u2212\u221e ') + unit;
    if (v === 0) return '0 ' + unit;
    const a = Math.abs(v);
    let pr = PREFIX[PREFIX.length - 1];
    for (const p of PREFIX) {
      if (a >= p[0] * 0.9995) {
        pr = p;
        break;
      }
    }
    let s = (v / pr[0]).toPrecision(sig);
    if (s.includes('e')) s = (+s).toString();
    if (s.includes('.') && !s.includes('e')) s = s.replace(/\.?0+$/, '');
    return `${s.replace('-', '\u2212')} ${pr[1]}${unit}`;
  }
  /** Parse "2.5k", "10 M\u03a9", "3e-9", "200p" ... */
  function parseSI(str) {
    if (typeof str !== 'string') return NaN;
    const m = str.trim().replace('\u00b5', 'u').replace('\u2212', '-').match(/^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*([afpnumkMG]?)/i);
    if (!m) return NaN;
    const mult = { a: 1e-18, f: 1e-15, p: 1e-12, n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, K: 1e3, M: 1e6, G: 1e9, g: 1e9 };
    let suf = m[2];
    if (suf === 'M' || suf === 'm') return parseFloat(m[1]) * (suf === 'M' ? 1e6 : 1e-3);
    return parseFloat(m[1]) * (mult[suf] ?? mult[suf.toLowerCase()] ?? 1);
  }
  function fmtTime(s) {
    if (s < 60) return fmt(s, 's');
    if (s < 3600) return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
    return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
  }

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  let THEME = null;
  function theme(refresh) {
    if (THEME && !refresh) return THEME;
    THEME = {
      bg: css('--plot-bg'), grid: css('--plot-grid'), axis: css('--plot-axis'), text: css('--text-muted'),
      fg: css('--text'), x: css('--c-x'), y: css('--c-y'), sig: css('--c-sig'), line: css('--c-line'),
      noise: css('--c-noise'), ref: css('--c-ref'), warn: css('--warn'), bad: css('--bad'), ok: css('--ok'),
      accent: css('--accent'),
    };
    return THEME;
  }

  function setup(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(10, canvas.clientWidth);
    const h = Math.max(10, canvas.clientHeight);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function niceStep(range, count) {
    const raw = range / Math.max(1, count);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  }
  function linTicks(a, b, count) {
    const st = niceStep(b - a, count);
    const out = [];
    for (let v = Math.ceil(a / st) * st; v <= b + st * 1e-9; v += st) out.push(Math.abs(v) < st * 1e-9 ? 0 : v);
    return out;
  }
  function logTicks(a, b) {
    const out = [];
    for (let e = Math.floor(Math.log10(a)); e <= Math.ceil(Math.log10(b)); e++) {
      const v = Math.pow(10, e);
      if (v >= a * 0.999 && v <= b * 1.001) out.push(v);
    }
    return out;
  }

  /**
   * Draw axes into box {x,y,w,h}; returns mapping functions X(v), Y(v).
   * opt: {x:[a,b], y:[a,b], xlog, ylog, xfmt, yfmt, xlabel, ylabel, xticks, yticks}
   */
  function axes(ctx, box, opt) {
    const T = theme();
    const [xa, xb] = opt.x, [ya, yb] = opt.y;
    const lx = opt.xlog ? (v) => Math.log10(v) : (v) => v;
    const ly = opt.ylog ? (v) => Math.log10(v) : (v) => v;
    const X = (v) => box.x + ((lx(v) - lx(xa)) / (lx(xb) - lx(xa))) * box.w;
    const Y = (v) => box.y + box.h - ((ly(v) - ly(ya)) / (ly(yb) - ly(ya))) * box.h;
    ctx.fillStyle = T.bg;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.lineWidth = 1;
    const xt = opt.xticks || (opt.xlog ? logTicks(xa, xb) : linTicks(xa, xb, Math.max(2, Math.floor(box.w / 70))));
    const yt = opt.yticks || (opt.ylog ? logTicks(ya, yb) : linTicks(ya, yb, Math.max(2, Math.floor(box.h / 35))));
    ctx.strokeStyle = T.grid;
    ctx.fillStyle = T.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const v of xt) {
      const px = Math.round(X(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(px, box.y);
      ctx.lineTo(px, box.y + box.h);
      ctx.stroke();
      ctx.fillText((opt.xfmt || String)(v), px, box.y + box.h + 3);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const v of yt) {
      const py = Math.round(Y(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(box.x, py);
      ctx.lineTo(box.x + box.w, py);
      ctx.stroke();
      ctx.fillText((opt.yfmt || String)(v), box.x - 4, py);
    }
    ctx.strokeStyle = T.axis;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
    if (opt.xlabel) {
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = T.text;
      ctx.fillText(opt.xlabel, box.x + box.w - 4, box.y + box.h - 3);
    }
    if (opt.ylabel) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(opt.ylabel, box.x + 4, box.y + 3);
    }
    return { X, Y };
  }

  function polyline(ctx, xs, ys, color, width = 1.25, dash) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    if (dash) ctx.setLineDash(dash);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < xs.length; i++) {
      if (!Number.isFinite(ys[i]) || !Number.isFinite(xs[i])) {
        started = false;
        continue;
      }
      if (!started) {
        ctx.moveTo(xs[i], ys[i]);
        started = true;
      } else ctx.lineTo(xs[i], ys[i]);
    }
    ctx.stroke();
    ctx.restore();
  }

  /* colour maps: return [r,g,b] 0..255 */
  function interp(stops, t) {
    t = Math.min(1, Math.max(0, t));
    const n = stops.length - 1;
    const i = Math.min(n - 1, Math.floor(t * n));
    const f = t * n - i;
    const a = stops[i], b = stops[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  const DIVERGING = [[33, 102, 172], [103, 169, 207], [209, 229, 240], [247, 247, 247], [253, 219, 199], [239, 138, 98], [178, 24, 43]];
  const DIVERGING_DARK = [[67, 147, 235], [38, 96, 160], [24, 52, 84], [18, 20, 26], [92, 36, 30], [176, 66, 46], [246, 120, 80]];
  const VIRIDIS = [[68, 1, 84], [65, 68, 135], [42, 120, 142], [34, 168, 132], [122, 209, 81], [253, 231, 37]];
  const CYCLIC = [[220, 60, 60], [230, 170, 40], [90, 190, 90], [40, 170, 210], [120, 90, 220], [220, 60, 160], [220, 60, 60]];
  const GRAY = [[10, 10, 12], [240, 240, 240]];
  const cmap = {
    diverging: (t) => interp(document.documentElement.dataset.dark === '1' ? DIVERGING_DARK : DIVERGING, (t + 1) / 2),
    viridis: (t) => interp(VIRIDIS, t),
    cyclic: (t) => interp(CYCLIC, t),
    gray: (t) => interp(GRAY, t),
  };
  function colorbar(ctx, box, fn, lo, hi, label, f) {
    const T = theme();
    for (let i = 0; i < box.h; i++) {
      const t = 1 - i / (box.h - 1);
      const c = fn(t);
      ctx.fillStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
      ctx.fillRect(box.x, box.y + i, box.w, 1);
    }
    ctx.strokeStyle = T.axis;
    ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
    ctx.fillStyle = T.text;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText((f || String)(hi), box.x + box.w + 3, box.y);
    ctx.textBaseline = 'bottom';
    ctx.fillText((f || String)(lo), box.x + box.w + 3, box.y + box.h);
    if (label) {
      ctx.textBaseline = 'middle';
      ctx.fillText(label, box.x + box.w + 3, box.y + box.h / 2);
    }
  }

  LIT.plot = { fmt, parseSI, fmtTime, theme, setup, axes, polyline, linTicks, logTicks, cmap, colorbar };
})();
