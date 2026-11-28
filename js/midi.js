/*
 * midi.js — 鼻歌 → MIDI の変換画面、MIDIファイルの作成、電子音での試聴
 *
 *   ・解析結果(音符の一覧・BPM・クオンタイズ・キー)は録音の情報(idea.midi)として保存されます。
 *     あとでBPMやクオンタイズを変えても、解析し直さずにMIDIを作り直せます。
 *   ・BPMは自動で推定しません(鼻歌からの推定は精度が低いため)。タップか数値で決めます。
 *     原音を再生しながらタップすると、そのタップの位置に拍の頭(グリッド)も合わせます。
 *   ・MIDIは「最初の音の直前の拍」から始まります(DAWのグリッドに音がそろうように)。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util, PT = H.pitch;
  const M = {};
  const PPQ = 480;
  const QUANT = [['none', 'なし'], ['8', '8分'], ['16', '16分']];

  /* ---------- 音符を拍に並べる(クオンタイズ) ---------- */
  // m: { bpm, quant, phase, notes:[[start,end,pitch,vel]] }
  // 戻り値: { origin(秒), beat(秒), ev:[{tick,len,pitch,vel}] }
  M.arrange = function (m) {
    const notes = (m.notes || []).slice().sort((a, b) => a[0] - b[0]);
    const beat = 60 / (m.bpm || 120);
    if (!notes.length) return { origin: 0, beat, ev: [] };
    const step = m.quant === '8' ? beat / 2 : m.quant === '16' ? beat / 4 : 0;
    const phase = typeof m.phase === 'number' ? m.phase : notes[0][0];
    // 最初の音が拍の少し前(1/4拍以内)に出ていても、その拍から始まったものとみなす
    const origin = phase + Math.floor((notes[0][0] - phase) / beat + 0.25) * beat;
    const toTick = s => Math.round(s / beat * PPQ);
    let ev = notes.map(nt => {
      let s = nt[0] - origin, e = nt[1] - origin;
      if (step) {
        let qs = Math.round(s / step) * step, qe = Math.round(e / step) * step;
        if (qe <= qs) qe = qs + step;
        s = qs; e = qe;
      }
      const tick = Math.max(0, toTick(s));
      return { tick, len: Math.max(1, toTick(e) - tick), pitch: nt[2], vel: nt[3] };
    });
    // 重なりを整理(同じ位置に2つ来たら長い方を残す/前の音は次の音の頭で切る)
    ev.sort((a, b) => a.tick - b.tick || b.len - a.len);
    const out = [];
    ev.forEach(e => {
      const prev = out[out.length - 1];
      if (prev && prev.tick === e.tick) return;
      if (prev && prev.tick + prev.len > e.tick) prev.len = e.tick - prev.tick;
      out.push(e);
    });
    ev = out.filter(e => e.len > 0);
    return { origin, beat, ev };
  };

  /* ---------- MIDIファイル(SMF フォーマット0)を作る ---------- */
  function vlq(n) {
    const bytes = [n & 0x7f];
    while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
    return bytes;
  }
  // 推定キーから調号(シャープ/フラットの数)を求める
  const SHARPS = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 5: -1, 10: -2, 3: -3, 8: -4, 1: -5 };
  M.build = function (m) {
    const a = M.arrange(m);
    const trk = [];
    const meta = (type, data) => { trk.push(0, 0xff, type); trk.push.apply(trk, vlq(data.length)); trk.push.apply(trk, data); };
    meta(0x03, Array.from(new TextEncoder().encode('Hanauta')));
    const us = Math.round(60000000 / (m.bpm || 120));
    meta(0x51, [(us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]);
    meta(0x58, [4, 2, 24, 8]);
    const key = (m.key || [])[0];
    if (key) {
      const major = key.mode === 'major' ? key.tonic : (key.tonic + 3) % 12;
      meta(0x59, [(SHARPS[major] + 256) & 0xff, key.mode === 'minor' ? 1 : 0]);
    }
    const events = [];
    a.ev.forEach(e => {
      events.push({ t: e.tick, on: true, p: e.pitch, v: e.vel });
      events.push({ t: e.tick + e.len, on: false, p: e.pitch, v: 64 });
    });
    events.sort((x, y) => x.t - y.t || (x.on === y.on ? 0 : x.on ? 1 : -1));
    let last = 0;
    events.forEach(e => {
      trk.push.apply(trk, vlq(e.t - last));
      trk.push(e.on ? 0x90 : 0x80, e.p & 0x7f, e.v & 0x7f);
      last = e.t;
    });
    trk.push(0, 0xff, 0x2f, 0);
    const out = new Uint8Array(14 + 8 + trk.length);
    const dv = new DataView(out.buffer);
    out.set([0x4d, 0x54, 0x68, 0x64], 0);           // MThd
    dv.setUint32(4, 6); dv.setUint16(8, 0); dv.setUint16(10, 1); dv.setUint16(12, PPQ);
    out.set([0x4d, 0x54, 0x72, 0x6b], 14);          // MTrk
    dv.setUint32(18, trk.length);
    out.set(trk, 22);
    return out;
  };

  // 書き出しのZIPにMIDIも入れる
  if (H.transfer) {
    H.transfer.extras.push(async (idea, base) => (
      idea.midi && idea.midi.notes && idea.midi.notes.length ? [{ name: base + '.mid', data: M.build(idea.midi) }] : []
    ));
  }

  /* ---------- 電子音の試聴音を作る ---------- */
  // 先に音を「録音済みの音」として作ってから再生する(iPhoneのマナーモードでも鳴るように)
  async function renderPreview(m, orig) {
    const a = M.arrange(m);
    const sr = 22050;
    let end = 0;
    a.ev.forEach(e => { end = Math.max(end, a.origin + (e.tick + e.len) / PPQ * a.beat); });
    const dur = Math.max(end, orig ? orig.data.length / orig.rate : 0) + 0.5;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new OAC(1, Math.ceil(dur * sr), sr);
    if (orig) {
      const b = ctx.createBuffer(1, orig.data.length, orig.rate);
      b.getChannelData(0).set(orig.data);
      const src = ctx.createBufferSource(), g = ctx.createGain();
      src.buffer = b; g.gain.value = 0.9;
      src.connect(g); g.connect(ctx.destination);
      src.start(0);
    }
    a.ev.forEach(e => {
      const s = a.origin + e.tick / PPQ * a.beat, en = a.origin + (e.tick + e.len) / PPQ * a.beat;
      if (en <= 0) return;
      const st = Math.max(0, s);
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = 440 * Math.pow(2, (e.pitch - 69) / 12);
      const lv = 0.08 + 0.22 * (e.vel / 127);
      g.gain.setValueAtTime(0, st);
      g.gain.linearRampToValueAtTime(lv, st + 0.01);
      g.gain.setValueAtTime(lv, Math.max(st + 0.01, en - 0.02));
      g.gain.linearRampToValueAtTime(0, en + 0.04);
      o.connect(g); g.connect(ctx.destination);
      o.start(st); o.stop(en + 0.06);
    });
    const rendered = await ctx.startRendering();
    const ch = rendered.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > peak) peak = v; }
    if (peak > 0.98) for (let i = 0; i < ch.length; i++) ch[i] *= 0.98 / peak;
    return new Blob([H.wav.encode([H.wav.floatToInt16(ch)], sr)], { type: 'audio/wav' });
  }

  /* ---------- 変換画面 ---------- */
  M.open = async function (id) {
    const idea = H.ideas.get(id);
    if (!idea) return;
    H.player.stop();
    const saved = idea.midi || null;
    const st = {
      bpm: saved ? saved.bpm : 120,
      quant: saved ? saved.quant : '16',
      detail: saved ? saved.detail || 'normal' : 'normal',
      phase: saved ? saved.phase : null,
      notes: saved ? saved.notes : [],
      key: saved ? saved.key : [],
      tuning: saved ? saved.tuning || 0 : 0
    };
    let track = null, orig = null, cancelled = false, closed = false, dirty = !saved;
    let previewURL = null, previewKey = '', previewMode = null, origURL = null;
    const audio = new Audio();
    let silentURL = null;
    const taps = [];

    /* ---- 部品 ---- */
    const status = U.el('p', { class: 'msg midi-status' }, '');
    const bar = U.el('div', { class: 'prog is-on xfer-bar' }, U.el('i'));
    const canvas = U.el('canvas', { class: 'roll', 'aria-label': '検出した音の図' });
    const rollWrap = U.el('div', { class: 'roll-wrap' }, canvas);
    const keyEl = U.el('div', { class: 'midi-key' });
    const infoEl = U.el('div', { class: 'midi-info muted' });
    const bpmIn = U.el('input', {
      class: 'field bpm-in', type: 'number', inputmode: 'decimal', min: '30', max: '300', step: '1', 'aria-label': 'BPM',
      value: String(st.bpm),
      on: { change: () => setBpm(parseFloat(bpmIn.value), false) }
    });
    const tapBtn = U.el('button', { class: 'btn tap-btn', type: 'button' }, 'タップ');
    tapBtn.addEventListener('pointerdown', e => { e.preventDefault(); tap(); });
    tapBtn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tap(); } });
    const tapInfo = U.el('div', { class: 'tap-info muted' }, '');
    const quantSeg = U.el('div', { class: 'seg q-seg', role: 'radiogroup', 'aria-label': 'クオンタイズ' });
    const quantBtns = {};
    QUANT.forEach(([q, label]) => {
      const b = U.el('button', { class: 'seg-btn', type: 'button', role: 'radio', on: { click: () => { st.quant = q; changed(); } } }, label);
      quantBtns[q] = b; quantSeg.appendChild(b);
    });
    const detailSeg = U.el('div', { class: 'seg q-seg', role: 'radiogroup', 'aria-label': '音の区切りの細かさ' });
    const detailBtns = {};
    Object.keys(PT.DETAIL).forEach(k => {
      const b = U.el('button', { class: 'seg-btn', type: 'button', role: 'radio', on: { click: () => setDetail(k) } }, PT.DETAIL[k].name);
      detailBtns[k] = b; detailSeg.appendChild(b);
    });
    const playOrig = U.el('button', { class: 'btn sm', type: 'button', on: { click: () => togglePlay('orig') } }, H.icon('play'), '原音');
    const playSynth = U.el('button', { class: 'btn sm', type: 'button', on: { click: () => togglePlay('synth') } }, H.icon('play'), '電子音');
    const playMix = U.el('button', { class: 'btn sm', type: 'button', on: { click: () => togglePlay('mix') } }, H.icon('play'), '重ねて');
    const exportBtn = U.el('button', { class: 'btn primary big', type: 'button', on: { click: exportMidi } }, 'MIDIを書き出す');
    const reBtn = U.el('button', { class: 'btn sm', type: 'button', on: { click: () => analyzeNow(true) } }, '解析し直す');
    const controls = U.el('div', { class: 'midi-controls' },
      U.el('div', { class: 'lbl' }, 'テンポ(BPM)'),
      U.el('div', { class: 'bpm-row' },
        U.el('button', { class: 'btn icon', type: 'button', 'aria-label': 'BPMを1下げる', on: { click: () => setBpm(st.bpm - 1, false) } }, '−'),
        bpmIn,
        U.el('button', { class: 'btn icon', type: 'button', 'aria-label': 'BPMを1上げる', on: { click: () => setBpm(st.bpm + 1, false) } }, '+'),
        tapBtn),
      tapInfo,
      U.el('div', { class: 'lbl' }, 'クオンタイズ(音符の位置合わせ)'), quantSeg,
      U.el('div', { class: 'lbl' }, '音の区切りの細かさ'), detailSeg,
      U.el('div', { class: 'lbl' }, '試聴'),
      U.el('div', { class: 'row-btns' }, playOrig, playSynth, playMix),
      U.el('div', { class: 'midi-export' }, exportBtn, reBtn));
    const body = U.el('div', { class: 'midi-body' },
      U.el('div', { class: 'midi-head muted' }, U.fmtDate(idea.createdAt) + ' ・ ' + U.fmtDur(idea.duration) + (idea.memo ? ' ・ ' + idea.memo : '')),
      status, bar, rollWrap, keyEl, infoEl, controls);

    const d = U.openDialog({
      title: '鼻歌→MIDI.exe', className: 'midi-dlg', body,
      buttons: [{ label: '閉じる', value: 'close', class: 'primary' }],
      closeOnBackdrop: false,
      onClose: () => {
        closed = true; cancelled = true;
        document.removeEventListener('keydown', onKey);
        stopAudio();
        [previewURL, origURL, silentURL].forEach(u => { if (u) URL.revokeObjectURL(u); });
        save();
      }
    });

    function onKey(e) {
      if (e.code === 'KeyT' && !U.isTyping(e.target)) { e.preventDefault(); tap(); }
    }
    document.addEventListener('keydown', onKey);

    /* ---- 保存 ---- */
    async function save() {
      if (!dirty || !st.notes) return;
      const cur = H.ideas.get(id);
      if (!cur) return;
      cur.midi = { bpm: st.bpm, quant: st.quant, detail: st.detail, phase: st.phase, notes: st.notes, key: st.key, tuning: st.tuning, at: Date.now() };
      dirty = false;
      try { await H.ideas.update(cur); } catch (e) { U.toast('MIDIの設定を保存できませんでした'); }
    }
    function changed() { dirty = true; previewKey = ''; renderAll(); }

    /* ---- 解析 ---- */
    async function loadOrig() {
      if (orig) return orig;
      const buf = await H.db.getAudio(id);
      if (!buf) throw new Error('音声データが見つかりません');
      const w = PT.readWav(buf);
      orig = PT.downsample(w);
      origURL = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
      return orig;
    }
    async function analyzeNow(force) {
      controls.hidden = true;
      bar.hidden = false;
      status.textContent = '音を読み込んでいます…';
      try {
        await loadOrig();
        if (!track || force) {
          if (idea.duration > 600) status.textContent = '長い録音なので少し時間がかかります…';
          track = await PT.analyze(orig.data, orig.rate, f => {
            status.textContent = '音の高さを調べています… ' + Math.round(f * 100) + '%';
            bar.firstChild.style.width = (f * 100).toFixed(0) + '%';
          }, () => cancelled);
        }
        if (closed) return;
        resegment();
        bar.hidden = true;
        status.textContent = st.notes.length ? '' : '音程のある部分が見つかりませんでした。もう少しはっきり、長めに歌った録音で試してください。';
        controls.hidden = false;
      } catch (e) {
        if (e && e.message === 'cancel') return;
        bar.hidden = true;
        status.textContent = '解析できませんでした:' + (e.message || e);
      }
    }
    function resegment() {
      const r = PT.segment(track, st.detail);
      st.notes = r.notes;
      st.tuning = r.tuning;
      st.key = PT.estimateKey(st.notes);
      changed();
    }
    function setDetail(k) {
      st.detail = k;
      if (track) resegment();
      else { dirty = true; analyzeNow(false); }
    }

    /* ---- テンポ ---- */
    function setBpm(v, fromTap) {
      if (!isFinite(v)) { bpmIn.value = String(st.bpm); return; }
      st.bpm = Math.max(30, Math.min(300, Math.round(v * 10) / 10));
      bpmIn.value = String(st.bpm);
      if (!fromTap) tapInfo.textContent = '';
      changed();
    }
    // タップ:2秒以上あいたら数え直し。原音の再生中なら、タップの位置に拍の頭を合わせる
    function tap() {
      const now = performance.now();
      if (taps.length && now - taps[taps.length - 1].at > 2000) taps.length = 0;
      const playing = !audio.paused && (previewMode === 'orig' || previewMode === 'mix');
      taps.push({ at: now, pos: playing ? audio.currentTime : null });
      tapBtn.classList.add('is-pressed');
      setTimeout(() => tapBtn.classList.remove('is-pressed'), 90);
      if (taps.length < 3) { tapInfo.textContent = 'あと ' + (3 - taps.length) + ' 回以上タップ'; return; }
      const iv = [];
      for (let i = Math.max(1, taps.length - 8); i < taps.length; i++) iv.push(taps[i].at - taps[i - 1].at);
      iv.sort((a, b) => a - b);
      const bpm = 60000 / iv[iv.length >> 1];
      const withPos = taps.filter(t => t.pos != null);
      if (withPos.length >= 3) {
        const beat = 60 / bpm;
        let sx = 0, sy = 0;
        withPos.forEach(t => { const a = 2 * Math.PI * ((t.pos % beat) / beat); sx += Math.cos(a); sy += Math.sin(a); });
        let ph = Math.atan2(sy, sx) / (2 * Math.PI) * beat;
        if (ph < 0) ph += beat;
        st.phase = ph;
        tapInfo.textContent = taps.length + '回タップ:BPM ' + Math.round(bpm) + '(拍の位置も合わせました)';
      } else {
        tapInfo.textContent = taps.length + '回タップ:BPM ' + Math.round(bpm) + '(原音を再生しながらタップすると、拍の位置も合わせます)';
      }
      setBpm(Math.round(bpm), true);
    }

    /* ---- 試聴 ---- */
    function unlock() {
      try {
        silentURL = silentURL || H.wav.silentBlobURL();
        if (audio.paused) { audio.src = silentURL; const p = audio.play(); if (p && p.catch) p.catch(() => {}); }
      } catch (e) { /* noop */ }
    }
    function stopAudio() {
      try { audio.pause(); } catch (e) { /* noop */ }
      previewMode = null;
      renderPlayBtns();
    }
    async function togglePlay(mode) {
      if (previewMode === mode && !audio.paused) { stopAudio(); return; }
      unlock();
      previewMode = mode;
      renderPlayBtns();
      try {
        let url;
        await loadOrig();
        if (mode === 'orig') url = origURL;
        else {
          const k = mode + '|' + st.bpm + '|' + st.quant + '|' + st.phase + '|' + st.notes.length + '|' + st.detail;
          if (k !== previewKey) {
            if (previewURL) URL.revokeObjectURL(previewURL);
            previewURL = URL.createObjectURL(await renderPreview(st, mode === 'mix' ? orig : null));
            previewKey = k;
          }
          url = previewURL;
        }
        if (previewMode !== mode || closed) return;
        audio.src = url;
        await audio.play();
      } catch (e) {
        previewMode = null;
        U.toast('再生できませんでした。もう一度押してください');
      }
      renderPlayBtns();
      requestAnimationFrame(drawLoop);
    }
    audio.addEventListener('ended', () => { previewMode = null; renderPlayBtns(); drawRoll(); });
    function renderPlayBtns() {
      [[playOrig, 'orig', '原音'], [playSynth, 'synth', '電子音'], [playMix, 'mix', '重ねて']].forEach(([b, m, label]) => {
        const on = previewMode === m;
        U.clear(b);
        b.appendChild(H.icon(on ? 'stop' : 'play'));
        b.appendChild(document.createTextNode(label));
        b.classList.toggle('is-on', on);
      });
    }
    function drawLoop() {
      drawRoll();
      if (previewMode && !audio.paused && !closed) requestAnimationFrame(drawLoop);
    }

    /* ---- 書き出し ---- */
    function exportMidi() {
      if (!st.notes.length) { U.toast('音符がありません'); return; }
      const cur = H.ideas.get(id) || idea;
      const bytes = M.build(st);
      H.transfer.deliver(new Blob([bytes], { type: 'audio/midi' }), H.transfer.baseName(cur) + '.mid', 'audio/midi').then(r => {
        if (r !== 'cancel') U.toast(r === 'shared' ? 'MIDIを書き出しました' : 'MIDIをダウンロードしました');
      });
      save();
    }

    /* ---- 表示 ---- */
    function renderAll() {
      bpmIn.value = String(st.bpm);
      for (const q in quantBtns) { quantBtns[q].classList.toggle('is-on', q === st.quant); quantBtns[q].setAttribute('aria-checked', String(q === st.quant)); }
      for (const k in detailBtns) { detailBtns[k].classList.toggle('is-on', k === st.detail); detailBtns[k].setAttribute('aria-checked', String(k === st.detail)); }
      U.clear(keyEl);
      if (st.key && st.key.length) {
        keyEl.appendChild(U.el('span', { class: 'k' }, '推定キー'));
        keyEl.appendChild(U.el('span', { class: 'v' }, st.key.map(k => k.name + '?').join(' / ')));
        if (st.notes.length < 8) keyEl.appendChild(U.el('small', null, '(音が少ないので参考程度)'));
      } else if (st.notes.length) {
        keyEl.appendChild(U.el('span', { class: 'muted' }, '音が少なくて、キーは推定できませんでした'));
      }
      if (st.notes.length) {
        let lo = 127, hi = 0;
        st.notes.forEach(n => { lo = Math.min(lo, n[2]); hi = Math.max(hi, n[2]); });
        infoEl.textContent = '検出した音 ' + st.notes.length + '個 ・ 音域 ' + PT.noteName(lo) + '〜' + PT.noteName(hi) +
          (st.tuning ? ' ・ 全体のずれ ' + (st.tuning > 0 ? '+' : '') + st.tuning + 'セント(補正済み)' : '');
      } else infoEl.textContent = '';
      exportBtn.disabled = !st.notes.length;
      drawRoll();
    }

    // ピアノロール(横:時間、縦:音の高さ)
    function drawRoll() {
      const dpr = window.devicePixelRatio || 1;
      const dur = Math.max(1, idea.duration || 1);
      const cw = Math.max(rollWrap.clientWidth || 300, Math.min(dur * 70, 12000));
      const ch = 180;
      canvas.style.width = cw + 'px';
      canvas.style.height = ch + 'px';
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
      const g = canvas.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = '#0b0718';
      g.fillRect(0, 0, cw, ch);
      let lo = 127, hi = 0;
      st.notes.forEach(n => { lo = Math.min(lo, n[2]); hi = Math.max(hi, n[2]); });
      if (lo > hi) { lo = 55; hi = 72; }
      lo -= 2; hi += 2;
      const rows = hi - lo + 1, rh = ch / rows;
      const x = t => t / dur * cw, y = p => ch - (p - lo + 1) * rh;
      // 白鍵/黒鍵の段
      for (let p = lo; p <= hi; p++) {
        if ([1, 3, 6, 8, 10].indexOf(((p % 12) + 12) % 12) >= 0) { g.fillStyle = '#120c24'; g.fillRect(0, y(p), cw, rh); }
        if (p % 12 === 0) {
          g.fillStyle = '#3d3263'; g.fillRect(0, y(p) + rh - 1, cw, 1);
          g.fillStyle = '#6f6597'; g.font = '10px DotGothic16, sans-serif'; g.fillText(PT.noteName(p), 2, y(p) + rh - 2);
        }
      }
      // 拍の線
      if (st.notes.length) {
        const a = M.arrange(st);
        g.fillStyle = 'rgba(1,205,254,.14)';
        for (let t = a.origin; t < dur; t += a.beat) if (t >= 0) g.fillRect(x(t), 0, 1, ch);
        // 検出した高さ(点)
        if (track) {
          g.fillStyle = 'rgba(255,251,150,.55)';
          for (let i = 0; i < track.midi.length; i++) {
            const m = track.midi[i] - st.tuning / 100;
            if (!isNaN(m)) g.fillRect(x(track.t0 + i * track.hop), ch - (m - lo + 0.5) * rh - 1, 2, 2);
          }
        }
        // 音符(クオンタイズ後)
        a.ev.forEach(e => {
          const s = a.origin + e.tick / PPQ * a.beat, en = a.origin + (e.tick + e.len) / PPQ * a.beat;
          g.fillStyle = '#ff71ce';
          g.fillRect(x(s), y(e.pitch) + 1, Math.max(2, x(en) - x(s) - 1), Math.max(2, rh - 2));
        });
      }
      // 再生位置
      if (previewMode && !audio.paused) {
        g.fillStyle = '#05ffa1';
        g.fillRect(x(audio.currentTime), 0, 2, ch);
      }
    }

    /* ---- 開始 ---- */
    renderPlayBtns();
    if (saved && saved.notes) {
      controls.hidden = false;
      bar.hidden = true;
      renderAll();
      // 図に「検出した高さの点」を出したり、細かさを変えたりできるよう、裏で原音だけ読み込んでおく
      loadOrig().catch(() => {});
    } else {
      analyzeNow(false);
    }
    return d;
  };

  H.midi = M;
})(window.H);
