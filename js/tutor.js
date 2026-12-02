/*
 * tutor.js \u2014 the teaching layer: what every parameter means, what a change did,
 * a live "health check" of the measurement and guided lessons.
 */
(function () {
  'use strict';
  const LIT = (globalThis.LIT = globalThis.LIT || {});
  const P = LIT.physics;
  const fmt = (...a) => LIT.plot.fmt(...a);
  const db = (r) => (20 * Math.log10(r)).toFixed(1) + ' dB';
  const pct = (r) => (100 * r).toFixed(r < 0.1 ? 1 : 0) + ' %';
  const x = (r) => (r >= 10 ? r.toFixed(0) : r >= 1 ? r.toFixed(2) : r.toPrecision(2)) + '\u00d7';

  /* ------------------------------------------------------------------ */
  /* Static information about every control                              */
  /* ------------------------------------------------------------------ */
  const INFO = {
    Ipk: {
      label: 'Signal strength',
      what: 'The peak photocurrent the sample produces when the focused laser sits on its strongest feature (the source contact). It is set by laser power, absorption and how efficiently the built-in field separates electron\u2013hole pairs.',
      rule: 'Signal scales linearly with laser power, until heating or saturation sets in. More signal is the cheapest way to better SNR \u2014 unless laser intensity noise (which grows with the signal) is already the dominant noise source.',
    },
    Rs: {
      label: 'Sample resistance',
      what: 'The two-terminal resistance of the device between the contacts the photocurrent flows through. It acts as the internal resistance of the photocurrent source and as a thermal (Johnson) noise source: current noise \u221a(4kT/R), voltage noise \u221a(4kTR).',
      rule: 'Low-resistance samples: measure current with a transimpedance pre-amp (Johnson current noise is large, amplifier voltage noise is amplified by R_f/R_s). High-resistance samples (\u2273 1 M\u03a9): never use the lock-in\'s voltage input \u2014 R_s \u00d7 C forms a low-pass filter that eats the signal; a current pre-amp holds the sample at virtual ground and avoids it.',
    },
    Cin: {
      label: 'Device + cable capacitance',
      what: 'Capacitance from the device, bond pads and the coaxial cable to the amplifier (\u2248 100 pF per metre of coax). It shunts the signal at high frequency and, in current mode, multiplies the pre-amp voltage noise by 2\u03c0fC\u00b7R_f.',
      rule: 'Keep cables short, use a pre-amp close to the sample, and do not raise f_mod higher than you need.',
    },
    tauDet: {
      label: 'Intrinsic photoresponse time',
      what: 'How fast the photocurrent itself follows the light. Photovoltaic response at a junction is fast (ns\u2013\u00b5s); photothermoelectric and bolometric responses are limited by heat flow (\u00b5s\u2013ms); trap-dominated photoconductors can be seconds.',
      rule: 'If 2\u03c0\u00b7f_mod\u00b7\u03c4_det \u2273 1 the lock-in signal drops and acquires a phase lag. Measuring the signal versus f_mod (amplitude and phase) is a standard way to identify the photocurrent mechanism.',
    },
    fmod: {
      label: 'Modulation frequency',
      what: 'How often the laser is switched on and off (chopper blade frequency or laser-diode modulation). The lock-in only looks at a narrow band around this frequency (or a harmonic of it).',
      rule: 'Choose f_mod (a) above the 1/f corner of laser and sample noise, (b) away from mains harmonics (50/60 Hz \u00d7 n) \u2014 use \u201codd\u201d values like 733 Hz or 1.37 kHz, (c) well below the bandwidth of the sample, pre-amp and photoresponse, and (d) high enough that the time constant can be \u2265 several periods.',
    },
    waveform: {
      label: 'Modulation waveform',
      what: 'An optical chopper produces a square wave in light intensity (0 \u2194 full power). A modulated laser diode, AOM or EOM can produce a sinusoid.',
      rule: 'The lock-in measures only the RMS amplitude of the Fourier component at the reference frequency: \u221a2/\u03c0 \u2248 0.450 \u00d7 I_pk for a 50 % square, but only 1/(2\u221a2) \u2248 0.354 \u00d7 I_pk for a full-depth sine. A square wave also has odd harmonics (3f, 5f\u2026) and no even ones.',
    },
    fline: {
      label: 'Mains frequency',
      what: 'The power-line frequency (50 Hz in Europe/Asia, 60 Hz in the Americas). Pickup appears at the fundamental and its harmonics, odd ones being strongest.',
      rule: 'A frequency that is safe at 50 Hz can sit right on a 60 Hz harmonic (e.g. 300 Hz, 600 Hz are both!).',
    },
    iline: {
      label: 'Mains pickup',
      what: 'Interference coupled from power lines, ground loops and nearby equipment, expressed as an equivalent current injected at the amplifier input.',
      rule: 'Fix it at the source (shielding, single-point grounding, battery-powered pre-amp). The lock-in rejects it only if f_mod is far from every mains harmonic compared with the filter bandwidth, and if it does not overload the input.',
    },
    fc: {
      label: '1/f noise corner',
      what: 'Below this frequency, excess (flicker) noise of the sample and the laser rise above their white level, roughly \u221d 1/f in power.',
      rule: 'This is the main reason for modulating at all: the lock-in translates the measurement from DC \u2014 where drift and 1/f noise dominate \u2014 to f_mod. Keep f_mod above the corner.',
    },
    rin: {
      label: 'Laser intensity noise (RIN)',
      what: 'Relative fluctuations of the laser power per \u221aHz. They produce photocurrent noise proportional to the photocurrent itself.',
      rule: 'Signal-proportional noise sets a ceiling on SNR that more laser power or gain cannot beat; only a quieter laser, higher f_mod (past its 1/f region) or referencing to a monitor photodiode help.',
    },
    mode: {
      label: 'Front end',
      what: 'Current mode: a transimpedance pre-amplifier converts the photocurrent to a voltage, V = \u2212G\u00b7I, holding the sample at virtual ground. Voltage mode: the sample is connected straight to the lock-in\'s 10 M\u03a9 voltage input, so you measure the photovoltage I \u00d7 (R_s \u2225 10 M\u03a9 \u2225 C).',
      rule: 'SPCM is normally done in current mode (short-circuit photocurrent). Voltage mode only works for low-impedance samples at low f_mod. Note: most transimpedance amplifiers invert, which adds 180\u00b0 to the measured phase.',
    },
    gain: {
      label: 'Pre-amp gain',
      what: 'Transimpedance gain in V/A. Higher gain means larger output and lower feedback-resistor noise (\u221a(4kT/R_f) in current), but lower bandwidth (here \u2248 10\u00b9\u00b2 Hz\u00b7\u03a9 / G) and earlier saturation (10 V output).',
      rule: 'Use the highest gain that keeps the bandwidth \u2265 3\u20135 \u00d7 f_mod and the output below saturation at the brightest point of the map.',
    },
    sens: {
      label: 'Sensitivity (full scale)',
      what: 'The RMS input signal that gives full-scale (10 V) on the X/Y analog outputs and the bar meters. It also sets how large an input the lock-in tolerates before INPUT OVERLOAD (sensitivity \u00d7 dynamic reserve).',
      rule: 'Pick the most sensitive range for which the strongest signal in the map stays below full scale. In a DSP lock-in the sensitivity barely changes the SNR \u2014 but too coarse a range wastes the resolution of the DAQ that records the analog outputs, and too fine a range clips (OVLD).',
    },
    tau: {
      label: 'Time constant \u03c4',
      what: 'The time constant of the lock-in\'s low-pass filter after the mixer. It sets the equivalent noise bandwidth (ENBW) around f_ref and the response time of the output.',
      rule: 'Output noise \u221d 1/\u221a\u03c4; settling to 99 % takes 4.6/6.6/8.4/10 \u03c4 for 6/12/18/24 dB/oct. In a scan, the dwell time per pixel must be \u2265 the settling time, otherwise features smear along the fast-scan direction.',
    },
    slope: {
      label: 'Filter slope',
      what: 'Number of cascaded RC stages (6 dB/oct each). Steeper filters reject interference far from f_ref much more strongly and have a smaller ENBW for the same \u03c4.',
      rule: '12 or 18 dB/oct is a good default. Steeper slope \u2192 better rejection of nearby mains harmonics and of the 2f ripple, at the cost of a longer settling time in multiples of \u03c4.',
    },
    reserve: {
      label: 'Dynamic reserve',
      what: 'How large a non-signal input (interference, noise) the lock-in tolerates relative to full scale before its input stages overload. Higher reserve puts less gain before the mixer, which costs extra input noise.',
      rule: 'Use the lowest reserve that does not give INPUT OVERLOAD. If you need high reserve, first try to reduce the interference itself.',
    },
    phase: {
      label: 'Reference phase \u03b8',
      what: 'The lock-in multiplies the input by reference sinusoids shifted by \u03b8. X = R cos(\u03c6 \u2212 \u03b8) and Y = R sin(\u03c6 \u2212 \u03b8), where \u03c6 is the signal phase.',
      rule: 'Auto-phase on a known feature so the signal lies along +X, then keep \u03b8 fixed for the whole map. The sign of X then tells you the direction of the photocurrent; Y shows parts of the response that are delayed (slow mechanisms, RC).',
    },
    harmonic: {
      label: 'Detection harmonic',
      what: 'The lock-in can demodulate at n \u00d7 f_ref. Used for nonlinear responses (e.g. 2f detection of a quadratic effect).',
      rule: 'A 50 % duty chopped signal has no even harmonics and its 3rd harmonic is 1/3 of the fundamental. Use 1f for SPCM.',
    },
    scanN: {
      label: 'Pixels per line',
      what: 'The image has N \u00d7 N pixels over a 20 \u00d7 20 \u00b5m field.',
      rule: 'Pixel size should be \u2272 half the spot size (Nyquist). More pixels cost scan time quadratically.',
    },
    dwell: {
      label: 'Dwell time per pixel',
      what: 'How long the beam sits on each pixel before the lock-in output is recorded.',
      rule: 'Dwell \u2265 settling time (\u2248 5\u201310 \u03c4). If you need less noise, increase both \u03c4 and dwell; if you need a faster scan, decrease both and accept more noise.',
    },
    spot: {
      label: 'Laser spot size (FWHM)',
      what: 'Diameter of the focused laser spot. The measured map is the true photocurrent distribution convolved with the spot.',
      rule: 'Smaller spot \u2192 sharper features and higher peak current (same power in a smaller area). Diffraction limit \u2248 0.5 \u03bb / NA.',
    },
    mapQty: {
      label: 'Map display',
      what: 'Which lock-in quantity to show: X (in-phase), Y (quadrature), R = \u221a(X\u00b2+Y\u00b2) or \u03b8.',
      rule: 'Show X (properly phased) for SPCM: it keeps the sign of the photocurrent and its noise averages to zero. R throws the sign away and its noise floor is biased positive.',
    },
    speed: {
      label: 'Simulation speed',
      what: 'How fast simulated time runs compared with real time.',
      rule: 'At 1\u00d7 everything happens at the real speed of the experiment \u2014 a useful reality check for long time constants.',
    },
  };

  /* ------------------------------------------------------------------ */
  /* Live health check of the measurement                                */
  /* ------------------------------------------------------------------ */
  function health(p, m) {
    const out = [];
    const add = (id, lvl, title, text) => out.push({ id, lvl, title, text });
    const fe = m.fe;

    if (m.coeff === 0) {
      add('noharm', 'bad', `No signal at ${p.harmonic}f`, `A 50 % duty chopped signal has no component at even harmonics. You are measuring only noise and interference. Use 1f (or 3f for 1/3 of the signal).`);
    }
    if (m.preampSat) {
      add('presat', 'bad', 'Pre-amp saturated', `G \u00d7 I \u2248 ${fmt(m.preampV, 'V')} exceeds the ${P.INSTR.preampVsat} V output swing. The waveform is clipped and the lock-in reading is compressed and non-linear. Lower the gain.`);
    }
    if (m.inputOverload) {
      add('inovl', 'bad', 'Input overload', `Input peaks \u2248 ${fmt(m.inputPk, 'V')} but the input range at this sensitivity and reserve is ${fmt(m.inputRange, 'V')}. Readings are invalid. Choose a larger full scale, a higher dynamic reserve, less pre-amp gain, or reduce the mains pickup.`);
    }
    if (m.outputOverload && !m.inputOverload) {
      add('outovl', 'bad', 'Output overload', `Signal + interference (\u2248 ${fmt(m.outPk, 'V')}) exceeds the ${fmt(p.sens, 'V')} full scale. X/Y clip at the brightest features. Increase the sensitivity range.`);
    } else if (!m.outputOverload && m.util < 0.05 && m.coeff > 0) {
      const q = m.quantStep > 0.3 * m.outNoise;
      add('underuse', q ? 'warn' : 'info', 'Full scale poorly used', `The strongest signal is only ${pct(m.util)} of full scale.` + (q ? ` The DAQ step (${fmt(m.quantStep, 'V')}) is comparable to the noise (${fmt(m.outNoise, 'V')}): the map will show digitisation steps. Pick a more sensitive range.` : ' Fine for a DSP lock-in, but a more sensitive range would use the analog outputs better.'));
    }
    if (m.feAtten < 0.3) {
      add('fe', 'bad', 'Signal lost in the front end', `Only ${pct(m.feAtten)} of the signal survives the front end at ${fmt(m.F, 'Hz')} (phase shift ${m.fePhase.toFixed(0)}\u00b0). ` + feCause(p, m));
    } else if (m.feAtten < 0.8) {
      add('fe', 'warn', 'Front-end bandwidth limits the signal', `${pct(m.feAtten)} of the signal reaches the lock-in at ${fmt(m.F, 'Hz')}, with a ${m.fePhase.toFixed(0)}\u00b0 phase lag. ` + feCause(p, m));
    }
    if (fe.mode === 'current' && fe.divDC < 0.9) {
      add('div', 'warn', 'Photocurrent leaks through the sample', `R_s (${fmt(p.Rs, '\u03a9')}) is not much larger than the pre-amp input impedance (${fmt(fe.Rin, '\u03a9')}): only ${pct(fe.divDC)} of the photocurrent reaches the amplifier, the rest circulates inside the device.`);
    }
    if (m.coeff > 0) {
      const ad = Math.abs(m.dphi);
      if (ad > 3 && ad < 177) {
        add('phase', 'warn', 'Signal not aligned with X', `The signal phase is ${m.sigPhase.toFixed(1)}\u00b0 but \u03b8 = ${p.phase.toFixed(1)}\u00b0: X carries only cos(\u0394\u03c6) = ${m.xFraction.toFixed(2)} of the signal and part of it sits in Y. Use AUTO PHASE on a known feature.`);
      } else if (ad >= 177) {
        add('phase', 'info', 'Phase is 180\u00b0 off', 'The signal is aligned with \u2212X: the source contact appears negative. That is legitimate if done on purpose \u2014 just be consistent and remember the pre-amp inverts.');
      } else {
        add('phase', 'ok', 'Phase aligned', `\u0394\u03c6 = ${m.dphi.toFixed(1)}\u00b0: the photocurrent at the source contact lies along +X.`);
      }
    }
    if (m.dNear < 0.01) {
      add('mains', 'bad', 'f_ref sits on a mains harmonic', `${m.kNear} \u00d7 ${p.fline} Hz = ${fmt(m.kNear * p.fline, 'Hz')} is exactly your reference. Mains pickup becomes an offset indistinguishable from the signal and drifts with the mains phase. Move f_mod.`);
    } else if (m.lineOutPk > 0.5 * m.outNoise && m.lineOutPk > 0.02 * m.sigRms) {
      add('mains', 'warn', 'Mains interference leaks through', `Nearest mains harmonic: ${m.kNear} \u00d7 ${p.fline} Hz, \u0394 = ${fmt(m.dNear, 'Hz')} from f_ref. The filter only suppresses it by ${db(P.lpMag(m.dNear, p.tau, P.SLOPES[p.slope].n))}; it shows up as a ${fmt(m.dNear, 'Hz')} beat in X/Y of \u2248 ${fmt(m.lineOutPk, 'V')}. Move f_mod away from mains harmonics, increase \u03c4 or the slope.`);
    } else {
      add('mains', 'ok', 'Mains rejected', `Nearest mains harmonic is ${fmt(m.dNear, 'Hz')} away; residual (${fmt(m.lineOutPk, 'V')}) is below the noise.`);
    }
    if (m.noise.oneOverF > 2) {
      add('1f', 'warn', 'Working in the 1/f region', `At ${fmt(m.F, 'Hz')} the sample/laser noise is ${x(m.noise.oneOverF)} above its white level (corner ${fmt(p.fc, 'Hz')}). Raising f_mod would lower the noise.`);
    }
    if (m.ripplePk > 0.05 * m.sigRms && m.coeff > 0) {
      add('ripple', 'warn', '2f ripple on the output', `The mixer also produces a component at 2 f_ref (${fmt(2 * m.F, 'Hz')}). With \u03c4 = ${fmt(p.tau, 's')} it is attenuated only to ${pct(m.ripplePk / m.sigRms)} of the signal. Use \u03c4 \u226b 1/f_ref or a steeper slope.`);
    }
    if (m.coeff > 0) {
      if (m.snr < 3) add('snr', 'bad', 'Signal buried in noise', `SNR \u2248 ${m.snr.toFixed(1)} at the brightest feature. Weaker features will be invisible. Increase \u03c4 (and dwell), signal, or reduce noise (${dominant(m)} dominates).`);
      else if (m.snr < 10) add('snr', 'warn', 'Low SNR', `SNR \u2248 ${m.snr.toFixed(1)} at the brightest feature; weaker features (grain boundary, defect) are ~3\u00d7 smaller. Dominant noise: ${dominant(m)}.`);
      else add('snr', 'ok', 'Good SNR', `SNR \u2248 ${m.snr.toFixed(0)} at the brightest feature. Dominant noise: ${dominant(m)}.`);
    }
    if (m.dwellRatio < 0.5) {
      add('dwell', 'bad', 'Scan will smear', `Dwell ${fmt(p.dwell, 's')} \u226a settling ${fmt(m.settle, 's')}: each pixel still remembers the previous ones. Features will be smeared and shifted along the scan direction. Increase dwell or shorten \u03c4.`);
    } else if (m.dwellRatio < 1) {
      add('dwell', 'warn', 'Dwell slightly short', `Dwell ${fmt(p.dwell, 's')} < 99 % settling time ${fmt(m.settle, 's')}: sharp edges will be slightly smeared.`);
    } else if (m.dwellRatio > 20) {
      add('dwell', 'info', 'Dwell much longer than needed', `Dwell is ${x(m.dwellRatio)} the settling time. You could increase \u03c4 for less noise at the same scan time (${LIT.plot.fmtTime(m.scanTime)}).`);
    } else {
      add('dwell', 'ok', 'Dwell matches \u03c4', `Each pixel settles (dwell = ${x(m.dwellRatio)} settling time). Scan time \u2248 ${LIT.plot.fmtTime(m.scanTime)}.`);
    }
    if (fe.mode === 'voltage' && p.Rs > 1e6) {
      add('vmode', 'warn', 'High-impedance sample in voltage mode', `R_s \u2225 10 M\u03a9 = ${fmt(fe.Rp, '\u03a9')} with ${fmt(fe.Ct, 'F')} gives an RC corner at ${fmt(fe.frc, 'Hz')}. A current pre-amp is the right tool here.`);
    }
    if (p.waveform === 'square' && p.fmod > 10e3) {
      add('chop', 'info', 'Fast for a mechanical chopper', 'Mechanical choppers typically reach a few kHz (\u2272 10 kHz with many-slot blades). Above that, modulate the laser electrically or with an AOM/EOM.');
    }
    if (p.tau < 2 / m.F) {
      add('fewper', 'info', '\u03c4 shorter than a few reference periods', `\u03c4 = ${fmt(p.tau, 's')} spans only ${(p.tau * m.F).toFixed(1)} periods of f_ref: the filter cannot average out the 2f product well.`);
    }
    return out;
  }
  function feCause(p, m) {
    const fe = m.fe;
    const parts = [];
    const F = m.F;
    const fdet = fe.fdet;
    if (fe.mode === 'current') {
      if (fe.fbw < 3 * F) parts.push(`pre-amp bandwidth ${fmt(fe.fbw, 'Hz')} at gain ${fmt(fe.G, 'V/A')} \u2014 lower the gain`);
      if (fe.fdiv < 3 * F) parts.push(`R_in\u00b7C corner ${fmt(fe.fdiv, 'Hz')} \u2014 reduce cable capacitance`);
    } else if (fe.frc < 3 * F) {
      parts.push(`RC corner of the sample + cable ${fmt(fe.frc, 'Hz')} \u2014 use a current pre-amp or lower f_mod`);
    }
    if (fdet < 3 * F) parts.push(`intrinsic photoresponse (\u03c4_det = ${fmt(p.tauDet, 's')}, corner ${fmt(fdet, 'Hz')}) \u2014 lower f_mod`);
    return parts.length ? 'Cause: ' + parts.join('; ') + '.' : '';
  }
  function dominant(m) {
    let best = m.noise.items[0];
    for (const it of m.noise.items) if (it.v > best.v) best = it;
    return best.label.toLowerCase();
  }

  /* ------------------------------------------------------------------ */
  /* Narrative for a parameter change                                    */
  /* ------------------------------------------------------------------ */
  function valueText(key, v) {
    switch (key) {
      case 'Ipk': return fmt(v, 'A');
      case 'Rs': return fmt(v, '\u03a9');
      case 'Cin': return fmt(v, 'F');
      case 'tauDet': case 'tau': case 'dwell': return fmt(v, 's');
      case 'fmod': case 'fline': case 'fc': return fmt(v, 'Hz');
      case 'iline': return fmt(v, 'A');
      case 'rin': return v.toExponential(1) + ' /\u221aHz';
      case 'gain': return fmt(v, 'V/A');
      case 'sens': return fmt(v, 'V');
      case 'slope': return v + ' dB/oct';
      case 'phase': return (+v).toFixed(1) + '\u00b0';
      case 'harmonic': return v + 'f';
      case 'spot': return v.toFixed(2) + ' \u00b5m';
      case 'mode': return v === 'current' ? 'current pre-amp' : 'voltage input';
      case 'waveform': return v === 'square' ? 'chopper (square)' : 'sine';
      case 'reserve': return P.RESERVE[v].label;
      case 'speed': return v + '\u00d7';
      default: return String(v);
    }
  }

  function explain(key, oldV, newV, pO, pN, mO, mN) {
    const info = INFO[key] || {};
    const b = [];
    const r = (a, c) => c / a;
    const F = mN.F;
    switch (key) {
      case 'tau': {
        b.push(`ENBW: ${fmt(mO.B, 'Hz')} \u2192 ${fmt(mN.B, 'Hz')}. Noise in X scales as \u221aENBW, so output noise changed by ${x(Math.sqrt(mN.B / mO.B))} (${fmt(mO.outNoise, 'V')} \u2192 ${fmt(mN.outNoise, 'V')}).`);
        b.push(`Settling (99 %): ${fmt(mO.settle, 's')} \u2192 ${fmt(mN.settle, 's')}. Minimum sensible dwell per pixel is now ${fmt(mN.settle, 's')}, i.e. a ${pN.scanN}\u00d7${pN.scanN} map needs \u2265 ${LIT.plot.fmtTime(mN.settle * pN.scanN * pN.scanN)}.`);
        if (mN.lineOutPk !== mO.lineOutPk) b.push(`Residual mains beat in the output: ${fmt(mO.lineOutPk, 'V')} \u2192 ${fmt(mN.lineOutPk, 'V')} (the nearest harmonic is ${fmt(mN.dNear, 'Hz')} from f_ref).`);
        break;
      }
      case 'slope': {
        const nO = P.SLOPES[pO.slope].n, nN = P.SLOPES[pN.slope].n;
        b.push(`ENBW at the same \u03c4: ${fmt(mO.B, 'Hz')} \u2192 ${fmt(mN.B, 'Hz')}; noise ${x(Math.sqrt(mN.B / mO.B))}.`);
        b.push(`Attenuation of the nearest mains harmonic (\u0394 = ${fmt(mN.dNear, 'Hz')}): ${db(P.lpMag(mN.dNear, pN.tau, nO))} \u2192 ${db(P.lpMag(mN.dNear, pN.tau, nN))}. Attenuation of the 2f product: ${db(P.lpMag(2 * F, pN.tau, nO))} \u2192 ${db(P.lpMag(2 * F, pN.tau, nN))}.`);
        b.push(`The price: settling now takes ${P.SLOPES[pN.slope].settle} \u03c4 = ${fmt(mN.settle, 's')} instead of ${P.SLOPES[pO.slope].settle} \u03c4.`);
        break;
      }
      case 'fmod': {
        b.push(`Front end at ${fmt(F, 'Hz')}: ${pct(mN.feAtten)} of the signal is transmitted (was ${pct(mO.feAtten)}), phase lag ${mN.fePhase.toFixed(1)}\u00b0 (was ${mO.fePhase.toFixed(1)}\u00b0). ${mN.feAtten < 0.8 ? feCause(pN, mN) : ''}`);
        b.push(`1/f factor of sample & laser noise: ${x(mO.noise.oneOverF)} \u2192 ${x(mN.noise.oneOverF)} (corner ${fmt(pN.fc, 'Hz')}).`);
        b.push(`Nearest mains harmonic: ${mN.kNear} \u00d7 ${pN.fline} Hz = ${fmt(mN.kNear * pN.fline, 'Hz')}, ${fmt(mN.dNear, 'Hz')} away. ${mN.dNear < 5 * mN.B ? 'That is within a few filter bandwidths \u2014 expect beats in X/Y.' : 'Comfortably outside the filter bandwidth.'}`);
        if (Math.abs(mN.sigPhase - mO.sigPhase) > 2) b.push(`The signal phase moved from ${mO.sigPhase.toFixed(1)}\u00b0 to ${mN.sigPhase.toFixed(1)}\u00b0: any frequency-dependent delay shifts the phase, so re-phase after changing f_mod.`);
        break;
      }
      case 'Rs': {
        if (pN.mode === 'current') {
          b.push(`Johnson current noise \u221a(4kT/R_s): ${fmt(Math.sqrt(P.FOURKT / pO.Rs), 'A/\u221aHz')} \u2192 ${fmt(Math.sqrt(P.FOURKT / pN.Rs), 'A/\u221aHz')}. A lower resistance is a noisier current source.`);
          b.push(`The pre-amp's voltage noise is amplified by the noise gain 1 + R_f/R_s: ${x(1 + mO.fe.G / pO.Rs)} \u2192 ${x(1 + mN.fe.G / pN.Rs)}.`);
          b.push(`Fraction of photocurrent reaching the pre-amp (R_s vs R_in = ${fmt(mN.fe.Rin, '\u03a9')}): ${pct(mO.fe.divDC)} \u2192 ${pct(mN.fe.divDC)}.`);
        } else {
          b.push(`Photovoltage = I \u00d7 (R_s \u2225 10 M\u03a9): DC transimpedance ${fmt(mO.fe.Rp, '\u03a9')} \u2192 ${fmt(mN.fe.Rp, '\u03a9')}.`);
          b.push(`RC corner with ${fmt(mN.fe.Ct, 'F')}: ${fmt(mO.fe.frc, 'Hz')} \u2192 ${fmt(mN.fe.frc, 'Hz')}; at f_ref ${pct(mN.feAtten)} of the signal survives.`);
          b.push(`Johnson voltage noise \u221a(4kTR) grows as \u221aR, but the signal grows \u221d R until the RC corner bites.`);
        }
        break;
      }
      case 'Cin': {
        if (pN.mode === 'current') {
          b.push(`Input pole R_in\u00b7C: ${fmt(mO.fe.fdiv, 'Hz')} \u2192 ${fmt(mN.fe.fdiv, 'Hz')}. Pre-amp voltage-noise gain at f_ref includes 2\u03c0f\u00b7C\u00b7R_f, now ${x(2 * Math.PI * F * pN.Cin * mN.fe.G)}.`);
        } else {
          b.push(`RC corner: ${fmt(mO.fe.frc, 'Hz')} \u2192 ${fmt(mN.fe.frc, 'Hz')}.`);
        }
        break;
      }
      case 'tauDet':
        b.push(`Photoresponse corner 1/(2\u03c0\u03c4_det): ${fmt(mO.fe.fdet, 'Hz')} \u2192 ${fmt(mN.fe.fdet, 'Hz')}. At f_ref: amplitude ${pct(mN.feAtten)}, phase lag ${mN.fePhase.toFixed(1)}\u00b0.`);
        b.push('A slow response shows up as reduced X and a growing Y component. Sweeping f_mod and watching amplitude and phase is how you would measure \u03c4_det in the lab.');
        break;
      case 'Ipk':
        b.push(`Signal at the brightest feature: ${fmt(mO.sigRms, 'V')} \u2192 ${fmt(mN.sigRms, 'V')} rms at the lock-in.`);
        if (mN.noise.items.find((i) => i.key === 'laser').v > 0.5 * mN.noise.total) b.push('Laser intensity noise now dominates: it grows with the signal, so the SNR no longer improves with more light.');
        break;
      case 'mode':
        b.push(newV === 'current'
          ? `The pre-amp holds the sample at virtual ground and converts I \u2192 V with gain ${fmt(pN.gain, 'V/A')}. It inverts, so the signal phase jumps by 180\u00b0: ${mO.sigPhase.toFixed(0)}\u00b0 \u2192 ${mN.sigPhase.toFixed(0)}\u00b0.`
          : `Now the lock-in sees the photovoltage across R_s \u2225 10 M\u03a9 \u2225 C. Transimpedance at f_ref: |Z| = ${fmt(Math.abs(mN.fe.dc) * mN.feAtten, '\u03a9')}; phase ${mO.sigPhase.toFixed(0)}\u00b0 \u2192 ${mN.sigPhase.toFixed(0)}\u00b0.`);
        break;
      case 'gain':
        b.push(`Pre-amp bandwidth: ${fmt(mO.fe.fbw, 'Hz')} \u2192 ${fmt(mN.fe.fbw, 'Hz')} (gain \u00d7 bandwidth is roughly constant). At f_ref ${pct(mN.feAtten)} of the signal passes, phase lag ${mN.fePhase.toFixed(1)}\u00b0.`);
        b.push(`Feedback-resistor noise referred to the input \u221a(4kT/R_f): ${fmt(Math.sqrt(P.FOURKT / pO.gain), 'A/\u221aHz')} \u2192 ${fmt(Math.sqrt(P.FOURKT / pN.gain), 'A/\u221aHz')}. Output at the brightest point \u2248 ${fmt(mN.preampV, 'V')} (saturates at ${P.INSTR.preampVsat} V).`);
        b.push('Remember to adjust the lock-in sensitivity: the voltage at its input changed by ' + x(pN.gain / pO.gain) + '.');
        break;
      case 'sens':
        b.push(`Full scale ${fmt(oldV, 'V')} \u2192 ${fmt(newV, 'V')}. The strongest signal uses ${pct(mN.util)} of full scale. Input range (\u00d7 reserve) is ${fmt(mN.inputRange, 'V')}.`);
        b.push(`The SNR is unchanged (${mN.snr.toFixed(1)}): in a DSP lock-in the range mainly decides when you overload and how finely the analog output is digitised (DAQ step ${fmt(mN.quantStep, 'V')} vs noise ${fmt(mN.outNoise, 'V')}).`);
        break;
      case 'reserve':
        b.push(`Input range: ${fmt(mO.inputRange, 'V')} \u2192 ${fmt(mN.inputRange, 'V')} (input peaks \u2248 ${fmt(mN.inputPk, 'V')}). Lock-in input noise \u00d7${P.RESERVE[pN.reserve].noise} (${fmt(P.INSTR.lockinEn * P.RESERVE[pN.reserve].noise, 'V/\u221aHz')}).`);
        break;
      case 'phase':
        b.push(`\u0394\u03c6 = \u03c6_signal \u2212 \u03b8 = ${mN.dphi.toFixed(1)}\u00b0. X = R cos \u0394\u03c6 carries ${pct(Math.abs(mN.xFraction))}${mN.xFraction < 0 ? ' (negative)' : ''} of the signal, Y the rest (sin \u0394\u03c6 = ${Math.sin(mN.dphi * P.DEG).toFixed(2)}). R and the SNR of R are unaffected.`);
        break;
      case 'harmonic':
        b.push(`Fourier coefficient of the ${pN.waveform === 'square' ? 'square' : 'sine'} modulation at ${newV}f: ${mN.coeff.toFixed(3)} \u00d7 I_pk (1f: ${P.signalCoeff(pN.waveform, 1).toFixed(3)}).${mN.coeff === 0 ? ' Nothing to measure here!' : ''}`);
        break;
      case 'waveform':
        b.push(`Fundamental component: ${mO.coeff.toFixed(3)} \u2192 ${mN.coeff.toFixed(3)} \u00d7 I_pk. ${newV === 'sine' ? 'A sine has no harmonics (no 3f, 5f\u2026 lines in the spectrum) but ~21 % less fundamental than a chopped square.' : 'The square wave puts 81 % of its AC power in the fundamental and the rest in odd harmonics.'}`);
        break;
      case 'iline': case 'fline':
        b.push(`Mains at the nearest harmonic (${mN.kNear} \u00d7 ${pN.fline} Hz) at the lock-in input: ${fmt(mN.lineNearIn, 'V')}; after the filter: ${fmt(mN.lineNearOut, 'V')}. Total mains at the input \u2248 ${fmt(mN.lineInPk, 'V')} peak (input range ${fmt(mN.inputRange, 'V')}).`);
        break;
      case 'fc':
        b.push(`At f_ref the 1/f factor is ${x(mN.noise.oneOverF)}. Try moving f_mod below and above the corner and watch the noise floor in the spectrum.`);
        break;
      case 'rin': {
        const l = mN.noise.items.find((i) => i.key === 'laser');
        b.push(`Laser noise at the brightest spot: ${fmt(l.v, 'V/\u221aHz')} vs total ${fmt(mN.noise.total, 'V/\u221aHz')} (${pct((l.v * l.v) / (mN.noise.total * mN.noise.total))} of the noise power).`);
        break;
      }
      case 'dwell': case 'scanN':
        b.push(`Scan time \u2248 ${LIT.plot.fmtTime(mN.scanTime)}. Dwell / settling = ${x(mN.dwellRatio)} ${mN.dwellRatio < 1 ? '\u2192 expect smearing along the fast axis.' : '\u2192 each pixel settles.'}`);
        if (key === 'scanN') b.push(`Pixel size ${(20 / pN.scanN).toFixed(2)} \u00b5m vs spot ${pN.spot.toFixed(2)} \u00b5m ${20 / pN.scanN > pN.spot / 2 ? '\u2014 under-sampled: features may alias.' : '\u2014 adequately sampled.'}`);
        break;
      case 'spot':
        b.push(`Peak photocurrent at the source contact changed by ${x(mN.Ib / mO.Ib)} (same power, different focus); features are ${newV > oldV ? 'broader' : 'sharper'}.`);
        break;
      default:
        break;
    }
    // generic consequences
    if (!['phase', 'speed', 'mapQty', 'sens', 'dwell', 'scanN'].includes(key)) {
      if (Math.abs(r(mO.sigRms, mN.sigRms) - 1) > 0.02 && !['Ipk', 'tau', 'slope'].includes(key)) b.push(`Signal at the lock-in: ${fmt(mO.sigRms, 'V')} \u2192 ${fmt(mN.sigRms, 'V')}.`);
      if (Math.abs(r(mO.snr, mN.snr) - 1) > 0.02 && Number.isFinite(mN.snr)) b.push(`<b>SNR at the brightest feature: ${mO.snr.toPrecision(3)} \u2192 ${mN.snr.toPrecision(3)}</b> (${x(mN.snr / mO.snr)}).`);
    }
    const hO = health(pO, mO), hN = health(pN, mN);
    const bad = (h) => h.lvl === 'bad' || h.lvl === 'warn';
    for (const h of hN) if (bad(h) && !hO.find((o) => o.id === h.id && o.lvl === h.lvl)) b.push(`<span class="t-${h.lvl}">New: ${h.title}.</span>`);
    for (const h of hO) if (bad(h) && !hN.find((o) => o.id === h.id && bad(o))) b.push(`<span class="t-ok">Fixed: ${h.title}.</span>`);

    return {
      title: `${info.label || key}: ${valueText(key, oldV)} \u2192 ${valueText(key, newV)}`,
      what: info.what || '',
      effects: b,
      rule: info.rule || '',
    };
  }

  /* ------------------------------------------------------------------ */
  /* Guided lessons                                                      */
  /* ------------------------------------------------------------------ */
  const SRC = { x: -3.6, y: 0.5 };
  const LESSONS = [
    {
      id: 'phase',
      title: '1 \u00b7 First light: find the signal and set the phase',
      intro: 'The laser is parked on the <b>source contact</b>, where the Schottky barrier separates photo-excited carriers. The chopper modulates the beam at 733 Hz and sends its TTL reference to the lock-in. The photocurrent does not arrive in phase with that reference: the chopper blade position, the inverting pre-amp and every bandwidth limit add a delay. Right now the signal is split between X and Y \u2014 look at the readout.',
      setup: { phase: 0 },
      beam: SRC,
      goals: [
        { text: 'Put the whole signal into X: |Y| below 5 % of R', test: (c) => Math.abs(Math.sin(c.m.dphi * P.DEG)) < 0.05 },
        { text: '\u2026 with X positive on the source contact', test: (c) => Math.abs(c.m.dphi) < 3 },
      ],
      hints: ['Press AUTO PHASE: the lock-in rotates \u03b8 by atan2(Y, X) of the reading (here averaged over the chart window). A noisy reading gives a noisy phase \u2014 a longer \u03c4 helps.', 'Or use +90\u00b0/+180\u00b0 and fine-tune \u03b8 until Y hovers around zero.', 'If X is negative after auto-phase, the beam was on a negative feature \u2014 park it on the source contact (left electrode edge) and try again, or add 180\u00b0.'],
      debrief: 'Auto-phase makes the signal at the <i>current</i> beam position lie along +X. Do it on a feature whose sign you know, then <b>keep \u03b8 fixed for the entire map</b>: the sign of X now carries physics (the direction of the built-in field), and Y shows anything delayed relative to it.',
    },
    {
      id: 'tau',
      title: '2 \u00b7 Time constant: noise versus speed',
      intro: 'The laser power was turned down to 20 pA peak photocurrent, and the lock-in is set to a very short time constant. The reading jumps around wildly. Your job: get a usable SNR <i>and</i> make sure a scan with the chosen dwell time is still valid.',
      setup: { Ipk: 20e-12, tau: 300e-6, slope: 6, dwell: 3e-3, phase: 142.3 },
      beam: SRC,
      goals: [
        { text: 'SNR \u2265 10 at the source contact', test: (c) => c.m.snr >= 10 },
        { text: 'Pixel dwell \u2265 lock-in settling time', test: (c) => c.m.dwellRatio >= 1 },
      ],
      hints: ['Noise in X = (noise density) \u00d7 \u221aENBW, and ENBW = 1/(4\u03c4), 1/(8\u03c4), 3/(32\u03c4), 5/(64\u03c4) for 6\u202624 dB/oct.', 'Every \u00d710 in \u03c4 buys \u221a10 \u2248 3.2 in SNR \u2014 and costs \u00d710 in settling time.', 'Then raise the dwell time to at least the settling time shown in \u201cKey numbers\u201d. Note the scan time.'],
      debrief: 'SNR \u221d \u221a\u03c4, scan time \u221d \u03c4. There is no free lunch: halving the noise quadruples the measurement time. Steeper slopes give a little more noise reduction per \u03c4 but need more \u03c4\'s to settle.',
    },
    {
      id: 'mains',
      title: '3 \u00b7 Stay away from the mains',
      intro: 'Someone set the chopper to a \u201cnice round\u201d 150 Hz, and the lab has a ground loop. 150 Hz is exactly the 3rd harmonic of 50 Hz mains. Watch the spectrum and the strip chart.',
      setup: { fmod: 150, iline: 300e-12, tau: 30e-3, slope: 12, phase: 142.3 },
      beam: SRC,
      goals: [
        { text: 'Residual mains in X/Y below half the random noise', test: (c) => c.m.lineOutPk < 0.5 * c.m.outNoise && c.m.dNear > 0.01 },
        { text: 'f_ref also \u2265 5 Hz from every 60 Hz harmonic (the setup may travel)', test: (c) => Math.abs(c.m.F - Math.round(c.m.F / 60) * 60) >= 5 },
        { text: 'Keep the 1/f factor below 1.5', test: (c) => c.m.noise.oneOverF < 1.5 },
      ],
      hints: ['Pick an \u201cugly\u201d frequency, e.g. 733 Hz or 1.37 kHz, and check the zoomed spectrum around f_ref.', 'Increasing \u03c4 or the filter slope narrows the passband (the 15th harmonic at 750 Hz is only 17 Hz from 733 Hz!), but a pickup tone exactly at f_ref can never be filtered away.', 'Remember to re-phase after changing f_mod.'],
      debrief: 'Mains harmonics within the filter bandwidth leak through as slow beats, and an exact coincidence becomes a fake, drifting signal. Choose f_mod between mains harmonics (and above the 1/f corner), and fix the pickup at its source.',
    },
    {
      id: 'highR',
      title: '4 \u00b7 The 1 G\u03a9 sample',
      intro: 'A new, very resistive device (1 G\u03a9) is connected directly to the lock-in voltage input. The signal is tiny and strangely phase-shifted, and it changes with frequency.',
      setup: { Rs: 1e9, mode: 'voltage', fmod: 733, sens: 1e-3, phase: 0 },
      beam: SRC,
      goals: [
        { text: 'At least 70 % of the signal reaches the lock-in (front-end transmission)', test: (c) => c.m.feAtten >= 0.7 },
        { text: 'SNR \u2265 10', test: (c) => c.m.snr >= 10 },
        { text: 'No overload or saturation anywhere', test: (c) => !c.m.inputOverload && !c.m.outputOverload && !c.m.preampSat },
      ],
      hints: ['In voltage mode the photocurrent sees R_s \u2225 10 M\u03a9 \u2225 (C_cable + C_in): an RC low-pass with a corner of only ~70 Hz.', 'Switch the front end to \u201ccurrent pre-amp\u201d. Then choose a gain whose bandwidth is several times f_mod.', 'The signal at the lock-in will change by orders of magnitude \u2014 adjust the sensitivity.'],
      debrief: 'A transimpedance amplifier holds the sample at virtual ground, so the device capacitance never charges up: the RC corner moves from R_s\u00b7C to R_in\u00b7C. That is why SPCM on high-resistance devices is (almost) always done in current mode.',
    },
    {
      id: 'gbw',
      title: '5 \u00b7 Pre-amp gain versus bandwidth',
      intro: 'The pre-amp is set to its highest-gain range, and the chopper runs at 2 kHz. The bandwidth of a transimpedance amplifier drops as its gain rises.',
      setup: { gain: 1e10, fmod: 2000, Ipk: 300e-12, sens: 0.2, phase: 0 },
      beam: SRC,
      goals: [
        { text: '\u2265 90 % of the signal passes the pre-amp', test: (c) => c.m.feAtten >= 0.9 },
        { text: 'Front-end phase lag below 15\u00b0', test: (c) => Math.abs(c.m.fePhase) < 15 },
        { text: 'No saturation or overload', test: (c) => !c.m.inputOverload && !c.m.outputOverload && !c.m.preampSat },
        { text: 'Signal uses \u2265 20 % of full scale', test: (c) => c.m.util >= 0.2 },
      ],
      hints: ['Bandwidth here \u2248 10\u00b9\u00b2 / G Hz: 10\u00b9\u2070 V/A \u2192 100 Hz, 10\u2078 V/A \u2192 10 kHz.', 'Rule of thumb: pre-amp bandwidth \u2265 5 \u00d7 f_mod.', 'After lowering the gain, the lock-in input voltage is smaller: pick a more sensitive range.'],
      debrief: 'Too much gain quietly low-pass filters your signal and rotates its phase. Worse, if the bandwidth sits near f_mod, small gain drifts change the measured amplitude and phase. Use the highest gain that keeps the bandwidth well above f_mod.',
    },
    {
      id: 'smear',
      title: '6 \u00b7 Scanning without smearing',
      intro: 'Someone wanted a quiet map and set \u03c4 = 100 ms at 24 dB/oct, but kept a fast 10 ms dwell. Start a scan (speed up the simulation if you like) and watch the line profile: the measured signal lags behind the true one.',
      setup: { tau: 100e-3, slope: 24, dwell: 10e-3, scanN: 64, phase: 142.3, mapQty: 'X' },
      beam: SRC,
      goals: [
        { text: 'Run one scan with the original settings and look at the smear', test: (c) => c.state.smearSeen || (c.lastScan && c.lastScan.m.dwellRatio < 0.5 && (c.state.smearSeen = true)) },
        { text: 'Complete a scan with dwell \u2265 settling time', test: (c) => c.lastScan && c.lastScan.m.dwellRatio >= 1 },
        { text: '\u2026 and SNR \u2265 10', test: (c) => c.lastScan && c.lastScan.m.dwellRatio >= 1 && c.lastScan.m.snr >= 10 },
      ],
      hints: ['Use the speed selector (top bar) or \u201cFinish now\u201d to complete scans quickly.', 'Settling time = 10 \u03c4 at 24 dB/oct. Either shorten \u03c4 or lengthen the dwell.', '\u03c4 = 3 ms at 12 dB/oct settles in 20 ms and still gives SNR \u2248 20 here.'],
      debrief: 'With dwell < settling, every pixel is a weighted average of the previous ones: features are smeared and shifted in the fast-scan direction, and forward/backward scans would disagree. Dwell \u2265 5\u201310 \u03c4 (depending on slope) is the rule.',
    },
    {
      id: 'xr',
      title: '7 \u00b7 X, not R',
      intro: 'The map is displayed as R and the phase was never set. The two contacts both look \u201cbright\u201d. In reality their photocurrents have opposite sign \u2014 the band bending at the two contacts points in opposite directions.',
      setup: { phase: 0, mapQty: 'R', Ipk: 60e-12, tau: 3e-3, slope: 12, dwell: 20e-3 },
      beam: SRC,
      goals: [
        { text: 'Scan once displaying R (note the noisy background is not zero)', test: (c) => c.state.rSeen || (c.lastScan && c.lastScan.p.mapQty === 'R' && (c.state.rSeen = true)) },
        { text: 'Phase the signal into +X on the source contact (|\u0394\u03c6| < 5\u00b0)', test: (c) => Math.abs(c.m.dphi) < 5 },
        { text: 'Complete a scan displayed as X with that phase', test: (c) => c.lastScan && c.lastScan.p.mapQty === 'X' && Math.abs(c.lastScan.m.dphi) < 5 },
      ],
      hints: ['Switch the map display to X, auto-phase on the source contact, then scan again.', 'Compare the drain contact in X (negative!) and in R (positive).'],
      debrief: 'R = \u221a(X\u00b2+Y\u00b2) is always positive, so it throws away the sign of the photocurrent; and since noise in X and Y adds in quadrature, R\'s noise floor is biased upward (Rayleigh distribution) and never averages to zero. A properly phased X map keeps the physics: opposite contacts give opposite signs, and the noise averages out.',
    },
    {
      id: 'ovl',
      title: '8 \u00b7 Sensitivity and dynamic reserve',
      intro: 'Bright laser, strong mains pickup, and a lock-in left on its most sensitive range from the previous user. The overload LEDs are on: every number on the display is meaningless.',
      setup: { Ipk: 2e-9, iline: 4e-9, sens: 50e-6, reserve: 'low', tau: 30e-3, slope: 18, phase: 142.3 },
      beam: SRC,
      goals: [
        { text: 'No input overload', test: (c) => !c.m.inputOverload },
        { text: 'No output overload', test: (c) => !c.m.outputOverload },
        { text: 'Signal uses \u2265 20 % of full scale', test: (c) => c.m.util >= 0.2 },
      ],
      hints: ['First pick a full-scale range a bit larger than the signal (see \u201cKey numbers\u201d).', 'If the input still overloads, the mains pickup \u2014 not the signal \u2014 is too large for the input range: raise the dynamic reserve.'],
      debrief: 'Full scale is about the signal you want; dynamic reserve is about everything else that reaches the input. A lock-in can measure a signal 1000\u00d7 smaller than the interference on top of it \u2014 but only if its input stages are not driven into clipping.',
    },
    {
      id: 'slow',
      title: '9 \u00b7 A slow photoresponse',
      intro: 'This device responds photothermally: its photocurrent follows the light with \u03c4_det = 1 ms. At 2 kHz the signal is small and mostly in Y. Find a modulation frequency that captures the full response without running into mains or 1/f noise.',
      setup: { tauDet: 1e-3, fmod: 2000, phase: 0, fc: 100 },
      beam: SRC,
      goals: [
        { text: '\u2265 70 % of the photoresponse captured', test: (c) => c.m.feAtten >= 0.7 },
        { text: 'Mains residual below half the noise', test: (c) => c.m.lineOutPk < 0.5 * c.m.outNoise && c.m.dNear > 0.01 },
        { text: '1/f factor below 2', test: (c) => c.m.noise.oneOverF < 2 },
        { text: 'Signal phased into X (|\u0394\u03c6| < 5\u00b0)', test: (c) => Math.abs(c.m.dphi) < 5 },
      ],
      hints: ['The response corner is 1/(2\u03c0\u00b71 ms) \u2248 160 Hz. You need f_mod \u2272 160 Hz.', 'Between mains harmonics: e.g. 77 Hz or 133 Hz. At low f_mod the mains harmonics are only ~25 Hz away, so you also need a longer \u03c4 (\u2248 100 ms) to reject them.', 'The phase depends on f_mod \u2014 re-phase at the end.'],
      debrief: 'Amplitude and phase versus f_mod are a fingerprint of the photocurrent mechanism: a single-pole roll-off with a 45\u00b0 lag at f = 1/(2\u03c0\u03c4) reveals \u03c4_det. Fast photovoltaic signals are flat to MHz, photothermoelectric ones roll off at kHz.',
    },
    {
      id: 'harm',
      title: '10 \u00b7 What does the lock-in actually measure?',
      intro: 'The lock-in is set to detect the 2nd harmonic of the chopper frequency. The reading is essentially zero, although the scope clearly shows a big signal.',
      setup: { harmonic: 2, phase: 142.3, waveform: 'square' },
      beam: SRC,
      goals: [
        { text: 'Measure at 3f and note R \u2248 1/3 of the 1f value', test: (c) => c.state.saw3 || (c.p.harmonic === 3 && (c.state.saw3 = true)) },
        { text: 'Switch to sine modulation at 1f and note R drops to 0.354/0.450 = 79 %', test: (c) => c.state.sawSine || (c.p.harmonic === 1 && c.p.waveform === 'sine' && (c.state.sawSine = true)) },
        { text: 'Return to the chopper at 1f', test: (c) => c.p.harmonic === 1 && c.p.waveform === 'square' && c.state.saw3 && c.state.sawSine },
      ],
      hints: ['A 50 % square wave = DC + (2/\u03c0)(sin \u03c9t + \u2153 sin 3\u03c9t + \u2155 sin 5\u03c9t + \u2026). No even terms.', 'The spectrum panel shows the harmonic lines.'],
      debrief: 'The lock-in reports the RMS amplitude of one Fourier component, not the peak-to-peak of the waveform: for chopped light that is \u221a2/\u03c0 \u2248 0.45 \u00d7 I_pk. Remember this factor when converting a lock-in reading to an absolute photocurrent or responsivity.',
    },
  ];

  LIT.tutor = { INFO, health, explain, valueText, LESSONS, dominant };
})();
