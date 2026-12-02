/*
 * engine.js \u2014 time-domain lock-in simulation.
 *
 * The lock-in's low-pass filter is integrated explicitly (cascaded first-order
 * stages, exact discretisation) for the slowly varying part of X+jY: the
 * position-dependent signal plus white noise whose variance is calibrated so the
 * filtered output has exactly density * sqrt(ENBW) rms. Everything that rotates
 * at an offset frequency (2f ripple, mains beats, ...) is added analytically
 * after the filter using the exact filter response at that offset.
 */
(function () {
  'use strict';
  const LIT = (globalThis.LIT = globalThis.LIT || {});
  const P = LIT.physics;
  const { cx, DEG, TWO_PI } = P;

  class Engine {
    constructor() {
      this.t = 0;
      this.sx = new Float64Array(4);
      this.sy = new Float64Array(4);
      this.chart = [];
      this.chartSpan = 1;
      this.lastRec = -1e99;
      this.gCache = new Map();
      this.beam = { x: -3.6, y: 0.5 };
      this.scan = null;
      this.flags = { input: -1e99, output: -1e99, preamp: -1e99 };
      this.onScanDone = null;
    }

    configure(p, sample) {
      this.p = { ...p };
      this.sample = sample;
      const fe = (this.fe = P.frontEnd(p));
      const sl = P.SLOPES[p.slope];
      const prevN = this.n || sl.n;
      this.n = sl.n;
      // keep filter continuity when the slope changes
      for (let i = prevN; i < this.n; i++) {
        this.sx[i] = this.sx[prevN - 1];
        this.sy[i] = this.sy[prevN - 1];
      }
      this.tau = p.tau;
      this.enbw = P.enbw(p.tau, sl.n);
      this.F = p.harmonic * p.fmod;
      const th = p.phase * DEG;
      const sigTerms = P.demod(P.signalTones(p, fe), this.F, th, p.tau, this.n);
      this.sigDC = [0, 0];
      this.sigAC = [];
      for (const t of sigTerms) {
        if (Math.abs(t.d) < 1e-9 * this.F) this.sigDC = cx.add(this.sigDC, t.raw);
        else if (cx.abs(t.c) > 1e-6 * cx.abs(t.raw)) this.sigAC.push(t);
      }
      this.lineTerms = P.demod(P.lineTones(p, fe), this.F, th, p.tau, this.n).filter((t) => cx.abs(t.c) > 0);
      this.e0 = P.noiseBudget(p, fe, this.F, 0).total;
      const nb1 = P.noiseBudget(p, fe, this.F, 1);
      this.eL = nb1.items.find((i) => i.key === 'laser').v; // per A of average photocurrent
      // input overload bookkeeping
      const lt = P.lineTones(p, fe);
      this.lineInPk = lt.reduce((s, t) => s + Math.SQRT2 * cx.abs(t.a), 0);
      this.noiseInRms0 = this.e0 * Math.sqrt(P.inputBandwidth(fe));
      this.sigInCoef = 0.5 * cx.abs(P.feH(fe, p.fmod, true));
      this.inputRange = Math.min(P.INSTR.inputMaxV, p.sens * P.RESERVE[p.reserve].factor);
      this.gCache.clear();
    }

    /** Local photocurrent (A) at a position (um). */
    pcAt(x, y) {
      return this.sample.at(x, y) * this.p.Ipk;
    }

    gFactor(alpha, dt) {
      if (alpha < 0.02) return 2 * dt * this.enbw;
      const key = Math.round(alpha * 2e4);
      const hit = this.gCache.get(key);
      if (hit) return hit;
      const n = this.n;
      const s = new Float64Array(n);
      let e = 0;
      for (let k = 0; k < 200000; k++) {
        let u = k === 0 ? 1 : 0;
        for (let i = 0; i < n; i++) {
          s[i] += alpha * (u - s[i]);
          u = s[i];
        }
        e += u * u;
        if (k > 10 * n && u * u < e * 1e-14) break;
      }
      this.gCache.set(key, e);
      return e;
    }

    noiseDensity(I) {
      const l = this.eL * 0.5 * Math.abs(I);
      return Math.sqrt(this.e0 * this.e0 + l * l);
    }

    checkFlags(I, sat) {
      const inPk = this.sigInCoef * Math.abs(I) * sat + this.lineInPk + 3 * this.noiseDensity(I) * Math.sqrt(P.inputBandwidth(this.fe));
      if (inPk > this.inputRange) this.flags.input = this.t;
      if (sat < 1) this.flags.preamp = this.t;
    }

    /** Advance the lock-in filter by dt with local photocurrent I. */
    advance(dt, I) {
      // A zero-length (or invalid) step would scale the noise by 1/sqrt(0) and
      // poison the filter with NaN forever, so it is simply skipped.
      if (!(dt > 0) || !Number.isFinite(dt) || !Number.isFinite(I)) return;
      const alpha = 1 - Math.exp(-dt / this.tau);
      const g = this.gFactor(alpha, dt);
      if (!(g > 0) || !Number.isFinite(g)) return;
      const sigma = (this.noiseDensity(I) * Math.sqrt(this.enbw)) / Math.sqrt(g);
      const sat = P.satScale(this.p, this.fe, I);
      let ux = this.sigDC[0] * I * sat + sigma * P.randn();
      let uy = this.sigDC[1] * I * sat + sigma * P.randn();
      const sx = this.sx, sy = this.sy;
      for (let i = 0; i < this.n; i++) {
        sx[i] += alpha * (ux - sx[i]);
        sy[i] += alpha * (uy - sy[i]);
        ux = sx[i];
        uy = sy[i];
      }
      if (!Number.isFinite(ux) || !Number.isFinite(uy)) {
        // never let a bad value persist in the filter state: restart it from zero
        this.sx.fill(0);
        this.sy.fill(0);
      }
      this.t += dt;
      this.checkFlags(I, sat);
    }

    /** Lock-in output X+jY right now (V rms). */
    output(I) {
      let x = this.sx[this.n - 1], y = this.sy[this.n - 1];
      const t = this.t;
      const sat = P.satScale(this.p, this.fe, I);
      const s = I * sat;
      for (const term of this.sigAC) {
        const ph = TWO_PI * ((term.d * t) % 1);
        const c = Math.cos(ph), sn = Math.sin(ph);
        x += s * (term.c[0] * c - term.c[1] * sn);
        y += s * (term.c[0] * sn + term.c[1] * c);
      }
      for (const term of this.lineTerms) {
        const ph = TWO_PI * ((term.d * t) % 1);
        const c = Math.cos(ph), sn = Math.sin(ph);
        x += term.c[0] * c - term.c[1] * sn;
        y += term.c[0] * sn + term.c[1] * c;
      }
      const fs = this.p.sens;
      if (Math.abs(x) > fs || Math.abs(y) > fs) this.flags.output = t;
      return [x, y];
    }

    record(I, force) {
      if (!force && this.t - this.lastRec < this.chartSpan / 900) return;
      const z = this.output(I);
      this.chart.push({ t: this.t, x: z[0], y: z[1] });
      this.lastRec = this.t;
      const tmin = this.t - this.chartSpan * 1.05;
      let k = 0;
      while (k < this.chart.length && this.chart[k].t < tmin) k++;
      if (k > 0) this.chart.splice(0, k);
    }

    resetChart() {
      this.chart = [];
      this.lastRec = -1e99;
    }

    /** Laser parked: run simDt seconds of simulated time. */
    runPark(simDt) {
      if (!(simDt > 0) || !Number.isFinite(simDt)) return;
      const I = this.pcAt(this.beam.x, this.beam.y);
      let dtTotal = simDt;
      const span = this.chartSpan;
      const memory = 12 * P.SLOPES[this.p.slope].settle * this.tau;
      if (dtTotal > span + memory) {
        // the filter forgets everything older than a few settling times: skip ahead
        this.t += dtTotal - (span + memory);
        dtTotal = span + memory;
        this.resetChart();
      }
      let steps = Math.ceil(dtTotal / (this.tau / 8));
      steps = Math.min(Math.max(steps, 1), 1500);
      const dt = dtTotal / steps;
      for (let k = 0; k < steps; k++) {
        this.advance(dt, I);
        this.record(I, false);
      }
    }

    /* ---------------- scanning ---------------- */
    startScan() {
      const N = this.p.scanN;
      this.scan = {
        N, r: 0, c: 0, acc: 0, done: false,
        X: new Float32Array(N * N).fill(NaN),
        Y: new Float32Array(N * N).fill(NaN),
        paramsAtStart: { ...this.p },
        changedDuring: false,
      };
      this.resetChart();
    }
    stopScan() {
      if (this.scan) this.scan.done = true;
    }

    quantize(v) {
      const fs = this.p.sens;
      const lim = 1.09 * fs;
      const c = Math.max(-lim, Math.min(lim, v));
      const step = (2 * lim) / Math.pow(2, P.INSTR.daqBits);
      return Math.round(c / step) * step;
    }

    doPixel() {
      const sc = this.scan;
      const N = sc.N;
      const grid = this.sample.grid(N);
      const dwell = this.p.dwell;
      const Ipk = this.p.Ipk;
      const xs = (i) => this.sample.pixelCenter(N, i);
      if (sc.c === 0 && sc.r > 0) {
        // fly-back: the beam sweeps back across the new row (10 % of a line time)
        const tFly = 0.1 * N * dwell;
        const K = Math.min(N, 32);
        for (let k = 0; k < K; k++) {
          const col = Math.round(((K - 1 - k) / (K - 1)) * (N - 1));
          const I = grid[sc.r * N + col] * Ipk;
          this.advance(tFly / K, I);
        }
      }
      const I = grid[sc.r * N + sc.c] * Ipk;
      this.beam = { x: xs(sc.c), y: xs(sc.r) };
      const K = Math.min(16, Math.max(1, Math.ceil(dwell / (this.tau / 4))));
      for (let k = 0; k < K; k++) {
        this.advance(dwell / K, I);
        if (k < K - 1) this.record(I, false);
      }
      const z = this.output(I);
      this.record(I, true);
      sc.X[sc.r * N + sc.c] = this.quantize(z[0]);
      sc.Y[sc.r * N + sc.c] = this.quantize(z[1]);
      sc.c++;
      if (sc.c >= N) {
        sc.c = 0;
        sc.r++;
        if (sc.r >= N) {
          sc.done = true;
          if (this.onScanDone) this.onScanDone(sc);
        }
      }
    }

    runScan(simDt) {
      const sc = this.scan;
      if (!sc || sc.done) return;
      if (!(simDt > 0) || !Number.isFinite(simDt)) return;
      sc.acc += simDt;
      let count = 0;
      const dwell = this.p.dwell;
      // more than one line per frame: keep the browser responsive
      const cap = 6000;
      while (sc.acc >= dwell && !sc.done && count < cap) {
        this.doPixel();
        sc.acc -= dwell + (sc.c === 1 && sc.r > 0 ? 0.1 * sc.N * dwell : 0);
        count++;
      }
      if (count >= cap) sc.acc = 0;
      if (sc.done) sc.acc = 0;
    }

    finishScan() {
      const sc = this.scan;
      if (!sc) return;
      let guard = 0;
      while (!sc.done && guard++ < 1e6) this.doPixel();
    }

    /* ---------------- scope trace (lock-in input) ---------------- */
    scope(I, nPts = 500) {
      const p = this.p, fe = this.fe;
      const f = p.fmod;
      const T = 3 / f;
      const dt = T / nPts;
      const t0 = Math.floor(this.t * f) / f;
      const v = new Float64Array(nPts);
      const ref = new Float64Array(nPts);
      const sat = P.satScale(p, fe, I);
      const ph0 = P.INSTR.chopperPhaseDeg * DEG;
      // signal: Fourier synthesis with Lanczos sigma factors (steady state through all poles)
      const mMax = p.waveform === 'sine' ? 1 : 151;
      const harm = [];
      for (let m = 1; m <= mMax; m++) {
        const c = P.signalCoeff(p.waveform, m);
        if (!c) continue;
        const H = P.feH(fe, m * f, true);
        const sigma = p.waveform === 'sine' ? 1 : Math.sin((Math.PI * m) / (mMax + 2)) / ((Math.PI * m) / (mMax + 2));
        const amp = Math.SQRT2 * c * cx.abs(H) * sigma * I * sat;
        if (Math.abs(amp) < 1e-6 * Math.abs(fe.dc * I) && m > 5) continue;
        harm.push({ w: TWO_PI * m * f, amp, ph: cx.arg(H) - m * ph0 });
      }
      const dcV = 0.5 * fe.dc * I * sat;
      const lt = P.lineTones(p, fe);
      const e = this.noiseDensity(I);
      const bw = Math.min(1 / (2 * dt), P.inputBandwidth(fe));
      const sn = e * Math.sqrt(bw);
      const vs = P.INSTR.preampVsat;
      let clipped = false;
      for (let s = 0; s < nPts; s++) {
        const tau = s * dt;
        let a = dcV;
        for (const h of harm) a += h.amp * Math.sin(h.w * tau + h.ph);
        const tabs = t0 + tau;
        for (const l of lt) a += Math.SQRT2 * cx.abs(l.a) * Math.sin(TWO_PI * ((l.f * tabs) % 1) + cx.arg(l.a));
        a += sn * P.randn();
        if (fe.mode === 'current' && Math.abs(a) > vs) {
          a = Math.sign(a) * vs;
          clipped = true;
        }
        v[s] = a;
        ref[s] = Math.sin(TWO_PI * p.harmonic * f * tau + p.phase * DEG);
      }
      return { v, ref, dt, T, clipped };
    }
  }

  LIT.Engine = Engine;
  if (typeof module !== 'undefined' && module.exports) module.exports = Engine;
})();
