/*
 * physics.js \u2014 signal-chain model for the Lock-in / SPCM trainer.
 *
 * Signal chain modelled:
 *   modulated laser  ->  sample photocurrent I(x,y)  (current source with internal
 *   resistance Rs, shunted by device + cable capacitance)  ->  front end
 *   (transimpedance pre-amplifier OR direct voltage input of the lock-in)  ->
 *   lock-in: mix with reference at n*fmod, cascaded RC low-pass (tau, slope)  ->
 *   X, Y outputs (RMS convention, X = |V| cos(phi_sig - theta_ref)).
 *
 * Phasor convention: a complex amplitude a (V rms or A rms) represents the real
 * waveform  sqrt(2)*|a|*sin(2*pi*f*t + arg(a)), with t = 0 at the rising edge of
 * the reference (TTL) signal \u2014 the same convention used by DSP lock-ins that
 * report theta = 0 for a sine wave in phase with the reference.
 */
(function () {
  'use strict';
  const LIT = (globalThis.LIT = globalThis.LIT || {});

  const kB = 1.380649e-23;
  const TEMP = 295; // K
  const FOURKT = 4 * kB * TEMP;
  const TWO_PI = 2 * Math.PI;
  const DEG = Math.PI / 180;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /* ---------- "instrument" constants (typical, not a specific product) ---------- */
  const INSTR = {
    lockinZin: 10e6, // lock-in voltage input impedance (ohm)
    lockinCin: 25e-12, // lock-in input capacitance (F)
    lockinEn: 6e-9, // lock-in input voltage noise (V/rtHz)
    lockinIn: 0.13e-12, // lock-in input current noise (A/rtHz)
    inputMaxV: 1.0, // absolute max lock-in input amplitude (V pk)
    preampEn: 4e-9, // pre-amp input voltage noise (V/rtHz)
    preampIn: 2e-15, // pre-amp input current noise (A/rtHz)
    preampVsat: 10, // pre-amp output swing (V)
    preampGBW: 1e12, // bandwidth = GBW / gain (Hz * V/A)
    preampMaxBW: 5e5, // bandwidth cap (Hz)
    preampInverting: true, // transimpedance amps usually invert -> 180 deg
    chopperPhaseDeg: 37, // hidden delay between reference edge and light-on
    daqBits: 16, // DAQ digitising the +-10 V analog X/Y outputs
  };

  const TAU_LIST = [10e-6, 30e-6, 100e-6, 300e-6, 1e-3, 3e-3, 10e-3, 30e-3, 0.1, 0.3, 1, 3, 10, 30];
  const SENS_LIST = [];
  for (let e = -9; e <= 0; e++) {
    for (const m of [1, 2, 5]) {
      const v = +(m * Math.pow(10, e)).toPrecision(3);
      if (v >= 2e-9 && v <= 1) SENS_LIST.push(v);
    }
  }
  const GAIN_LIST = [1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11];
  const DWELL_LIST = [1e-4, 3e-4, 1e-3, 3e-3, 10e-3, 30e-3, 0.1, 0.3, 1];
  const SLOPES = {
    6: { n: 1, settle: 4.6 },
    12: { n: 2, settle: 6.6 },
    18: { n: 3, settle: 8.4 },
    24: { n: 4, settle: 10 },
  };
  const RESERVE = {
    low: { factor: 10, noise: 1.0, label: 'Low noise' },
    normal: { factor: 100, noise: 1.5, label: 'Normal' },
    high: { factor: 1000, noise: 3.5, label: 'High reserve' },
  };

  const DEFAULTS = {
    Ipk: 200e-12, // peak photocurrent at the brightest feature (A)
    Rs: 50e3, // sample resistance (ohm)
    Cin: 200e-12, // device + cable capacitance (F)
    tauDet: 1e-6, // intrinsic photoresponse time (s)
    fmod: 733, // modulation (chopper) frequency (Hz)
    waveform: 'square', // 'square' (chopper) | 'sine'
    fline: 50, // mains frequency (Hz)
    iline: 20e-12, // mains pickup, input-referred current (A rms)
    fc: 300, // 1/f corner of sample excess noise and laser noise (Hz)
    rin: 1e-5, // laser relative intensity noise (1/rtHz, white part)
    mode: 'current', // 'current' (TIA pre-amp) | 'voltage'
    gain: 1e7, // transimpedance gain (V/A)
    sens: 2e-3, // lock-in sensitivity = full scale (V rms)
    tau: 3e-3, // time constant (s)
    slope: 12, // dB/oct
    reserve: 'normal',
    phase: 0, // reference phase (deg)
    harmonic: 1,
    scanN: 64,
    dwell: 20e-3, // pixel dwell (s)
    spot: 1.0, // laser spot FWHM (um)
    mapQty: 'X',
    speed: 1,
  };

  /* ---------- small complex helpers (arrays [re, im]) ---------- */
  const cx = {
    mul: (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]],
    scale: (a, s) => [a[0] * s, a[1] * s],
    add: (a, b) => [a[0] + b[0], a[1] + b[1]],
    abs: (a) => Math.hypot(a[0], a[1]),
    arg: (a) => Math.atan2(a[1], a[0]),
    polar: (r, ph) => [r * Math.cos(ph), r * Math.sin(ph)],
    conj: (a) => [a[0], -a[1]],
  };

  function fact(n) {
    let r = 1;
    for (let i = 2; i <= n; i++) r *= i;
    return r;
  }
  /** Equivalent noise bandwidth of n cascaded RC stages with time constant tau. */
  function enbw(tau, n) {
    const f = fact(2 * n - 2) / (fact(n - 1) * fact(n - 1) * Math.pow(4, n - 1));
    return f / (4 * tau);
  }
  /** Lock-in low-pass response at offset frequency d (Hz). Complex. */
  function lpH(d, tau, n) {
    const x = TWO_PI * d * tau;
    const mag = Math.pow(1 + x * x, -n / 2);
    const ph = -n * Math.atan(x);
    return [mag * Math.cos(ph), mag * Math.sin(ph)];
  }
  function lpMag(d, tau, n) {
    const x = TWO_PI * d * tau;
    return Math.pow(1 + x * x, -n / 2);
  }

  /* ---------- front end ---------- */
  function frontEnd(p) {
    const fdet = 1 / (TWO_PI * p.tauDet);
    if (p.mode === 'current') {
      const G = p.gain;
      const Rin = clamp(G * 1e-4, 5, 1e6);
      const fbw = Math.min(INSTR.preampMaxBW, INSTR.preampGBW / G);
      const divDC = p.Rs / (p.Rs + Rin);
      // current divider Zs/(Zs+Rin) with Zs = Rs || Cin -> single pole
      const fdiv = (p.Rs + Rin) / (TWO_PI * p.Rs * Rin * p.Cin);
      const sign = INSTR.preampInverting ? -1 : 1;
      return {
        mode: 'current', G, Rin, fbw, divDC, fdiv, fdet,
        dc: sign * G * divDC,
        polesNoDet: [fdiv, fbw],
        poles: [fdiv, fbw, fdet],
      };
    }
    const Rp = (p.Rs * INSTR.lockinZin) / (p.Rs + INSTR.lockinZin);
    const Ct = p.Cin + INSTR.lockinCin;
    const frc = 1 / (TWO_PI * Rp * Ct);
    return { mode: 'voltage', Rp, Ct, frc, fdet, dc: Rp, polesNoDet: [frc], poles: [frc, fdet] };
  }
  function polesH(dc, poles, f) {
    let re = dc, im = 0;
    for (const fp of poles) {
      const x = f / fp;
      const d = 1 + x * x;
      const nre = (re + im * x) / d;
      const nim = (im - re * x) / d;
      re = nre;
      im = nim;
    }
    return [re, im];
  }
  /** Transfer from photocurrent (A) to lock-in input voltage at frequency f. */
  function feH(fe, f, withDet = true) {
    return polesH(fe.dc, withDet ? fe.poles : fe.polesNoDet, f);
  }

  /* ---------- tones at the lock-in input ---------- */
  /** RMS amplitude of harmonic m relative to the peak photocurrent. */
  function signalCoeff(waveform, m) {
    if (m < 1) return 0;
    if (waveform === 'sine') return m === 1 ? 1 / (2 * Math.SQRT2) : 0;
    return m % 2 === 1 ? Math.SQRT2 / (m * Math.PI) : 0; // 0..I square, 50 % duty
  }
  /** Signal tones per ampere of local photocurrent. */
  function signalTones(p, fe, mMax = 15) {
    const out = [];
    const ph0 = INSTR.chopperPhaseDeg * DEG;
    for (let m = 1; m <= mMax; m++) {
      const c = signalCoeff(p.waveform, m);
      if (!c) continue;
      const f = m * p.fmod;
      const a = cx.mul(feH(fe, f, true), cx.polar(c, -m * ph0));
      out.push({ kind: 'signal', m, f, a });
    }
    return out;
  }
  function lineWeight(k) {
    // odd harmonics dominate (rectifier / transformer saturation) and fall off with order
    return k % 2 === 1 ? Math.pow(k, -1.5) : 0.1 * Math.pow(k, -1.2);
  }
  function linePhase(k) {
    return ((k * 2.3917 + 0.7) % 1) * TWO_PI;
  }
  /** Mains pickup tones (V at the lock-in input). */
  function lineTones(p, fe, kMax = 25) {
    const out = [];
    if (!(p.iline > 0)) return out;
    for (let k = 1; k <= kMax; k++) {
      const f = k * p.fline;
      const a = cx.mul(feH(fe, f, false), cx.polar(p.iline * lineWeight(k), linePhase(k)));
      out.push({ kind: 'line', k, f, a });
    }
    return out;
  }

  /**
   * Demodulate a list of input tones with reference at frequency F and phase theta.
   * Each real tone yields two rotating phasors in X+jY:
   *   d1 = f - F,     c1 = a e^{-j theta}
   *   d2 = -(f + F),  c2 = -conj(a) e^{-j theta}
   * Both are multiplied by the low-pass response at their offset frequency.
   */
  function demod(tones, F, theta, tau, n) {
    const terms = [];
    const rot = cx.polar(1, -theta);
    for (const t of tones) {
      const d1 = t.f - F;
      const c1 = cx.mul(t.a, rot);
      terms.push({ d: d1, raw: c1, c: cx.mul(c1, lpH(d1, tau, n)), src: t });
      const d2 = -(t.f + F);
      const c2 = cx.scale(cx.mul(cx.conj(t.a), rot), -1);
      terms.push({ d: d2, raw: c2, c: cx.mul(c2, lpH(d2, tau, n)), src: t });
    }
    return terms;
  }

  /* ---------- noise ---------- */
  /**
   * Noise spectral density at the lock-in input (V/rtHz) at frequency f,
   * broken into contributions. Idc = average photocurrent (A) for laser noise.
   */
  function noiseBudget(p, fe, f, Idc) {
    const ff = Math.sqrt(1 + p.fc / f);
    const res = RESERVE[p.reserve] || RESERVE.normal;
    const items = [];
    const hdet = 1 / Math.sqrt(1 + (f / fe.fdet) ** 2);
    if (fe.mode === 'current') {
      const hbw = 1 / Math.sqrt(1 + (f / fe.fbw) ** 2);
      const div = fe.divDC / Math.sqrt(1 + (f / fe.fdiv) ** 2);
      const g = fe.G * div * hbw;
      items.push({ key: 'johnson', label: 'Sample thermal + excess (1/f) noise', v: Math.sqrt(FOURKT / p.Rs) * ff * g });
      items.push({ key: 'laser', label: 'Laser intensity noise', v: p.rin * ff * Math.abs(Idc) * g * hdet });
      items.push({ key: 'rf', label: 'Pre-amp feedback resistor', v: Math.sqrt(FOURKT * fe.G) * hbw });
      const Ys = Math.hypot(1 / p.Rs, TWO_PI * f * p.Cin);
      items.push({ key: 'en', label: 'Pre-amp voltage noise \u00d7 noise gain', v: INSTR.preampEn * (1 + fe.G * Ys) * hbw });
      items.push({ key: 'in', label: 'Pre-amp current noise', v: INSTR.preampIn * fe.G * hbw });
    } else {
      const x = f / fe.frc;
      const hrc = 1 / Math.sqrt(1 + x * x);
      const Z = fe.Rp * hrc;
      items.push({ key: 'johnson', label: 'Sample thermal + excess (1/f) noise', v: Math.sqrt(FOURKT * fe.Rp) * hrc * ff });
      items.push({ key: 'laser', label: 'Laser intensity noise', v: p.rin * ff * Math.abs(Idc) * Z * hdet });
      items.push({ key: 'in', label: 'Lock-in input current noise \u00d7 |Z|', v: INSTR.lockinIn * Z });
    }
    items.push({ key: 'lia', label: 'Lock-in input voltage noise', v: INSTR.lockinEn * res.noise });
    let s = 0;
    for (const it of items) s += it.v * it.v;
    return { items, total: Math.sqrt(s), oneOverF: ff };
  }

  /** Approximate bandwidth of the lock-in input signal (for overload / scope noise). */
  function inputBandwidth(fe) {
    return Math.min(1e5, (Math.PI / 2) * Math.min(...fe.polesNoDet));
  }

  /* ---------- the sample (SPCM device) ---------- */
  const SAMPLE_L = 20; // scan field (um), centred on 0
  const FINE = 200; // fine grid for the device model
  const FLAKE = [[-7.5, -3.2], [-3, -4.6], [2.5, -4.2], [6.8, -2.6], [7.6, 0.8], [5.8, 3.9], [0.5, 4.6], [-4.5, 4.1], [-7.9, 1.2]];
  const ELECTRODES = [
    { x0: -10.5, x1: -4, y0: -6.5, y1: 6.5, name: 'Source' },
    { x0: 4, x1: 10.5, y0: -6.5, y1: 6.5, name: 'Drain' },
  ];
  const GB = [[-1.2, -4.6], [1.4, 4.6]]; // grain boundary
  const DEFECT = [1.8, -1.6];
  const FEATURES = [
    { name: 'Source contact (Schottky barrier)', x: -3.6, y: 0.5 },
    { name: 'Drain contact (opposite band bending)', x: 3.6, y: 0.5 },
    { name: 'Grain boundary', x: 0.13, y: 0.0 },
    { name: 'Defect / local doping', x: DEFECT[0], y: DEFECT[1] },
    { name: 'Bare substrate', x: 0, y: -7.5 },
  ];

  function inPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function distToSeg(x, y, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
  }

  let RAW = null;
  function rawMaps() {
    if (RAW) return RAW;
    const pc = new Float32Array(FINE * FINE);
    const refl = new Float32Array(FINE * FINE);
    const h = SAMPLE_L / FINE;
    for (let j = 0; j < FINE; j++) {
      const y = -SAMPLE_L / 2 + (j + 0.5) * h;
      for (let i = 0; i < FINE; i++) {
        const x = -SAMPLE_L / 2 + (i + 0.5) * h;
        const flake = inPoly(x, y, FLAKE);
        let onE = -1;
        ELECTRODES.forEach((e, k) => {
          if (x >= e.x0 && x <= e.x1 && y >= e.y0 && y <= e.y1) onE = k;
        });
        let v = 0;
        if (flake) {
          if (onE < 0) {
            v += 1.0 * Math.exp(-(x + 4) / 0.7);
            v -= 0.8 * Math.exp(-(4 - x) / 0.7);
            const dg = distToSeg(x, y, GB[0], GB[1]);
            v += 0.3 * Math.exp(-(dg * dg) / (2 * 0.25 * 0.25));
            const dd2 = (x - DEFECT[0]) ** 2 + (y - DEFECT[1]) ** 2;
            v -= 0.45 * Math.exp(-dd2 / (2 * 0.35 * 0.35));
          } else if (onE === 0) {
            v += 0.3 * Math.exp((x + 4) / 0.4);
          } else {
            v -= 0.25 * Math.exp(-(x - 4) / 0.4);
          }
        }
        pc[j * FINE + i] = v;
        refl[j * FINE + i] = onE >= 0 ? 0.92 : flake ? 0.42 : 0.22;
      }
    }
    RAW = { pc, refl };
    return RAW;
  }

  function blur(src, M, sigmaPx) {
    const s = Math.max(0.3, sigmaPx);
    const r = Math.ceil(3 * s);
    const k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * s * s));
    for (let i = 0; i < k.length; i++) k[i] /= sum;
    const tmp = new Float32Array(M * M);
    const out = new Float32Array(M * M);
    for (let y = 0; y < M; y++) {
      for (let x = 0; x < M; x++) {
        let a = 0;
        for (let i = -r; i <= r; i++) a += k[i + r] * src[y * M + clamp(x + i, 0, M - 1)];
        tmp[y * M + x] = a;
      }
    }
    for (let y = 0; y < M; y++) {
      for (let x = 0; x < M; x++) {
        let a = 0;
        for (let i = -r; i <= r; i++) a += k[i + r] * tmp[clamp(y + i, 0, M - 1) * M + x];
        out[y * M + x] = a;
      }
    }
    return out;
  }
  function maxAbs(a) {
    let m = 0;
    for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]));
    return m;
  }
  let NORM = null;
  /**
   * Builds the device for a given laser spot FWHM (um). Photocurrent is normalised
   * so that the brightest feature gives 1.0 for a 1 um spot: bigger spots blur and
   * lower the peak (resolution!), smaller spots sharpen it.
   */
  function buildSample(spotFWHM) {
    const raw = rawMaps();
    const h = SAMPLE_L / FINE;
    if (NORM === null) NORM = 1 / maxAbs(blur(raw.pc, FINE, 1 / 2.3548 / h));
    const sig = spotFWHM / 2.3548 / h;
    const pc = blur(raw.pc, FINE, sig);
    for (let i = 0; i < pc.length; i++) pc[i] *= NORM;
    const refl = blur(raw.refl, FINE, sig);
    const sampleArr = (arr, x, y) => {
      const fx = clamp((x + SAMPLE_L / 2) / h - 0.5, 0, FINE - 1.001);
      const fy = clamp((y + SAMPLE_L / 2) / h - 0.5, 0, FINE - 1.001);
      const i = Math.floor(fx), j = Math.floor(fy);
      const tx = fx - i, ty = fy - j;
      const a = arr[j * FINE + i], b = arr[j * FINE + i + 1];
      const c = arr[(j + 1) * FINE + i], d = arr[(j + 1) * FINE + i + 1];
      return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    };
    const gridCache = new Map();
    return {
      L: SAMPLE_L, M: FINE, pc, refl, spot: spotFWHM,
      maxAbs: maxAbs(pc),
      at: (x, y) => sampleArr(pc, x, y),
      reflAt: (x, y) => sampleArr(refl, x, y),
      pixelCenter: (N, i) => -SAMPLE_L / 2 + ((i + 0.5) * SAMPLE_L) / N,
      grid(N) {
        if (gridCache.has(N)) return gridCache.get(N);
        const g = new Float32Array(N * N);
        for (let r = 0; r < N; r++) {
          const y = -SAMPLE_L / 2 + ((r + 0.5) * SAMPLE_L) / N;
          for (let c = 0; c < N; c++) g[r * N + c] = sampleArr(pc, -SAMPLE_L / 2 + ((c + 0.5) * SAMPLE_L) / N, y);
        }
        gridCache.set(N, g);
        return g;
      },
    };
  }

  /* ---------- derived quantities used by the tutor and the GUI ---------- */
  function satScale(p, fe, I) {
    if (fe.mode !== 'current') return 1;
    const v = Math.abs(fe.dc) * Math.abs(I);
    return v > INSTR.preampVsat ? INSTR.preampVsat / v : 1;
  }

  /** Ideal (noise-free, fully settled) X+jY for local photocurrent I. */
  function idealZ(p, fe, I) {
    const n = p.harmonic;
    const c = signalCoeff(p.waveform, n);
    if (!c) return [0, 0];
    const a = cx.mul(feH(fe, n * p.fmod, true), cx.polar(c * I * satScale(p, fe, I), -n * INSTR.chopperPhaseDeg * DEG));
    return cx.mul(a, cx.polar(1, -p.phase * DEG));
  }

  function analyze(p, sample) {
    const fe = frontEnd(p);
    const n = p.harmonic;
    const F = n * p.fmod;
    const sl = SLOPES[p.slope];
    const B = enbw(p.tau, sl.n);
    const settle = sl.settle * p.tau;
    const Ib = p.Ipk * (sample ? sample.maxAbs : 1);
    const sat = satScale(p, fe, Ib);
    const coeff = signalCoeff(p.waveform, n);
    const sigIn = cx.mul(feH(fe, F, true), cx.polar(coeff * Ib * sat, -n * INSTR.chopperPhaseDeg * DEG));
    const sigRms = cx.abs(sigIn);
    const sigPhase = cx.arg(sigIn) / DEG; // signal phase relative to reference (deg)
    let dphi = sigPhase - p.phase;
    dphi = ((((dphi + 180) % 360) + 360) % 360) - 180;
    const noise = noiseBudget(p, fe, F, 0.5 * Ib);
    const outNoise = noise.total * Math.sqrt(B);
    const snr = sigRms / outNoise;

    const Hf = feH(fe, F, true);
    const feAtten = cx.abs(Hf) / Math.abs(fe.dc);
    let fePhase = cx.arg(cx.scale(Hf, Math.sign(fe.dc))) / DEG;

    // mains
    const lt = lineTones(p, fe);
    const kNear = Math.max(1, Math.round(F / p.fline));
    const dNear = Math.abs(F - kNear * p.fline);
    const ltNear = lt.find((t) => t.k === kNear);
    const lineNearIn = ltNear ? cx.abs(ltNear.a) : 0;
    const lineNearOut = lineNearIn * lpMag(dNear, p.tau, sl.n);
    const lineTerms = demod(lt, F, p.phase * DEG, p.tau, sl.n);
    let lineOutPk = 0;
    for (const t of lineTerms) lineOutPk += cx.abs(t.c);
    let lineInPk = 0;
    for (const t of lt) lineInPk += Math.SQRT2 * cx.abs(t.a);

    // ripple from the signal's own harmonics (2f, 4f ... products)
    const st = signalTones(p, fe);
    let ripplePk = 0;
    for (const t of demod(st, F, 0, p.tau, sl.n)) if (Math.abs(t.d) > 1e-9 * F) ripplePk += cx.abs(t.c) * Ib * sat;

    // input amplitude & overload
    const Bin = inputBandwidth(fe);
    const sigInPk = 0.5 * Math.abs(fe.dc) * Ib * sat * (cx.abs(feH(fe, p.fmod, true)) / Math.abs(fe.dc));
    const noiseInRms = noise.total * Math.sqrt(Bin);
    const inputPk = sigInPk + lineInPk + 3 * noiseInRms;
    const res = RESERVE[p.reserve];
    const inputRange = Math.min(INSTR.inputMaxV, p.sens * res.factor);
    const inputOverload = inputPk > inputRange;
    const preampV = fe.mode === 'current' ? Math.abs(fe.dc) * (Ib + Math.SQRT2 * p.iline * 2.5) : 0;
    const preampSat = fe.mode === 'current' && preampV > INSTR.preampVsat;
    const outPk = sigRms + lineOutPk + ripplePk + 3 * outNoise;
    const outputOverload = outPk > p.sens;
    const util = sigRms / p.sens;
    const quantStep = (2 * p.sens * 1.09) / Math.pow(2, INSTR.daqBits);

    const dwellRatio = p.dwell / settle;
    const scanTime = p.scanN * p.scanN * p.dwell * 1.1;
    const xFraction = Math.cos(dphi * DEG);

    return {
      fe, F, B, settle, Ib, sat, coeff, sigRms, sigPhase, dphi, xFraction, noise, outNoise, snr,
      feAtten, fePhase, kNear, dNear, lineNearIn, lineNearOut, lineOutPk, lineInPk, ripplePk,
      sigInPk, noiseInRms, inputPk, inputRange, inputOverload, preampV, preampSat, outPk, outputOverload,
      util, quantStep, dwellRatio, scanTime, Bin,
    };
  }

  /* ---------- gaussian random numbers ---------- */
  let spare = null;
  function randn() {
    if (spare !== null) {
      const s = spare;
      spare = null;
      return s;
    }
    let u = 0, v = 0, s = 0;
    do {
      u = Math.random() * 2 - 1;
      v = Math.random() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    spare = v * m;
    return u * m;
  }

  LIT.physics = {
    kB, TEMP, FOURKT, TWO_PI, DEG, clamp, cx, INSTR,
    TAU_LIST, SENS_LIST, GAIN_LIST, DWELL_LIST, SLOPES, RESERVE, DEFAULTS,
    enbw, lpH, lpMag, frontEnd, polesH, feH, signalCoeff, signalTones, lineTones, lineWeight,
    demod, noiseBudget, inputBandwidth, buildSample, satScale, idealZ, analyze, randn,
    SAMPLE_L, FLAKE, ELECTRODES, FEATURES,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = LIT.physics;
})();
