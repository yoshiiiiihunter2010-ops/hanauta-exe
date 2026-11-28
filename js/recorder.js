/*
 * recorder.js — 録音エンジン
 *
 *   しくみ(例え話):
 *     マイクの音は「ベルトコンベアで次々流れてくる小さな箱」です。
 *     AudioWorklet という係が箱を受け取って、まとめて本部(この画面)に送ります。
 *     本部は箱を順番に並べて保管し、3秒ごとに保存庫へ「書きかけ」として写しを入れます。
 *     停止を押すと全部をつなげてWAVファイルにし、一覧に保存します。
 *     途中で電話が来たりアプリが落ちたりしても、「書きかけ」から音を取り戻せます。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;

  const FLUSH_MS = 3000;          // 書きかけを保存する間隔
  const WATCHDOG_MS = 2500;       // これだけ音が届かなければ「中断」とみなす
  const MAX_SEC = 20 * 60;        // 1回の録音の上限(20分)
  const MIN_SEC = 0.4;            // これより短いものは押し間違いとして保存しない

  /* ---- AudioWorklet(音の箱を受け取る係)。ファイルを分けず、ここから作って読み込む ---- */
  function workletMain() {
    class HanautaCapture extends AudioWorkletProcessor {
      constructor() {
        super();
        this.size = 2048;
        this.buf = new Float32Array(this.size);
        this.n = 0;
        this.peak = 0;
        this.alive = true;
        this.port.onmessage = (e) => {
          const m = e.data || {};
          if (m.type === 'flush') { this.send(); this.port.postMessage({ type: 'flushed' }); }
          else if (m.type === 'close') { this.send(); this.alive = false; }
        };
      }
      send() {
        if (!this.n) return;
        const out = this.buf.slice(0, this.n);
        this.port.postMessage({ type: 'pcm', pcm: out, peak: this.peak }, [out.buffer]);
        this.n = 0;
        this.peak = 0;
      }
      process(inputs) {
        const input = inputs[0];
        if (input && input.length) {
          const chs = input.length, len = input[0].length;
          for (let i = 0; i < len; i++) {
            let v = input[0][i];
            if (chs > 1) { for (let c = 1; c < chs; c++) v += input[c][i]; v /= chs; }
            this.buf[this.n++] = v;
            const a = v < 0 ? -v : v;
            if (a > this.peak) this.peak = a;
            if (this.n === this.size) this.send();
          }
        }
        return this.alive;
      }
    }
    registerProcessor('hanauta-capture', HanautaCapture);
  }
  const WORKLET_SRC = '(' + workletMain.toString() + ')();';
  let workletURL = null;
  // 読み込み方を2通り試す(ファイルを直接開いた場合は2つ目しか通らないブラウザがある)
  async function loadWorklet(c) {
    try {
      if (!workletURL) workletURL = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
      await c.audioWorklet.addModule(workletURL);
    } catch (e1) {
      try {
        await c.audioWorklet.addModule('data:application/javascript;charset=utf-8,' + encodeURIComponent(WORKLET_SRC));
      } catch (e2) {
        const err = new Error('録音の部品(AudioWorklet)を読み込めませんでした: ' + (e2.message || e2));
        err.name = 'WorkletError';
        throw err;
      }
    }
  }

  /* ---- 状態 ---- */
  const R = { state: 'idle', MAX_SEC };
  let ctx = null, stream = null, src = null, node = null;
  let chunks = [], total = 0, rate = 48000;
  let draftId = null, seq = 0, flushedIdx = 0, startedAt = 0, constraints = null;
  let flushTimer = null, dogTimer = null, lastData = 0, cancelReq = false;
  let flushChain = Promise.resolve();
  let flushResolve = null;

  const handlers = {};
  R.on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); };
  function emit(ev, d) { (handlers[ev] || []).forEach(fn => { try { fn(d); } catch (e) { console.error(e); } }); }
  function setState(s) { R.state = s; emit('state', s); }

  R.problem = function () {
    if (!window.isSecureContext) return 'insecure';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return 'nomedia';
    if (!window.AudioWorkletNode) return 'noworklet';
    return null;
  };
  R.elapsed = () => total / rate;

  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(res => setTimeout(res, ms))]);
  }

  /* ---- 録音開始 ---- */
  R.start = async function (opts) {
    if (R.state !== 'idle') return;
    opts = opts || {};
    cancelReq = false;
    setState('starting');
    try {
      // ※ ここまではボタンを押した瞬間に実行される(iPhoneで音を出す許可のため)
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC({ latencyHint: 'interactive' });
      ctx.resume().catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          // 歌声を「通話向け」に加工しないよう、自動処理はすべて切る
          echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1
        }
      });
      if (cancelReq) throw new Error('cancel');
      if (ctx.state !== 'running') await withTimeout(ctx.resume(), 1500);
      if (ctx.state !== 'running') {
        // 一部のiPhoneでは、マイク起動後に作り直すと動き出す
        ctx.close().catch(() => {});
        ctx = new AC({ latencyHint: 'interactive' });
        await withTimeout(ctx.resume(), 1500);
      }
      await loadWorklet(ctx);
      if (cancelReq) throw new Error('cancel');

      src = ctx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(ctx, 'hanauta-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      node.port.onmessage = onPort;
      src.connect(node);
      node.connect(ctx.destination); // 出力は無音。つながないと動かないブラウザがあるため

      rate = ctx.sampleRate;
      chunks = []; total = 0; seq = 0; flushedIdx = 0;
      draftId = U.uuid();
      startedAt = Date.now();
      lastData = Date.now();
      constraints = opts.constraints || null;
      flushChain = Promise.resolve();

      stream.getAudioTracks().forEach(t => t.addEventListener('ended', () => R.stop('ended')));
      ctx.onstatechange = () => {
        if (R.state === 'recording' && ctx && ctx.state !== 'running') R.stop('interrupted');
      };
      flushTimer = setInterval(flushDraft, FLUSH_MS);
      dogTimer = setInterval(watchdog, 1000);
      setState('recording');
    } catch (e) {
      teardown();
      setState('idle');
      if (!(e && e.message === 'cancel')) emit('error', e);
    }
  };

  function onPort(e) {
    const m = e.data || {};
    if (m.type === 'pcm') {
      if (R.state !== 'recording' && R.state !== 'stopping') return;
      const i16 = H.wav.floatToInt16(m.pcm);
      chunks.push(i16);
      total += i16.length;
      lastData = Date.now();
      emit('level', m.peak);
      if (R.state === 'recording' && total / rate >= MAX_SEC) R.stop('max');
    } else if (m.type === 'flushed') {
      if (flushResolve) { flushResolve(); flushResolve = null; }
    }
  }

  // 書きかけを保存庫へ
  function flushDraft() {
    if (!draftId || flushedIdx >= chunks.length) return flushChain;
    const part = chunks.slice(flushedIdx);
    flushedIdx = chunks.length;
    let n = 0;
    part.forEach(c => { n += c.length; });
    const merged = new Int16Array(n);
    let o = 0;
    part.forEach(c => { merged.set(c, o); o += c.length; });
    const id = draftId, s = seq++;
    const meta = { createdAt: startedAt, sampleRate: rate, constraints };
    flushChain = flushChain
      .then(() => H.db.putDraftChunk(id, s, merged.buffer, meta))
      .catch(err => console.warn('書きかけの保存に失敗', err));
    return flushChain;
  }

  function watchdog() {
    if (R.state === 'recording' && Date.now() - lastData > WATCHDOG_MS) R.stop('interrupted');
  }

  function teardown() {
    clearInterval(flushTimer); clearInterval(dogTimer);
    flushTimer = dogTimer = null;
    try { if (node) { node.port.onmessage = null; node.port.postMessage({ type: 'close' }); node.disconnect(); } } catch (e) { /* noop */ }
    try { if (src) src.disconnect(); } catch (e) { /* noop */ }
    if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (e) { /* noop */ } });
    if (ctx) { ctx.onstatechange = null; ctx.close().catch(() => {}); }
    ctx = stream = src = node = null;
  }

  /* ---- 録音停止 → 保存 ---- */
  R.stop = async function (reason) {
    reason = reason || 'user';
    if (R.state === 'starting') { cancelReq = true; return; }
    if (R.state !== 'recording') return;
    setState('stopping');
    clearInterval(flushTimer); clearInterval(dogTimer);

    // 係の手元に残っている音を受け取る(届かなければ0.4秒であきらめる)
    await new Promise(res => {
      flushResolve = res;
      try { node.port.postMessage({ type: 'flush' }); } catch (e) { res(); }
      setTimeout(res, 400);
    });
    flushResolve = null;

    const myDraft = draftId, myRate = rate, myTotal = total, myStart = startedAt, myCons = constraints;
    const myChunks = chunks;
    flushDraft();          // 最後の分も書きかけに入れておく(保存中に落ちても大丈夫なように)
    teardown();
    draftId = null;
    chunks = []; total = 0;

    const dur = myTotal / myRate;
    try {
      await flushChain;
      if (myTotal === 0 && reason !== 'user') {
        // 一度も音が届かなかった(マイクの起動に失敗した)
        await H.db.deleteDraft(myDraft);
        setState('idle');
        const err = new Error('マイクの音が届きませんでした');
        err.name = 'NoDataError';
        emit('error', err);
        return;
      }
      if (dur < MIN_SEC) {
        await H.db.deleteDraft(myDraft);
        setState('idle');
        emit('tooShort', dur);
        return;
      }
      const wav = H.wav.encode(myChunks, myRate);
      const idea = R.makeIdea({
        id: myDraft, createdAt: myStart, duration: dur, sampleRate: myRate,
        size: wav.byteLength, constraints: myCons, source: 'tap'
      });
      await H.ideas.add(idea, wav);
      await H.db.deleteDraft(myDraft);
      setState('idle');
      emit('saved', { idea, reason });
    } catch (e) {
      // 書きかけは残っているので、次に開いたとき復元を試みる
      setState('idle');
      emit('error', e);
    }
  };

  R.toggle = function (opts) {
    if (R.state === 'idle') return R.start(opts);
    return R.stop('user');
  };

  R.makeIdea = function (p) {
    return Object.assign({
      id: U.uuid(), createdAt: Date.now(), duration: 0, sampleRate: 48000, size: 0,
      memo: '', tags: [], fav: false, constraints: null,
      playCount: 0, lastPlayedAt: null, source: 'tap', v: 1
    }, p);
  };

  /* ---- 起動時:中断された書きかけを復元 ---- */
  R.recoverDrafts = async function () {
    let rows;
    try { rows = await H.db.allDrafts(); } catch (e) { return 0; }
    if (!rows || !rows.length) return 0;
    const groups = {};
    rows.forEach(r => {
      const g = groups[r.draftId] = groups[r.draftId] || { chunks: [], meta: null, updatedAt: 0 };
      if (r.meta) { g.meta = r.meta; g.updatedAt = r.updatedAt || 0; } else g.chunks.push(r);
    });
    let n = 0;
    for (const id in groups) {
      if (id === draftId) continue;                       // いま録音中のもの
      const g = groups[id];
      if (Date.now() - g.updatedAt < 15000) continue;     // 別タブで録音中かもしれない
      try {
        if (!H.ideas.has(id)) {
          g.chunks.sort((a, b) => a.seq - b.seq);
          const arrs = g.chunks.map(c => new Int16Array(c.pcm));
          const meta = g.meta || {};
          const sr = meta.sampleRate || 48000;
          let len = 0;
          arrs.forEach(a => { len += a.length; });
          if (len / sr >= MIN_SEC) {
            const wav = H.wav.encode(arrs, sr);
            await H.ideas.add(R.makeIdea({
              id, createdAt: meta.createdAt || Date.now(), duration: len / sr, sampleRate: sr,
              size: wav.byteLength, constraints: meta.constraints || null, source: 'recovered'
            }), wav);
            n++;
          }
        }
        await H.db.deleteDraft(id);
      } catch (e) { console.warn('復元に失敗', e); }
    }
    return n;
  };

  /* ---- アプリが裏に回ったとき ---- */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || R.state !== 'recording') return;
    flushDraft();
    // iPhoneは裏に回るとマイクが止まるので、その場で保存する。Macは録音を続ける。
    if (U.isIOS) R.stop('hidden');
  });
  window.addEventListener('pagehide', () => { if (R.state === 'recording') flushDraft(); });

  H.recorder = R;
})(window.H);
