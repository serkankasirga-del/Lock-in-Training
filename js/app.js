/* app.js \u2014 GUI: controls, render loop, plots, maps, tutor panels and lessons. */
(function () {
  'use strict';
  const LIT = globalThis.LIT;
  const P = LIT.physics, T = LIT.tutor, PL = LIT.plot;
  const fmt = PL.fmt;
  const $ = (id) => document.getElementById(id);
  const DEG = P.DEG;

  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem('lit.' + k);
        return v === null ? d : JSON.parse(v);
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem('lit.' + k, JSON.stringify(v));
      } catch (e) {
        /* storage unavailable \u2014 fine */
      }
    },
  };

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */
  let p = { ...P.DEFAULTS };
  let sample = P.buildSample(p.spot);
  const engine = new LIT.Engine();
  let m = null;
  let parkBeam = { x: -3.6, y: 0.5 };
  engine.beam = { ...parkBeam };
  let paused = false;
  let lesson = null; // {def, state, done, hint}
  let lastScan = null;
  let spectrumDirty = true;
  let sampleImg = null;
  let mapHover = null;
  const history = [];
  const dragStart = {};
  const completed = new Set(store.get('completed', []));

  /* ------------------------------------------------------------------ */
  /* Control schema                                                      */
  /* ------------------------------------------------------------------ */
  const SECTIONS = [
    {
      title: 'Sample & photocurrent', id: 'sec-sample', items: [
        { key: 'Ipk', type: 'log', min: 1e-12, max: 1e-6, unit: 'A' },
        { key: 'Rs', type: 'log', min: 10, max: 1e10, unit: '\u03a9' },
        { key: 'Cin', type: 'log', min: 1e-12, max: 1e-8, unit: 'F' },
        { key: 'tauDet', type: 'log', min: 1e-9, max: 0.1, unit: 's' },
      ],
    },
    {
      title: 'Modulation & environment', id: 'sec-mod', items: [
        { key: 'fmod', type: 'log', min: 1, max: 2e5, unit: 'Hz' },
        { key: 'waveform', type: 'select', options: [['square', 'Optical chopper (square)'], ['sine', 'Sine (laser diode / AOM)']] },
        { key: 'fline', type: 'select', num: true, options: [[50, '50 Hz (Europe, Asia\u2026)'], [60, '60 Hz (Americas\u2026)']] },
        { key: 'iline', type: 'log', min: 1e-14, max: 1e-8, unit: 'A' },
        { key: 'fc', type: 'log', min: 1, max: 1e5, unit: 'Hz' },
        { key: 'rin', type: 'log', min: 1e-7, max: 1e-2, unit: '', exp: true },
      ],
    },
    {
      title: 'Front end', id: 'sec-fe', items: [
        { key: 'mode', type: 'select', options: [['current', 'Current pre-amp (transimpedance)'], ['voltage', 'Lock-in voltage input (10 M\u03a9)']] },
        { key: 'gain', type: 'select', num: true, options: P.GAIN_LIST.map((g) => [g, fmt(g, 'V/A')]) },
      ],
    },
    {
      title: 'Lock-in amplifier', id: 'sec-lia', items: [
        { key: 'sens', type: 'select', num: true, options: P.SENS_LIST.map((v) => [v, fmt(v, 'V') + ' rms']) },
        { key: 'tau', type: 'select', num: true, options: P.TAU_LIST.map((v) => [v, fmt(v, 's')]) },
        { key: 'slope', type: 'select', num: true, options: [6, 12, 18, 24].map((v) => [v, v + ' dB/oct']) },
        { key: 'reserve', type: 'select', options: Object.entries(P.RESERVE).map(([k, v]) => [k, v.label]) },
        { key: 'phase', type: 'lin', min: -180, max: 180, step: 0.1, unit: '\u00b0' },
        { key: 'harmonic', type: 'select', num: true, options: [1, 2, 3].map((v) => [v, v + 'f' + (v === 1 ? ' (fundamental)' : '')]) },
      ],
    },
    {
      title: 'Scan', id: 'sec-scan', items: [
        { key: 'scanN', type: 'select', num: true, options: [16, 32, 64, 128].map((v) => [v, `${v} \u00d7 ${v} pixels`]) },
        { key: 'dwell', type: 'select', num: true, options: P.DWELL_LIST.map((v) => [v, fmt(v, 's')]) },
        { key: 'spot', type: 'log', min: 0.3, max: 5, unit: '\u00b5m', plain: true },
      ],
    },
  ];
  const ctlEls = {};

  function textOf(item, v) {
    if (item.exp) return v.toExponential(1);
    if (item.plain) return v.toFixed(2);
    if (item.type === 'lin') return v.toFixed(1);
    return fmt(v, item.unit);
  }
  function posOf(item, v) {
    return (1000 * Math.log(v / item.min)) / Math.log(item.max / item.min);
  }
  function valOf(item, pos) {
    const v = item.min * Math.pow(item.max / item.min, pos / 1000);
    return +v.toPrecision(3);
  }

  function buildControls() {
    const root = $('controls');
    root.innerHTML = '';
    for (const sec of SECTIONS) {
      const d = document.createElement('details');
      d.className = 'ctl-section';
      d.id = sec.id;
      d.open = !window.matchMedia('(max-width: 820px)').matches || sec.id === 'sec-lia';
      const s = document.createElement('summary');
      s.textContent = sec.title;
      d.appendChild(s);
      for (const item of sec.items) d.appendChild(buildControl(item));
      root.appendChild(d);
    }
  }

  function buildControl(item) {
    const key = item.key;
    const info = T.INFO[key];
    const wrap = document.createElement('div');
    wrap.className = 'ctl';
    wrap.dataset.key = key;
    const top = document.createElement('div');
    top.className = 'ctl-top';
    const lab = document.createElement('label');
    lab.textContent = info.label;
    lab.htmlFor = 'ctl-' + key;
    const ib = document.createElement('button');
    ib.type = 'button';
    ib.className = 'info';
    ib.textContent = '\u24d8';
    ib.title = 'What is this?';
    ib.setAttribute('aria-label', 'Explain ' + info.label);
    ib.addEventListener('click', () => showInfo(key));
    top.append(lab, ib);
    wrap.appendChild(top);
    const row = document.createElement('div');
    row.className = 'ctl-row';
    const el = { item, wrap };
    if (item.type === 'select') {
      const sel = document.createElement('select');
      sel.id = 'ctl-' + key;
      for (const [v, t] of item.options) {
        const o = document.createElement('option');
        o.value = String(v);
        o.textContent = t;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => setParam(key, item.num ? +sel.value : sel.value));
      row.appendChild(sel);
      el.sel = sel;
    } else {
      const r = document.createElement('input');
      r.type = 'range';
      r.id = 'ctl-' + key;
      if (item.type === 'log') {
        r.min = 0;
        r.max = 1000;
        r.step = 1;
      } else {
        r.min = item.min;
        r.max = item.max;
        r.step = item.step;
      }
      const tx = document.createElement('input');
      tx.type = 'text';
      tx.setAttribute('aria-label', info.label + ' value');
      r.addEventListener('input', () => {
        const v = item.type === 'log' ? valOf(item, +r.value) : +r.value;
        if (!dragStart[key]) dragStart[key] = { old: p[key], pOld: { ...p }, mOld: m };
        p[key] = v;
        tx.value = textOf(item, v);
        apply(key === 'spot');
      });
      r.addEventListener('change', () => finishDrag(key));
      tx.addEventListener('change', () => {
        let v = item.type === 'log' && !item.plain && !item.exp ? PL.parseSI(tx.value) : parseFloat(tx.value.replace('\u2212', '-'));
        if (!Number.isFinite(v)) {
          tx.value = textOf(item, p[key]);
          return;
        }
        v = Math.min(item.max, Math.max(item.min, v));
        setParam(key, v);
      });
      row.append(r, tx);
      el.range = r;
      el.text = tx;
    }
    wrap.appendChild(row);
    const hint = document.createElement('div');
    hint.className = 'hint';
    wrap.appendChild(hint);
    el.hint = hint;
    ctlEls[key] = el;
    return wrap;
  }

  function finishDrag(key) {
    const d = dragStart[key];
    if (!d) return;
    delete dragStart[key];
    if (d.old !== p[key]) narrate(key, d.old, p[key], d.pOld, d.mOld);
  }

  function syncControls() {
    for (const key in ctlEls) {
      const el = ctlEls[key];
      const v = p[key];
      if (el.sel) el.sel.value = String(v);
      if (el.range) {
        el.range.value = el.item.type === 'log' ? posOf(el.item, v) : v;
        if (document.activeElement !== el.text) el.text.value = textOf(el.item, v);
      }
    }
    if (ctlEls.gain) ctlEls.gain.sel.disabled = p.mode !== 'current';
    $('mapQtySel').value = p.mapQty;
    $('speedSel').value = String(p.speed);
    $('phaseVal').textContent = p.phase.toFixed(1) + '\u00b0';
  }

  /* ------------------------------------------------------------------ */
  /* Parameter changes                                                   */
  /* ------------------------------------------------------------------ */
  function setParam(key, val, opts = {}) {
    const old = p[key];
    if (old === val) return;
    const pOld = { ...p };
    const mOld = m;
    p[key] = val;
    apply(key === 'spot');
    syncControls();
    if (opts.narrate !== false) narrate(key, old, val, pOld, mOld);
  }

  function apply(rebuild) {
    if (rebuild || !sample || sample.spot !== p.spot) {
      sample = P.buildSample(p.spot);
      sampleImg = null;
    }
    engine.configure(p, sample);
    if (engine.scan && !engine.scan.done) engine.scan.changedDuring = true;
    m = P.analyze(p, sample);
    spectrumDirty = true;
    renderTutorPanels();
    renderChain();
    renderHints();
    $('phaseVal').textContent = p.phase.toFixed(1) + '\u00b0';
  }

  function narrate(key, oldV, newV, pOld, mOld) {
    if (!mOld) return;
    const e = T.explain(key, oldV, newV, pOld, p, mOld, m);
    showExplanation(e);
    history.unshift(e);
    if (history.length > 25) history.pop();
    renderHistory();
    highlightControl(key);
    checkLesson();
  }

  function showExplanation(e) {
    const b = $('changeBody');
    b.innerHTML = '';
    const t = document.createElement('div');
    t.className = 'title';
    t.textContent = e.title;
    b.appendChild(t);
    if (e.what) {
      const w = document.createElement('p');
      w.className = 'what';
      w.textContent = e.what;
      b.appendChild(w);
    }
    if (e.effects && e.effects.length) {
      const ul = document.createElement('ul');
      for (const x of e.effects) {
        const li = document.createElement('li');
        li.innerHTML = x; // generated by tutor.js from numbers, no user text
        ul.appendChild(li);
      }
      b.appendChild(ul);
    }
    if (e.rule) {
      const r = document.createElement('div');
      r.className = 'rule';
      r.innerHTML = '<b>Rule of thumb.</b> ';
      r.appendChild(document.createTextNode(e.rule));
      b.appendChild(r);
    }
  }
  function renderHistory() {
    const ol = $('history');
    ol.innerHTML = '';
    history.slice(1).forEach((e) => {
      const li = document.createElement('li');
      li.textContent = e.title;
      li.addEventListener('click', () => showExplanation(e));
      ol.appendChild(li);
    });
    $('historyBox').hidden = history.length < 2;
  }
  function showInfo(key) {
    const info = T.INFO[key];
    showExplanation({ title: info.label, what: info.what, effects: [], rule: info.rule });
    highlightControl(key);
    if (window.matchMedia('(max-width: 1380px)').matches) $('changeCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function highlightControl(key) {
    document.querySelectorAll('.ctl.focus').forEach((e) => e.classList.remove('focus'));
    const el = ctlEls[key];
    if (el) el.wrap.classList.add('focus');
  }

  /* ------------------------------------------------------------------ */
  /* Tutor panels                                                        */
  /* ------------------------------------------------------------------ */
  function renderTutorPanels() {
    // health
    const ul = $('health');
    ul.innerHTML = '';
    const order = { bad: 0, warn: 1, info: 2, ok: 3 };
    const hs = T.health(p, m).sort((a, b) => order[a.lvl] - order[b.lvl]);
    for (const h of hs) {
      const li = document.createElement('li');
      li.className = h.lvl;
      const b = document.createElement('b');
      b.textContent = h.title;
      const s = document.createElement('span');
      s.textContent = h.text;
      li.append(b, s);
      if (h.lvl === 'ok') {
        li.title = h.text;
        li.addEventListener('click', () => li.classList.toggle('expand'));
        li.style.cursor = 'pointer';
      }
      ul.appendChild(li);
    }
    // numbers
    const rows = [
      ['Signal at lock-in input', fmt(m.sigRms, 'V') + ' rms'],
      ['Signal phase \u03c6', m.sigPhase.toFixed(1) + '\u00b0'],
      ['\u0394\u03c6 = \u03c6 \u2212 \u03b8', m.dphi.toFixed(1) + '\u00b0'],
      ['Share in X (cos \u0394\u03c6)', m.xFraction.toFixed(3)],
      ['Noise density at f_ref', fmt(m.noise.total, 'V/\u221aHz')],
      ['ENBW', fmt(m.B, 'Hz')],
      ['Noise in X (1\u03c3)', fmt(m.outNoise, 'V')],
      ['SNR', m.coeff ? m.snr.toPrecision(3) : '0'],
      ['Settling time (99 %)', fmt(m.settle, 's')],
      ['Front-end transmission', `${(100 * m.feAtten).toFixed(1)} %, ${m.fePhase.toFixed(1)}\u00b0`],
      ['Nearest mains harmonic', `${fmt(m.kNear * p.fline, 'Hz')} (\u0394 ${fmt(m.dNear, 'Hz')})`],
      ['Mains residual in X/Y', fmt(m.lineOutPk, 'V')],
      ['Input peak / range', `${fmt(m.inputPk, 'V')} / ${fmt(m.inputRange, 'V')}`],
      ['Scan time', PL.fmtTime(m.scanTime)],
    ];
    const tb = $('numbers');
    tb.innerHTML = '';
    for (const [k, v] of rows) {
      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.textContent = k;
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(th, td);
      tb.appendChild(tr);
    }
    // noise budget
    const bd = $('budget');
    bd.innerHTML = '';
    const tot2 = m.noise.total ** 2;
    for (const it of [...m.noise.items].sort((a, b) => b.v - a.v)) {
      const row = document.createElement('div');
      row.className = 'budget-row';
      const l = document.createElement('span');
      l.textContent = it.label;
      const v = document.createElement('span');
      v.className = 'v';
      const share = (it.v * it.v) / tot2;
      v.textContent = (100 * share).toFixed(share < 0.01 ? 2 : 0) + ' %';
      v.title = fmt(it.v, 'V/\u221aHz');
      const bar = document.createElement('div');
      bar.className = 'bar';
      const i = document.createElement('i');
      i.style.width = Math.max(0.5, 100 * share) + '%';
      bar.appendChild(i);
      row.append(l, v, bar);
      bd.appendChild(row);
    }
    const tot = document.createElement('p');
    tot.className = 'sub';
    tot.textContent = `Total ${fmt(m.noise.total, 'V/\u221aHz')} at the lock-in input; \u00d7 \u221aENBW = ${fmt(m.outNoise, 'V')} in X.`;
    bd.appendChild(tot);
    // health \u2192 chain colours computed in renderChain
  }

  function renderHints() {
    const fe = m.fe;
    const H = {
      Ipk: `signal at lock-in ${fmt(m.sigRms, 'V')} rms (\u00d7${m.coeff.toFixed(3)} Fourier factor)`,
      Rs: fe.mode === 'current' ? `Johnson noise ${fmt(Math.sqrt(P.FOURKT / p.Rs), 'A/\u221aHz')}` : `RC corner ${fmt(fe.frc, 'Hz')}`,
      Cin: fe.mode === 'current' ? `input pole ${fmt(fe.fdiv, 'Hz')}` : `RC corner ${fmt(fe.frc, 'Hz')}`,
      tauDet: `response corner ${fmt(fe.fdet, 'Hz')}`,
      fmod: `f_ref ${fmt(m.F, 'Hz')} \u00b7 nearest mains ${fmt(m.kNear * p.fline, 'Hz')} (\u0394 ${fmt(m.dNear, 'Hz')})`,
      waveform: `fundamental = ${m.coeff.toFixed(3)} \u00d7 I_pk (rms)`,
      fline: '',
      iline: `${fmt(m.lineInPk, 'V')} peak at the lock-in input`,
      fc: `noise \u00d7 ${m.noise.oneOverF.toFixed(2)} at f_ref`,
      rin: `${(100 * (m.noise.items.find((i) => i.key === 'laser').v ** 2) / m.noise.total ** 2).toFixed(1)} % of noise power`,
      mode: fe.mode === 'current' ? `inverting: adds 180\u00b0 to \u03c6` : `|Z| = ${fmt(fe.Rp, '\u03a9')} \u2225 ${fmt(fe.Ct, 'F')}`,
      gain: fe.mode === 'current' ? `BW ${fmt(fe.fbw, 'Hz')} \u00b7 R_in ${fmt(fe.Rin, '\u03a9')} \u00b7 peak out ${fmt(m.preampV, 'V')}` : 'not used in voltage mode',
      sens: `signal = ${(100 * m.util).toFixed(m.util < 0.1 ? 1 : 0)} % of FS \u00b7 input range ${fmt(m.inputRange, 'V')}`,
      tau: `ENBW ${fmt(m.B, 'Hz')} \u00b7 settles (99 %) in ${fmt(m.settle, 's')}`,
      slope: `settling = ${P.SLOPES[p.slope].settle} \u03c4`,
      reserve: `input range ${fmt(m.inputRange, 'V')}, input peaks ${fmt(m.inputPk, 'V')}`,
      phase: `signal phase \u03c6 = ${m.sigPhase.toFixed(1)}\u00b0`,
      harmonic: `f_ref = ${fmt(m.F, 'Hz')}`,
      scanN: `pixel ${(20 / p.scanN).toFixed(2)} \u00b5m`,
      dwell: `settling ${fmt(m.settle, 's')} \u00b7 scan ${PL.fmtTime(m.scanTime)}`,
      spot: `peak photocurrent ${fmt(m.Ib, 'A')}`,
    };
    for (const k in ctlEls) ctlEls[k].hint.textContent = H[k] || '';
  }

  function renderChain() {
    const fe = m.fe;
    const hs = T.health(p, m);
    const lvl = (ids) => {
      let r = 'ok';
      for (const h of hs) if (ids.includes(h.id)) {
        if (h.lvl === 'bad') r = 'bad';
        else if (h.lvl === 'warn' && r !== 'bad') r = 'warn';
      }
      return r;
    };
    const blocks = [
      { t: 'Laser + chopper', sec: 'sec-mod', ids: ['mains', '1f', 'chop'], l: [`f_mod ${fmt(p.fmod, 'Hz')}`, p.waveform === 'square' ? 'square, 50 % duty' : 'sine'] },
      { t: 'Sample', sec: 'sec-sample', ids: ['div'], l: [`I_pk ${fmt(p.Ipk, 'A')}`, `R_s ${fmt(p.Rs, '\u03a9')}`] },
      fe.mode === 'current'
        ? { t: 'Pre-amp', sec: 'sec-fe', ids: ['presat', 'fe'], l: [`G ${fmt(fe.G, 'V/A')}`, `BW ${fmt(fe.fbw, 'Hz')}`] }
        : { t: 'Direct input', sec: 'sec-fe', ids: ['fe', 'vmode'], l: [`|Z| ${fmt(fe.Rp, '\u03a9')}`, `RC ${fmt(fe.frc, 'Hz')}`] },
      { t: 'Mixer \u00d7 reference', sec: 'sec-lia', ids: ['inovl', 'phase', 'noharm'], l: [`f_ref ${fmt(m.F, 'Hz')}`, `\u03b8 ${p.phase.toFixed(1)}\u00b0`] },
      { t: 'Low-pass filter', sec: 'sec-lia', ids: ['ripple', 'snr', 'fewper'], l: [`\u03c4 ${fmt(p.tau, 's')}, ${p.slope} dB/oct`, `ENBW ${fmt(m.B, 'Hz')}`] },
      { t: 'X, Y \u2192 DAQ', sec: 'sec-lia', ids: ['outovl', 'underuse'], l: [`FS ${fmt(p.sens, 'V')}`, `SNR ${m.coeff ? m.snr.toPrecision(3) : '0'}`] },
      { t: 'Scan', sec: 'sec-scan', ids: ['dwell'], l: [`${p.scanN}\u00b2 \u00d7 ${fmt(p.dwell, 's')}`, PL.fmtTime(m.scanTime)] },
    ];
    const c = $('chain');
    c.innerHTML = '';
    blocks.forEach((b, i) => {
      if (i) {
        const a = document.createElement('div');
        a.className = 'arrow';
        a.textContent = '\u2192';
        c.appendChild(a);
      }
      const d = document.createElement('button');
      d.type = 'button';
      d.className = 'blk ' + lvl(b.ids);
      const h = document.createElement('b');
      h.textContent = b.t;
      d.appendChild(h);
      for (const l of b.l) {
        const s = document.createElement('span');
        s.textContent = l;
        d.appendChild(s);
      }
      d.title = 'Go to settings';
      d.addEventListener('click', () => {
        const sec = $(b.sec);
        sec.open = true;
        sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      c.appendChild(d);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Lessons                                                             */
  /* ------------------------------------------------------------------ */
  function buildLessonSelect() {
    const sel = $('lessonSel');
    sel.innerHTML = '';
    const o0 = document.createElement('option');
    o0.value = '';
    o0.textContent = 'Free exploration';
    sel.appendChild(o0);
    T.LESSONS.forEach((L, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = (completed.has(L.id) ? '\u2713 ' : '') + L.title;
      sel.appendChild(o);
    });
    sel.value = lesson ? String(T.LESSONS.indexOf(lesson.def)) : '';
  }

  function startLesson(idx) {
    if (idx === null || idx === '' || idx === undefined) {
      lesson = null;
      renderLesson();
      buildLessonSelect();
      return;
    }
    const def = T.LESSONS[+idx];
    lesson = { def, state: {}, done: false, hint: 0 };
    const speed = p.speed;
    p = { ...P.DEFAULTS, ...def.setup, speed };
    parkBeam = { ...(def.beam || { x: -3.6, y: 0.5 }) };
    engine.scan = null;
    engine.beam = { ...parkBeam };
    engine.resetChart();
    lastScan = null;
    apply(true);
    syncControls();
    buildLessonSelect();
    renderLesson();
    showExplanation({ title: 'Lesson started: ' + def.title, what: 'Settings were reset for this lesson. Read the task in the lesson card, then experiment \u2014 every change is explained here.', effects: [], rule: '' });
    checkLesson();
    if (window.matchMedia('(max-width: 1380px)').matches) $('lessonCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderLesson() {
    const card = $('lessonCard');
    card.innerHTML = '';
    card.classList.add('lesson');
    if (!lesson) {
      card.innerHTML = `<h3>Free exploration</h3>
        <p class="intro">Everything is live: change a setting and the tutor below explains what it means and what it did. Pick a guided lesson from the top bar when you want a goal.</p>
        <ul>
          <li>Click on the <b>right (drain) contact</b> in the sample view and watch X change sign.</li>
          <li>Set f<sub>mod</sub> to exactly 150 Hz and look at the zoomed spectrum.</li>
          <li>Start a scan, then raise \u03c4 to 100 ms while it runs.</li>
        </ul>
        <p class="sub">Lessons completed: ${completed.size} / ${T.LESSONS.length}</p>`;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'primary';
      b.textContent = 'Start lesson 1';
      b.addEventListener('click', () => startLesson(0));
      card.appendChild(b);
      return;
    }
    const L = lesson.def;
    const h = document.createElement('h3');
    h.textContent = L.title;
    if (completed.has(L.id)) {
      const bd = document.createElement('span');
      bd.className = 'badge';
      bd.textContent = 'done';
      h.appendChild(bd);
    }
    card.appendChild(h);
    const intro = document.createElement('p');
    intro.className = 'intro';
    intro.innerHTML = L.intro;
    card.appendChild(intro);
    const ul = document.createElement('ul');
    ul.className = 'goals';
    L.goals.forEach((g, i) => {
      const li = document.createElement('li');
      li.className = 'goal';
      li.id = 'goal-' + i;
      li.textContent = g.text;
      ul.appendChild(li);
    });
    card.appendChild(ul);
    const hb = document.createElement('div');
    hb.id = 'hintBox';
    card.appendChild(hb);
    renderHintsBox();
    const deb = document.createElement('div');
    deb.className = 'debrief';
    deb.id = 'debrief';
    deb.hidden = !lesson.done;
    deb.innerHTML = '<b>Well done.</b> ' + L.debrief;
    card.appendChild(deb);
    const btns = document.createElement('div');
    btns.className = 'btns';
    const hint = document.createElement('button');
    hint.type = 'button';
    hint.textContent = 'Hint';
    hint.addEventListener('click', () => {
      lesson.hint = Math.min(L.hints.length, lesson.hint + 1);
      renderHintsBox();
    });
    const rs = document.createElement('button');
    rs.type = 'button';
    rs.textContent = 'Restart lesson';
    rs.addEventListener('click', () => startLesson(T.LESSONS.indexOf(L)));
    const nx = document.createElement('button');
    nx.type = 'button';
    nx.className = 'primary';
    nx.id = 'nextLesson';
    const idx = T.LESSONS.indexOf(L);
    nx.textContent = idx < T.LESSONS.length - 1 ? 'Next lesson \u2192' : 'Back to free play';
    nx.hidden = !lesson.done;
    nx.addEventListener('click', () => startLesson(idx < T.LESSONS.length - 1 ? idx + 1 : null));
    btns.append(hint, rs, nx);
    card.appendChild(btns);
  }
  function renderHintsBox() {
    const hb = $('hintBox');
    if (!hb || !lesson) return;
    hb.innerHTML = '';
    for (let i = 0; i < lesson.hint; i++) {
      const d = document.createElement('div');
      d.className = 'hintbox';
      d.textContent = '\ud83d\udca1 ' + lesson.def.hints[i];
      hb.appendChild(d);
    }
  }
  function checkLesson() {
    if (!lesson || !m) return;
    const ctx = { p, m, state: lesson.state, lastScan, engine };
    let all = true;
    lesson.def.goals.forEach((g, i) => {
      let ok = false;
      try {
        ok = !!g.test(ctx);
      } catch (e) {
        ok = false;
      }
      const li = $('goal-' + i);
      if (li) li.classList.toggle('done', ok);
      all = all && ok;
    });
    if (all && !lesson.done) {
      lesson.done = true;
      completed.add(lesson.def.id);
      store.set('completed', [...completed]);
      $('debrief').hidden = false;
      $('nextLesson').hidden = false;
      buildLessonSelect();
      toast('Lesson complete!');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Scanning                                                            */
  /* ------------------------------------------------------------------ */
  engine.onScanDone = (sc) => {
    lastScan = { p: { ...p }, m: P.analyze(p, sample), changedDuring: sc.changedDuring };
    engine.beam = { ...parkBeam };
    updateScanButtons();
    toast('Scan complete');
    checkLesson();
  };
  function scanning() {
    return engine.scan && !engine.scan.done;
  }
  function updateScanButtons() {
    $('scanBtn').textContent = scanning() ? 'Stop scan' : 'Start scan';
  }

  /* ------------------------------------------------------------------ */
  /* Drawing                                                             */
  /* ------------------------------------------------------------------ */
  function chartSpan() {
    const v = $('spanSel').value;
    if (v !== 'auto') return +v;
    return Math.min(60, Math.max(0.02, 25 * m.settle));
  }
  const fmtSigned = (v, u) => (v >= 0 ? '+' : '') + fmt(v, u, 4);

  function beamI() {
    return engine.pcAt(engine.beam.x, engine.beam.y);
  }

  function drawChart() {
    const cv = $('chart');
    if (!cv.clientWidth) return;
    const { ctx, w, h } = PL.setup(cv);
    const T_ = PL.theme();
    const box = { x: 62, y: 6, w: w - 70, h: h - 24 };
    const span = engine.chartSpan;
    const t1 = engine.t;
    let yr = p.sens;
    const pts = engine.chart;
    if ($('scaleSel').value === 'auto') {
      let mx = 0;
      for (const q of pts) mx = Math.max(mx, Math.abs(q.x), Math.abs(q.y));
      const id = P.idealZ(p, engine.fe, beamI());
      mx = Math.max(mx, Math.abs(id[0]), Math.abs(id[1]));
      yr = mx > 0 ? mx * 1.15 : p.sens;
    }
    const ax = PL.axes(ctx, box, { x: [-span, 0], y: [-yr, yr], xfmt: (v) => (v === 0 ? 'now' : fmt(v, 's', 2)), yfmt: (v) => fmt(v, 'V', 2) });
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    if (!scanning()) {
      const id = P.idealZ(p, engine.fe, beamI());
      PL.polyline(ctx, [box.x, box.x + box.w], [ax.Y(id[0]), ax.Y(id[0])], T_.x, 1, [5, 4]);
      PL.polyline(ctx, [box.x, box.x + box.w], [ax.Y(id[1]), ax.Y(id[1])], T_.y, 1, [5, 4]);
    }
    const xs = pts.map((q) => ax.X(Math.max(-span, q.t - t1)));
    PL.polyline(ctx, xs, pts.map((q) => ax.Y(q.y)), T_.y, 1.3);
    PL.polyline(ctx, xs, pts.map((q) => ax.Y(q.x)), T_.x, 1.5);
    ctx.restore();
  }

  let lastReadout = 0;
  const ledUntil = { input: 0, output: 0, preamp: 0 };
  const ledSeen = { input: -1e99, output: -1e99, preamp: -1e99 };
  function updateReadout(now) {
    for (const k of ['input', 'output', 'preamp']) {
      if (engine.flags[k] !== ledSeen[k]) {
        ledSeen[k] = engine.flags[k];
        ledUntil[k] = now + 500;
      }
    }
    $('ledIn').classList.toggle('on', now < ledUntil.input);
    $('ledOut').classList.toggle('on', now < ledUntil.output);
    $('ledPre').classList.toggle('on', now < ledUntil.preamp);
    if (now - lastReadout < 120) return;
    lastReadout = now;
    const pts = engine.chart;
    const z = pts.length ? [pts[pts.length - 1].x, pts[pts.length - 1].y] : engine.output(beamI());
    const R = Math.hypot(z[0], z[1]);
    const th = Math.atan2(z[1], z[0]) / DEG;
    const fs = p.sens;
    const ovl = (v) => (Math.abs(v) > fs ? ' \u26a0' : '');
    if (!Number.isFinite(z[0]) || !Number.isFinite(z[1])) {
      for (const id of ['vX', 'vY', 'vR', 'vT']) $(id).textContent = 'no reading';
      return;
    }
    $('vX').textContent = fmtSigned(z[0], 'V') + ovl(z[0]);
    $('vY').textContent = fmtSigned(z[1], 'V') + ovl(z[1]);
    $('vR').textContent = fmt(R, 'V', 4) + ovl(R);
    $('vT').textContent = (th >= 0 ? '+' : '') + th.toFixed(1) + '\u00b0';
    const bar = (el, v) => {
      const f = Math.max(-1, Math.min(1, v / fs));
      el.style.left = f >= 0 ? '50%' : 50 + 50 * f + '%';
      el.style.width = Math.abs(50 * f) + '%';
    };
    bar($('barX'), z[0]);
    bar($('barY'), z[1]);
    $('barR').style.left = '0';
    $('barR').style.width = Math.min(100, (100 * R) / fs) + '%';
    $('barT').style.left = ((th + 180) / 360) * 100 - 1 + '%';
    $('barT').style.width = '2%';
    // statistics over the chart window
    if (!scanning() && pts.length > 20) {
      let sx = 0, sy = 0;
      for (const q of pts) {
        sx += q.x;
        sy += q.y;
      }
      const mx = sx / pts.length, my = sy / pts.length;
      let vx = 0;
      for (const q of pts) vx += (q.x - mx) ** 2;
      const sd = Math.sqrt(vx / (pts.length - 1));
      const neff = engine.chartSpan / (2 * P.SLOPES[p.slope].settle * p.tau / 4.6);
      $('stats').textContent = `window: \u27e8X\u27e9 = ${fmt(mx, 'V', 3)}, \u03c3_X = ${fmt(sd, 'V', 2)}` + (neff > 10 ? `, \u27e8X\u27e9/\u03c3 = ${(mx / sd).toFixed(1)}` : '');
    } else if (scanning()) {
      $('stats').textContent = 'scanning\u2026';
    }
  }

  let scopeScale = 0;
  function drawScope() {
    const cv = $('scope');
    if (!cv.clientWidth) return;
    const { ctx, w, h } = PL.setup(cv);
    const T_ = PL.theme();
    const s = engine.scope(beamI(), 500);
    let mx = 0;
    for (const v of s.v) mx = Math.max(mx, Math.abs(v));
    mx = mx || 1e-9;
    if (mx * 1.15 > scopeScale || mx * 1.15 < scopeScale * 0.4) scopeScale = mx * 1.15;
    else scopeScale = scopeScale * 0.98 + mx * 1.15 * 0.02;
    const box = { x: 62, y: 6, w: w - 70, h: h - 24 };
    const ax = PL.axes(ctx, box, { x: [0, s.T], y: [-scopeScale, scopeScale], xfmt: (v) => fmt(v, 's', 2), yfmt: (v) => fmt(v, 'V', 2) });
    const n = s.v.length;
    const xs = Array.from({ length: n }, (_, i) => ax.X(i * s.dt));
    PL.polyline(ctx, xs, Array.from(s.ref, (r) => ax.Y(r * 0.8 * scopeScale)), T_.ref, 1, [4, 4]);
    PL.polyline(ctx, xs, Array.from(s.v, (v) => ax.Y(v)), T_.sig, 1.3);
    if (s.clipped) {
      ctx.fillStyle = T_.bad;
      ctx.font = 'bold 12px system-ui';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText('CLIPPED (pre-amp saturated)', box.x + box.w - 6, box.y + 4);
    }
    const sigPk = 0.5 * Math.abs(engine.fe.dc * beamI());
    const nrms = engine.noiseDensity(beamI()) * Math.sqrt(P.inputBandwidth(engine.fe));
    $('scopeInfo').textContent = `I = ${fmt(beamI(), 'A')} \u00b7 signal \u00b1${fmt(sigPk, 'V', 2)} vs broadband noise ${fmt(nrms, 'V', 2)} rms`;
  }

  function drawSpectrum() {
    const cv = $('spectrum');
    if (!cv.clientWidth) return;
    const { ctx, w, h } = PL.setup(cv);
    const T_ = PL.theme();
    const fe = engine.fe;
    const I = beamI();
    const B = m.B;
    const F = m.F;
    const fmax = Math.min(1e6, Math.max(1e3, Math.pow(10, Math.ceil(Math.log10(20 * F)))));
    const fmin = 1;
    const fs = [], ns = [];
    for (let i = 0; i <= 240; i++) {
      const f = fmin * Math.pow(fmax / fmin, i / 240);
      fs.push(f);
      ns.push(P.noiseBudget(p, fe, f, 0.5 * Math.abs(I)).total * Math.sqrt(B));
    }
    const sig = P.signalTones(p, fe, 41).map((t) => ({ f: t.f, a: P.cx.abs(t.a) * Math.abs(I) * P.satScale(p, fe, I), m: t.m })).filter((t) => t.f <= fmax);
    const line = P.lineTones(p, fe).map((t) => ({ f: t.f, a: P.cx.abs(t.a) })).filter((t) => t.f <= fmax);
    let lo = Math.min(...ns), hi = Math.max(...ns);
    for (const t of [...sig, ...line]) if (t.a > 0) hi = Math.max(hi, t.a);
    lo = Math.pow(10, Math.floor(Math.log10(lo / 3)));
    hi = Math.pow(10, Math.ceil(Math.log10(hi * 2)));
    const box = { x: 62, y: 6, w: w - 70, h: h - 24 };
    const ax = PL.axes(ctx, box, { x: [fmin, fmax], y: [lo, hi], xlog: true, ylog: true, xfmt: (v) => fmt(v, 'Hz', 1), yfmt: (v) => fmt(v, 'V', 1) });
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    // f_ref marker and passband
    ctx.fillStyle = T_.ref;
    ctx.globalAlpha = 0.18;
    const x0 = ax.X(Math.max(fmin, F - 3 * B)), x1 = ax.X(F + 3 * B);
    ctx.fillRect(x0, box.y, Math.max(2, x1 - x0), box.h);
    ctx.globalAlpha = 1;
    PL.polyline(ctx, [ax.X(F), ax.X(F)], [box.y, box.y + box.h], T_.ref, 1, [3, 3]);
    // noise
    ctx.fillStyle = T_.noise;
    ctx.globalAlpha = 0.15;
    ctx.beginPath();
    ctx.moveTo(ax.X(fs[0]), box.y + box.h);
    fs.forEach((f, i) => ctx.lineTo(ax.X(f), ax.Y(ns[i])));
    ctx.lineTo(ax.X(fs[fs.length - 1]), box.y + box.h);
    ctx.fill();
    ctx.globalAlpha = 1;
    PL.polyline(ctx, fs.map(ax.X), ns.map(ax.Y), T_.noise, 1.3);
    // tones
    const stick = (t, col, wdt) => {
      if (!(t.a > lo)) return;
      PL.polyline(ctx, [ax.X(t.f), ax.X(t.f)], [box.y + box.h, ax.Y(t.a)], col, wdt);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(ax.X(t.f), ax.Y(t.a), 2.2, 0, 2 * Math.PI);
      ctx.fill();
    };
    for (const t of line) stick(t, T_.line, 1.2);
    for (const t of sig) stick(t, T_.sig, 1.8);
    // poles
    ctx.font = '10px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const poles = fe.mode === 'current'
      ? [[fe.fbw, 'pre-amp BW'], [fe.fdiv, 'R_in\u00b7C'], [fe.fdet, '\u03c4_det']]
      : [[fe.frc, 'RC'], [fe.fdet, '\u03c4_det']];
    for (const [f, lab] of poles) {
      if (f < fmin || f > fmax) continue;
      const px = ax.X(f);
      ctx.fillStyle = T_.warn;
      ctx.beginPath();
      ctx.moveTo(px - 5, box.y);
      ctx.lineTo(px + 5, box.y);
      ctx.lineTo(px, box.y + 7);
      ctx.fill();
      ctx.textAlign = px > box.x + box.w - 40 ? 'right' : px < box.x + 40 ? 'left' : 'center';
      ctx.fillText(lab, px, box.y + 8);
    }
    ctx.restore();
    // legend
    ctx.font = '10px system-ui';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    let ly = box.y + 34;
    for (const [c, t] of [[T_.sig, 'signal harmonics'], [T_.line, 'mains pickup'], [T_.noise, 'noise in ENBW'], [T_.ref, 'f_ref']]) {
      ctx.fillStyle = c;
      ctx.fillText(t, box.x + box.w - 6, ly);
      ly += 12;
    }
    drawZoom();
  }

  function drawZoom() {
    const cv = $('zoom');
    if (!cv.clientWidth) return;
    const { ctx, w, h } = PL.setup(cv);
    const T_ = PL.theme();
    const fe = engine.fe;
    const I = beamI();
    const F = m.F, B = m.B;
    const n = P.SLOPES[p.slope].n;
    const W = Math.min(0.95 * F, Math.max(10 * B, 1.6 * p.fline));
    const fa = F - W, fb = F + W;
    const dB = (v) => 20 * Math.log10(Math.max(v, 1e-30));
    const noiseOut = P.noiseBudget(p, fe, F, 0.5 * Math.abs(I)).total * Math.sqrt(B);
    const sigTone = P.signalTones(p, fe, 41).find((t) => Math.abs(t.f - F) < 1e-9 * F);
    const sigA = sigTone ? P.cx.abs(sigTone.a) * Math.abs(I) * P.satScale(p, fe, I) : 0;
    const tones = [];
    for (const t of P.lineTones(p, fe)) if (t.f >= fa && t.f <= fb) tones.push({ f: t.f, a: P.cx.abs(t.a), c: T_.line });
    for (const t of P.signalTones(p, fe, 41)) if (t.f >= fa && t.f <= fb && Math.abs(t.f - F) > 1e-9 * F) tones.push({ f: t.f, a: P.cx.abs(t.a) * Math.abs(I), c: T_.sig });
    let top = Math.max(dB(noiseOut), sigA > 0 ? dB(sigA) : -400, ...tones.map((t) => dB(t.a)));
    top = Math.ceil((top + 10) / 20) * 20;
    const bot = Math.min(top - 100, Math.floor((dB(noiseOut) - 30) / 20) * 20);
    const box = { x: 62, y: 6, w: w - 70, h: h - 24 };
    const ax = PL.axes(ctx, box, { x: [fa, fb], y: [bot, top], xfmt: (v) => fmt(v, 'Hz', 4), yfmt: (v) => v + ' dBV' });
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    const anchor = sigA > 0 ? dB(sigA) : top - 10;
    const xs = [], ys = [];
    for (let i = 0; i <= 300; i++) {
      const f = fa + ((fb - fa) * i) / 300;
      xs.push(ax.X(f));
      ys.push(ax.Y(anchor + dB(P.lpMag(f - F, p.tau, n))));
    }
    ctx.fillStyle = T_.ref;
    ctx.globalAlpha = 0.14;
    ctx.beginPath();
    ctx.moveTo(xs[0], box.y + box.h);
    xs.forEach((x, i) => ctx.lineTo(x, ys[i]));
    ctx.lineTo(xs[xs.length - 1], box.y + box.h);
    ctx.fill();
    ctx.globalAlpha = 1;
    PL.polyline(ctx, xs, ys, T_.ref, 1.2);
    PL.polyline(ctx, [box.x, box.x + box.w], [ax.Y(dB(noiseOut)), ax.Y(dB(noiseOut))], T_.noise, 1, [5, 3]);
    for (const t of tones) {
      const x = ax.X(t.f);
      const yin = ax.Y(dB(t.a));
      const yout = ax.Y(dB(t.a) + dB(P.lpMag(t.f - F, p.tau, n)));
      PL.polyline(ctx, [x, x], [yin, yout], t.c, 1, [2, 2]);
      ctx.strokeStyle = t.c;
      ctx.beginPath();
      ctx.arc(x, yin, 3.5, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.fillStyle = t.c;
      ctx.beginPath();
      ctx.arc(x, yout, 3, 0, 2 * Math.PI);
      ctx.fill();
    }
    if (sigA > 0) {
      ctx.fillStyle = T_.sig;
      ctx.beginPath();
      ctx.arc(ax.X(F), ax.Y(dB(sigA)), 4, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = T_.text;
    ctx.font = '10px system-ui';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`zoom: f_ref \u00b1 ${fmt(W, 'Hz', 2)} \u00b7 \u25cb at input, \u25cf after filter \u00b7 dashed: noise in ENBW`, box.x + 4, box.y + 3);
  }

  /* ---------- maps ---------- */
  function buildSampleImage(view) {
    const M = sample.M;
    const off = document.createElement('canvas');
    off.width = M;
    off.height = M;
    const c = off.getContext('2d');
    const img = c.createImageData(M, M);
    const mx = sample.maxAbs || 1;
    for (let j = 0; j < M; j++) {
      for (let i = 0; i < M; i++) {
        const k = j * M + i;
        const kk = (M - 1 - j) * M + i; // y up
        const col = view === 'pc' ? PL.cmap.diverging(sample.pc[k] / mx) : opticalColor(sample.refl[k]);
        img.data[kk * 4] = col[0];
        img.data[kk * 4 + 1] = col[1];
        img.data[kk * 4 + 2] = col[2];
        img.data[kk * 4 + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
    return off;
  }
  function opticalColor(r) {
    // substrate: violet-grey SiO2/Si, flake: darker blue-green, gold electrodes
    const sub = [120, 108, 150], flake = [70, 92, 110], gold = [222, 184, 96];
    if (r < 0.42) {
      const t = (r - 0.22) / 0.2;
      return sub.map((v, i) => v + (flake[i] - v) * Math.max(0, Math.min(1, t)));
    }
    const t = (r - 0.42) / 0.5;
    return flake.map((v, i) => v + (gold[i] - v) * Math.max(0, Math.min(1, t)));
  }

  function drawSampleView() {
    const cv = $('sampleCv');
    if (!cv.clientWidth) return;
    const { ctx, w, h } = PL.setup(cv);
    const T_ = PL.theme();
    const view = $('viewSel').value;
    if (!sampleImg || sampleImg.view !== view) sampleImg = { view, c: buildSampleImage(view) };
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(sampleImg.c, 0, 0, w, h);
    const L = sample.L;
    const X = (x) => ((x + L / 2) / L) * w;
    const Y = (y) => h - ((y + L / 2) / L) * h;
    // labels
    ctx.font = '600 11px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = view === 'pc' ? T_.fg : 'rgba(40,30,10,0.85)';
    ctx.fillText('Source', X(-7.2), Y(8.6));
    ctx.fillText('Drain', X(7.2), Y(8.6));
    // scan progress
    if (scanning()) {
      const sc = engine.scan;
      const yRow = sample.pixelCenter(sc.N, sc.r);
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fillRect(0, Y(yRow) - h / sc.N / 2, w, h / sc.N);
    }
    // beam
    const b = engine.beam;
    const rpx = Math.max(3, ((p.spot / 2) / L) * w);
    ctx.strokeStyle = '#ff3b3b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(X(b.x), Y(b.y), rpx, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(X(b.x) - rpx - 6, Y(b.y));
    ctx.lineTo(X(b.x) - rpx, Y(b.y));
    ctx.moveTo(X(b.x) + rpx, Y(b.y));
    ctx.lineTo(X(b.x) + rpx + 6, Y(b.y));
    ctx.moveTo(X(b.x), Y(b.y) - rpx - 6);
    ctx.lineTo(X(b.x), Y(b.y) - rpx);
    ctx.moveTo(X(b.x), Y(b.y) + rpx);
    ctx.lineTo(X(b.x), Y(b.y) + rpx + 6);
    ctx.stroke();
    // scale bar 5 um
    const sb = (5 / L) * w;
    ctx.fillStyle = '#fff';
    ctx.fillRect(w - sb - 10, h - 14, sb, 3);
    ctx.font = '10px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('5 \u00b5m', w - sb / 2 - 10, h - 16);
  }

  function qtyOf(x, y, q) {
    if (q === 'X') return x;
    if (q === 'Y') return y;
    if (q === 'R') return Math.hypot(x, y);
    return Math.atan2(y, x) / DEG;
  }

  function drawMap() {
    const cv = $('mapCv');
    if (!cv.clientWidth) return;
    const { ctx, w, h } = PL.setup(cv);
    const T_ = PL.theme();
    const sc = engine.scan;
    const cb = 46;
    const iw = w - cb, ih = h;
    ctx.fillStyle = T_.bg;
    ctx.fillRect(0, 0, iw, ih);
    if (!sc) {
      ctx.fillStyle = T_.text;
      ctx.font = '13px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Press \u201cStart scan\u201d', iw / 2, ih / 2);
      return;
    }
    const N = sc.N;
    const q = p.mapQty;
    const vals = new Float32Array(N * N);
    let mx = 0;
    for (let k = 0; k < N * N; k++) {
      const v = Number.isNaN(sc.X[k]) ? NaN : qtyOf(sc.X[k], sc.Y[k], q);
      vals[k] = v;
      if (Number.isFinite(v)) mx = Math.max(mx, Math.abs(v));
    }
    mx = mx || 1e-12;
    const off = document.createElement('canvas');
    off.width = N;
    off.height = N;
    const oc = off.getContext('2d');
    const img = oc.createImageData(N, N);
    const bgc = [128, 128, 128];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const v = vals[r * N + c];
        let col;
        if (!Number.isFinite(v)) col = bgc;
        else if (q === 'X' || q === 'Y') col = PL.cmap.diverging(v / mx);
        else if (q === 'R') col = PL.cmap.viridis(v / mx);
        else col = PL.cmap.cyclic((v + 180) / 360);
        const kk = ((N - 1 - r) * N + c) * 4;
        img.data[kk] = col[0];
        img.data[kk + 1] = col[1];
        img.data[kk + 2] = col[2];
        img.data[kk + 3] = Number.isFinite(v) ? 255 : 40;
      }
    }
    oc.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, iw, ih);
    // colorbar
    const fn = q === 'X' || q === 'Y' ? (t) => PL.cmap.diverging(2 * t - 1) : q === 'R' ? PL.cmap.viridis : PL.cmap.cyclic;
    const lo = q === 'X' || q === 'Y' ? -mx : q === 'R' ? 0 : -180;
    const hi = q === 'T' ? 180 : mx;
    PL.colorbar(ctx, { x: iw + 4, y: 4, w: 10, h: ih - 8 }, fn, lo, hi, '', (v) => (q === 'T' ? v + '\u00b0' : fmt(v, 'V', 2)));
    if (mapHover) {
      ctx.strokeStyle = '#fff';
      ctx.strokeRect(mapHover.c * (iw / N), (N - 1 - mapHover.r) * (ih / N), iw / N, ih / N);
    }
  }

  function drawProfile() {
    const cv = $('profileCv');
    if (!cv.clientWidth) return;
    const { ctx, w, h } = PL.setup(cv);
    const T_ = PL.theme();
    const sc = engine.scan;
    const N = sc ? sc.N : p.scanN;
    let r;
    if (sc && scanning()) r = sc.c > 0 ? sc.r : Math.max(0, sc.r - 1);
    else if (mapHover && sc) r = mapHover.r;
    else r = Math.max(0, Math.min(N - 1, Math.round(((engine.beam.y + 10) / 20) * N - 0.5)));
    $('profileLabel').textContent = `row ${r + 1} of ${N} (y = ${sample.pixelCenter(N, r).toFixed(1)} \u00b5m)`;
    const grid = sample.grid(N);
    const q = p.mapQty;
    const xs = [], ideal = [], meas = [];
    for (let c = 0; c < N; c++) {
      xs.push(sample.pixelCenter(N, c));
      const z = P.idealZ(p, engine.fe, grid[r * N + c] * p.Ipk);
      ideal.push(qtyOf(z[0], z[1], q));
      meas.push(sc && sc.N === N && !Number.isNaN(sc.X[r * N + c]) ? qtyOf(sc.X[r * N + c], sc.Y[r * N + c], q) : NaN);
    }
    let lo = Infinity, hi = -Infinity;
    for (const v of [...ideal, ...meas]) if (Number.isFinite(v)) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    if (q === 'T') {
      lo = -180;
      hi = 180;
    } else {
      const pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.1 || 1e-9;
      lo -= pad;
      hi += pad;
    }
    const box = { x: 56, y: 6, w: w - 62, h: h - 24 };
    const ax = PL.axes(ctx, box, { x: [-10, 10], y: [lo, hi], xfmt: (v) => v + ' \u00b5m', yfmt: (v) => (q === 'T' ? v + '\u00b0' : fmt(v, 'V', 2)) });
    PL.polyline(ctx, xs.map(ax.X), ideal.map(ax.Y), T_.text, 1.3, [5, 4]);
    PL.polyline(ctx, xs.map(ax.X), meas.map(ax.Y), q === 'Y' ? T_.y : T_.x, 1.8);
    ctx.font = '10px system-ui';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillStyle = T_.text;
    ctx.fillText('dashed: ideal  \u00b7  solid: measured ' + (q === 'T' ? '\u03b8' : q), box.x + box.w - 4, box.y + 3);
    ctx.fillText('scan direction \u2192', box.x + box.w - 4, box.y + 15);
  }

  function updateScanInfo() {
    const sc = engine.scan;
    let s = '';
    if (sc) {
      const done = sc.r * sc.N + sc.c;
      const tot = sc.N * sc.N;
      const remain = (tot - done) * p.dwell * 1.1;
      s = scanning() ? `${((100 * done) / tot).toFixed(0)} % \u00b7 ${PL.fmtTime(remain)} left (sim. time)` : done >= tot ? 'complete' : `stopped at ${((100 * done) / tot).toFixed(0)} %`;
      if (sc.changedDuring) s += ' \u00b7 settings changed during scan';
    } else s = `${p.scanN}\u00d7${p.scanN}, ${PL.fmtTime(m.scanTime)}`;
    $('scanInfo').textContent = s;
  }

  /* ------------------------------------------------------------------ */
  /* Main loop                                                           */
  /* ------------------------------------------------------------------ */
  let last = performance.now();
  let frame = 0;
  // Every stage runs in its own try/catch so one failing panel can never stop
  // the simulation or blank the others.
  function safe(name, fn) {
    try {
      fn();
    } catch (e) {
      reportError(name, e);
    }
  }
  function loop(now) {
    requestAnimationFrame(loop); // schedule first: an exception below must not kill the loop
    now = Number.isFinite(now) ? now : performance.now();
    const wall = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    safe('simulation', () => {
      engine.chartSpan = chartSpan();
      if (!paused) {
        const simDt = wall * p.speed;
        if (scanning()) engine.runScan(simDt);
        else engine.runPark(simDt);
      }
    });
    frame++;
    safe('readout', () => updateReadout(now));
    safe('strip chart', drawChart);
    if (frame % 2 === 0 && !paused) safe('oscilloscope', drawScope);
    if (spectrumDirty || frame % 20 === 0) {
      spectrumDirty = false;
      safe('spectrum', drawSpectrum);
    }
    if (scanning() || frame % 10 === 0) {
      safe('sample view', drawSampleView);
      safe('map', drawMap);
      safe('line profile', drawProfile);
    }
    if (frame % 10 === 0) {
      safe('scan info', updateScanInfo);
      safe('lesson', checkLesson);
    }
  }

  const reported = new Set();
  function reportError(where, e) {
    const msg = `${where}: ${(e && e.message) || e}`;
    if (reported.has(msg)) return;
    reported.add(msg);
    if (window.console) console.error('[Lock-in trainer]', msg, e);
    let bar = document.getElementById('errBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'errBar';
      bar.className = 'errbar';
      bar.setAttribute('role', 'alert');
      document.body.prepend(bar);
    }
    const line = document.createElement('div');
    line.textContent = 'Something went wrong in the ' + msg + ' (the rest keeps running). Please report this message.';
    bar.appendChild(line);
  }
  window.addEventListener('error', (e) => reportError('page', e.error || e.message));

  function redrawAll() {
    PL.theme(true);
    sampleImg = null;
    spectrumDirty = true;
    drawSampleView();
    drawMap();
    drawProfile();
    drawScope();
  }

  /* ------------------------------------------------------------------ */
  /* Misc UI                                                             */
  /* ------------------------------------------------------------------ */
  let toastTimer = null;
  function toast(msg) {
    let t = document.querySelector('.toast');
    if (!t) {
      t = document.createElement('div');
      t.className = 'toast';
      t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  function effectiveDark() {
    const th = document.documentElement.dataset.theme;
    if (th === 'dark') return true;
    if (th === 'light') return false;
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function syncDark() {
    document.documentElement.dataset.dark = effectiveDark() ? '1' : '0';
    redrawAll();
  }

  function wire() {
    const speedSel = $('speedSel');
    for (const s of [0.1, 0.3, 1, 3, 10, 30, 100, 1000]) {
      const o = document.createElement('option');
      o.value = String(s);
      o.textContent = s + '\u00d7';
      speedSel.appendChild(o);
    }
    speedSel.addEventListener('change', () => setParam('speed', +speedSel.value, { narrate: false }));
    $('pauseBtn').addEventListener('click', () => {
      paused = !paused;
      $('pauseBtn').textContent = paused ? 'Resume' : 'Pause';
    });
    $('resetBtn').addEventListener('click', () => {
      if (lesson) return startLesson(T.LESSONS.indexOf(lesson.def));
      const speed = p.speed;
      p = { ...P.DEFAULTS, speed };
      parkBeam = { x: -3.6, y: 0.5 };
      engine.beam = { ...parkBeam };
      engine.scan = null;
      engine.resetChart();
      apply(true);
      syncControls();
      toast('Default settings restored');
    });
    $('lessonSel').addEventListener('change', (e) => startLesson(e.target.value));
    $('primerBtn').addEventListener('click', () => ($('primer').hidden = false));
    $('primerClose').addEventListener('click', () => ($('primer').hidden = true));
    $('primer').addEventListener('click', (e) => {
      if (e.target.id === 'primer') $('primer').hidden = true;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') $('primer').hidden = true;
    });
    $('themeBtn').addEventListener('click', () => {
      document.documentElement.dataset.theme = effectiveDark() ? 'light' : 'dark';
      store.set('theme', document.documentElement.dataset.theme);
      syncDark();
    });
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (mq && mq.addEventListener) mq.addEventListener('change', syncDark);
    else if (mq && mq.addListener) mq.addListener(syncDark); // older Safari

    document.querySelectorAll('[data-dphase]').forEach((b) =>
      b.addEventListener('click', () => {
        let v = p.phase + +b.dataset.dphase;
        v = ((((v + 180) % 360) + 360) % 360) - 180;
        setParam('phase', +v.toFixed(1));
      })
    );
    $('autoPhaseBtn').addEventListener('click', () => {
      // average the reading over the visible window (as if waiting a few \u03c4 before pressing it)
      let z = engine.output(beamI());
      const pts = engine.chart;
      if (!scanning() && pts.length > 10) {
        z = [0, 0];
        for (const q of pts) {
          z[0] += q.x;
          z[1] += q.y;
        }
      }
      if (Math.hypot(z[0], z[1]) === 0) return;
      let v = p.phase + Math.atan2(z[1], z[0]) / DEG;
      v = ((((v + 180) % 360) + 360) % 360) - 180;
      setParam('phase', +v.toFixed(2));
      toast('Auto-phase: \u03b8 = ' + v.toFixed(1) + '\u00b0');
    });
    $('mapQtySel').addEventListener('change', (e) => setParam('mapQty', e.target.value));
    $('viewSel').addEventListener('change', () => drawSampleView());
    $('spanSel').addEventListener('change', () => engine.resetChart());

    $('scanBtn').addEventListener('click', () => {
      if (scanning()) engine.stopScan();
      else engine.startScan();
      updateScanButtons();
      updateScanInfo();
    });
    $('finishBtn').addEventListener('click', () => {
      if (!scanning()) engine.startScan();
      engine.finishScan();
      updateScanButtons();
    });
    $('clearBtn').addEventListener('click', () => {
      engine.scan = null;
      engine.beam = { ...parkBeam };
      updateScanButtons();
      drawMap();
    });

    const sampleCv = $('sampleCv');
    sampleCv.addEventListener('click', (e) => {
      if (scanning()) {
        toast('Stop the scan to park the laser');
        return;
      }
      const r = sampleCv.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 20 - 10;
      const y = 10 - ((e.clientY - r.top) / r.height) * 20;
      parkBeam = { x, y };
      engine.beam = { ...parkBeam };
      spectrumDirty = true;
      const I = engine.pcAt(x, y);
      const near = P.FEATURES.reduce((a, f) => (Math.hypot(f.x - x, f.y - y) < Math.hypot(a.x - x, a.y - y) ? f : a));
      const what = Math.hypot(near.x - x, near.y - y) < 1.5 ? near.name : 'position';
      toast(`Laser at (${x.toFixed(1)}, ${y.toFixed(1)}) \u00b5m \u2014 ${what}: I = ${fmt(I, 'A')}`);
      drawSampleView();
      drawProfile();
    });
    const mapCv = $('mapCv');
    mapCv.addEventListener('mousemove', (e) => {
      const sc = engine.scan;
      if (!sc) return;
      const r = mapCv.getBoundingClientRect();
      const iw = r.width - 46;
      const c = Math.floor(((e.clientX - r.left) / iw) * sc.N);
      const rr = sc.N - 1 - Math.floor(((e.clientY - r.top) / r.height) * sc.N);
      if (c < 0 || c >= sc.N || rr < 0 || rr >= sc.N) {
        mapHover = null;
        $('hoverInfo').textContent = '';
        return;
      }
      mapHover = { r: rr, c };
      const k = rr * sc.N + c;
      const v = Number.isNaN(sc.X[k]) ? NaN : qtyOf(sc.X[k], sc.Y[k], p.mapQty);
      $('hoverInfo').textContent = Number.isFinite(v) ? (p.mapQty === 'T' ? v.toFixed(1) + '\u00b0' : fmt(v, 'V', 3)) : '';
      if (!scanning()) {
        drawMap();
        drawProfile();
      }
    });
    mapCv.addEventListener('mouseleave', () => {
      mapHover = null;
      $('hoverInfo').textContent = '';
    });
  }

  function init() {
    const th = store.get('theme', null);
    if (th === 'dark' || th === 'light') document.documentElement.dataset.theme = th;
    safe('theme', () => (document.documentElement.dataset.dark = effectiveDark() ? '1' : '0'));
    safe('controls', buildControls);
    safe('buttons', wire);
    safe('model', () => apply(true));
    safe('controls', syncControls);
    safe('lessons', buildLessonSelect);
    safe('lessons', renderLesson);
    safe('history', renderHistory);
    safe('scan buttons', updateScanButtons);
    // show a first reading immediately instead of waiting for the first frame
    safe('simulation', () => {
      engine.chartSpan = chartSpan();
      engine.runPark(engine.chartSpan);
    });
    safe('readout', () => updateReadout(performance.now() + 1000));
    requestAnimationFrame(loop);
  }

  // expose for debugging / tests
  LIT.app = { get p() { return p; }, get m() { return m; }, engine, setParam, startLesson };
  init();
})();
