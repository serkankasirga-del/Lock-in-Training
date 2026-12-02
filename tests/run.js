/* Simple self-checks of the physics model and the time-domain engine.  Run: node tests/run.js */
'use strict';
globalThis.LIT = {};
const P = require('../js/physics.js');
const Engine = require('../js/engine.js');

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failures++;
}
const near = (a, b, rel) => Math.abs(a - b) <= rel * Math.abs(b);

// ENBW of cascaded RC filters (SR830 manual values)
check('ENBW 6 dB/oct = 1/(4 tau)', near(P.enbw(1, 1), 0.25, 1e-12));
check('ENBW 12 dB/oct = 1/(8 tau)', near(P.enbw(1, 2), 0.125, 1e-12));
check('ENBW 18 dB/oct = 3/(32 tau)', near(P.enbw(1, 3), 3 / 32, 1e-12));
check('ENBW 24 dB/oct = 5/(64 tau)', near(P.enbw(1, 4), 5 / 64, 1e-12));

// Square-wave fundamental: sqrt(2)/pi of the peak (0..I chopped light)
check('Chopped square fundamental = 0.450 I', near(P.signalCoeff('square', 1), 0.4502, 1e-3));
check('Square has no even harmonics', P.signalCoeff('square', 2) === 0);
check('Sine modulation fundamental = 0.354 I', near(P.signalCoeff('sine', 1), 0.3536, 1e-3));

// Front end: voltage mode RC corner
{
  const p = { ...P.DEFAULTS, mode: 'voltage', Rs: 1e9, Cin: 200e-12 };
  const fe = P.frontEnd(p);
  const Rp = 1e9 * 1e7 / (1e9 + 1e7);
  check('Voltage-mode RC corner', near(fe.frc, 1 / (2 * Math.PI * Rp * 225e-12), 1e-9), `${fe.frc.toFixed(1)} Hz`);
  const H = P.feH(fe, fe.frc, false);
  check('-3 dB at RC corner', near(P.cx.abs(H) / Rp, Math.SQRT1_2, 1e-9));
}

// Demodulation: tone exactly at reference gives |a| e^{j(phi-theta)}
{
  const a = P.cx.polar(1e-3, 30 * P.DEG);
  const terms = P.demod([{ f: 1000, a }], 1000, 10 * P.DEG, 0.1, 2);
  const dc = terms.find((t) => Math.abs(t.d) < 1e-9);
  check('Demod DC term phase = phi - theta', near(P.cx.arg(dc.c) / P.DEG, 20, 1e-9));
  const twoF = terms.find((t) => Math.abs(t.d + 2000) < 1e-9);
  check('2f term present and filtered', twoF && P.cx.abs(twoF.c) < 1e-3 * 1e-3);
}

// Engine statistics: mean and rms noise match analytic prediction
const sample = P.buildSample(1.0);
for (const slope of [6, 12, 24]) {
  const p = { ...P.DEFAULTS, slope, tau: 10e-3, iline: 0 };
  const m = P.analyze(p, sample);
  const e = new Engine();
  e.configure(p, sample);
  // park on the brightest pixel
  let best = { v: 0 };
  for (let j = 0; j < 200; j++) for (let i = 0; i < 200; i++) {
    const x = -10 + (i + 0.5) * 0.1, y = -10 + (j + 0.5) * 0.1;
    const v = Math.abs(sample.at(x, y));
    if (v > best.v) best = { v, x, y };
  }
  e.beam = { x: best.x, y: best.y };
  e.chartSpan = 1e9; // no decimation logic interference
  const I = e.pcAt(best.x, best.y);
  for (let k = 0; k < 4000; k++) e.advance(p.tau / 8, I); // settle
  const xs = [], ys = [];
  const decor = 3 * P.SLOPES[slope].settle * p.tau;
  for (let k = 0; k < 3000; k++) {
    const steps = Math.ceil(decor / (p.tau / 8));
    for (let s = 0; s < steps; s++) e.advance(p.tau / 8, I);
    const z = e.output(I);
    xs.push(z[0]); ys.push(z[1]);
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const std = (a) => { const mu = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - mu) ** 2, 0) / (a.length - 1)); };
  const ideal = P.idealZ(p, P.frontEnd(p), I);
  const R = Math.hypot(mean(xs), mean(ys));
  check(`Engine mean R (${slope} dB)`, near(R, P.cx.abs(ideal), 0.03), `${(R * 1e3).toFixed(4)} mV vs ${(P.cx.abs(ideal) * 1e3).toFixed(4)} mV`);
  // noise density at this exact spot (analyze() uses the brightest spot too)
  check(`Engine X noise = e*sqrt(ENBW) (${slope} dB)`, near(std(xs), m.outNoise, 0.08), `${(std(xs) * 1e6).toFixed(2)} uV vs ${(m.outNoise * 1e6).toFixed(2)} uV`);
}

// Engine with coarse steps (dt > tau) still produces calibrated noise
{
  const p = { ...P.DEFAULTS, tau: 1e-3, slope: 24, iline: 0 };
  const e = new Engine();
  e.configure(p, sample);
  const xs = [];
  for (let k = 0; k < 20000; k++) { e.advance(0.02, 0); xs.push(e.output(0)[0]); }
  const mu = xs.reduce((s, v) => s + v, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, v) => s + (v - mu) ** 2, 0) / xs.length);
  const pred = e.e0 * Math.sqrt(e.enbw);
  check('Coarse-step noise calibration', near(sd, pred, 0.05), `${(sd * 1e6).toFixed(2)} vs ${(pred * 1e6).toFixed(2)} uV`);
}

// Step response: 99 % settling time
{
  for (const slope of [6, 12, 18, 24]) {
    const p = { ...P.DEFAULTS, slope, tau: 1, iline: 0, rin: 0, Rs: 1e12, mode: 'current' };
    const e = new Engine();
    e.configure(p, sample);
    e.e0 = 0; e.eL = 0; // noiseless
    e.sigAC = [];
    const I = 1e-9;
    const target = P.cx.abs(P.idealZ(p, e.fe, I));
    let t = 0;
    const dt = 1e-3;
    while (P.cx.abs(e.output(I)) < 0.99 * target && t < 50) { e.advance(dt, I); t += dt; }
    check(`99 % settling ${slope} dB/oct`, near(t, P.SLOPES[slope].settle, 0.03), `${t.toFixed(2)} tau`);
  }
}

// A full scan runs and produces finite data
{
  const p = { ...P.DEFAULTS, scanN: 32 };
  const e = new Engine();
  e.configure(p, sample);
  e.startScan();
  e.finishScan();
  const finite = Array.from(e.scan.X).every(Number.isFinite);
  check('Scan completes with finite data', e.scan.done && finite);
}

// Regression: browsers can deliver two animation frames with the same timestamp.
// A zero-length step must not turn the lock-in output into NaN.
{
  const p = { ...P.DEFAULTS };
  const e = new Engine();
  e.configure(p, sample);
  e.chartSpan = 0.5;
  e.runPark(0.016);
  e.runPark(0);
  e.advance(0, 1e-10);
  e.runPark(0.016);
  e.runScan(0);
  const z = e.output(1e-10);
  check('Zero-length frames keep the output finite', Number.isFinite(z[0]) && Number.isFinite(z[1]));
  e.startScan();
  e.runScan(0);
  e.finishScan();
  check('Scan after zero-length frames has finite pixels', Array.from(e.scan.X).every(Number.isFinite));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
