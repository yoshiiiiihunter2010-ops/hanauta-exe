/*
 * recorder.js — 録音エンジン(ワンタップ録音 と さかのぼり録音)
 *
 *   しくみ(例え話):
 *     マイクの音は「ベルトコンベアで次々流れてくる小さな箱」です。
 *     AudioWorklet という係が箱を受け取って、まとめて本部(この画面)に送ります。
 *
 *     ・ワンタップ録音:本部は箱を順番に並べて保管し、3秒ごとに保存庫へ「書きかけ」として写しを入れます。
 *       停止を押すと全部をつなげてWAVファイルにし、一覧に保存します。
 *     ・さかのぼり録音(待機中):本部は箱を「長さが決まった回転棚」(リングバッファ)に並べ、
 *       いっぱいになったら古い箱から捨てていきます。「今の、保存!」を押すと、棚の最後のN秒ぶんを
 *       取り出して、そのまま普通の録音に切り替えます(=過去N秒 + 延長ぶん が1つの録音になる)。
 *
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
  const RING_MAX_SEC = 120;       // さかのぼりで覚えておく最大の長さ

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

  /* ---- 状態 ----
   *   state: idle(マイクOFF)/ starting(マイク準備中)/ standby(さかのぼり待機中)
   *          / recording(録音中)/ stopping(保存中)
   *   R.standby: さかのぼり待機の最中か(延長録音中も true。停止すると待機に戻る)
   */
  const R = { state: 'idle', standby: false, MAX_SEC, MIN_SEC, RING_MAX_SEC };
  let ctx = null, stream = null, src = null, node = null, rate = 48000;
  let sink = null;                  // 届いた音の行き先:'ring'(回転棚)/ 'rec'(録音)/ null
  let ring = [], ringLen = 0;       // 回転棚
  let chunks = [], total = 0, retroLen = 0;
  let draftId = null, seq = 0, flushedIdx = 0, startedAt = 0, constraints = null;
  let flushTimer = null, dogTimer = null, lastData = 0, gotData = false, cancelReq = false;
  let flushChain = Promise.resolve();
  let flushResolve = null;
  let snapshot = null;              // 待機が中断されたときに残しておく、直前の音

  const handlers = {};
  R.on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); };
  function emit(ev, d) { (handlers[ev] || []).forEach(fn => { try { fn(d); } catch (e) { console.error(e); } }); }
  function setState(s) {
    R.state = s;
    if (s === 'idle') H.wake.release();
    emit('state', s);
  }

  R.problem = function () {
    if (!window.isSecureContext) return 'insecure';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return 'nomedia';
    if (!window.AudioWorkletNode) return 'noworklet';
    return null;
  };
  R.elapsed = () => total / rate;
  R.retroPart = () => retroLen / rate;
  R.bufferedSec = () => ringLen / rate;

  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(res => setTimeout(res, ms))]);
  }

  /* ---- マイクを開く/閉じる ---- */
  async function openMic() {
    // ※ 最初の await より前は、ボタンを押した瞬間に実行される(iPhoneで音を扱う許可のため)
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
    lastData = Date.now();
    gotData = false;
    stream.getAudioTracks().forEach(t => t.addEventListener('ended', () => onLost('ended')));
    ctx.onstatechange = () => { if (ctx && ctx.state !== 'running') onLost('interrupted'); };
    dogTimer = setInterval(watchdog, 1000);
  }

  function closeMic() {
    clearInterval(dogTimer); dogTimer = null;
    sink = null;
    try { if (node) { node.port.onmessage = null; node.port.postMessage({ type: 'close' }); node.disconnect(); } } catch (e) { /* noop */ }
    try { if (src) src.disconnect(); } catch (e) { /* noop */ }
    if (stream) stream.getTracks().forEach(t => { try { t.stop(); } catch (e) { /* noop */ } });
    if (ctx) { ctx.onstatechange = null; ctx.close().catch(() => {}); }
    ctx = stream = src = node = null;
  }

  // マイクが途切れた(電話・マイク抜け・音が来ない など)
  function onLost(reason) {
    if (R.state === 'recording') R.stop(reason);
    else if (R.state === 'standby') R.stopStandby(reason);
  }
  function watchdog() {
    if ((R.state === 'recording' || R.state === 'standby') && Date.now() - lastData > WATCHDOG_MS) onLost('interrupted');
  }

  function onPort(e) {
    const m = e.data || {};
    if (m.type === 'pcm') {
      lastData = Date.now();
      gotData = true;
      emit('level', m.peak);
      if (!sink) return;
      const i16 = H.wav.floatToInt16(m.pcm);
      if (sink === 'ring') pushRing(i16);
      else {
        chunks.push(i16);
        total += i16.length;
        if (R.state === 'recording' && total / rate >= MAX_SEC) R.stop('max');
      }
    } else if (m.type === 'flushed') {
      if (flushResolve) { flushResolve(); flushResolve = null; }
    }
  }

  /* ---- 回転棚(リングバッファ) ---- */
  function pushRing(i16) {
    ring.push(i16);
    ringLen += i16.length;
    const cap = RING_MAX_SEC * rate;
    while (ring.length > 1 && ringLen - ring[0].length >= cap) {
      ringLen -= ring[0].length;
      ring.shift();
    }
  }
  function clearRing() { ring = []; ringLen = 0; }
  // 箱の列から、最後の sec 秒ぶんを取り出す
  function lastOf(list, len, sr, sec) {
    const want = Math.min(len, Math.round(sec * sr));
    const out = [];
    let got = 0;
    for (let i = list.length - 1; i >= 0 && got < want; i--) {
      const c = list[i], need = want - got;
      if (c.length <= need) { out.unshift(c); got += c.length; } else { out.unshift(c.subarray(c.length - need)); got += need; }
    }
    return out;
  }

  /* ---- 録音の開始(共通) ---- */
  function beginRec(initial, opts) {
    chunks = initial.slice();
    total = 0;
    chunks.forEach(c => { total += c.length; });
    retroLen = total;
    seq = 0; flushedIdx = 0;
    draftId = U.uuid();
    startedAt = Date.now() - Math.round(total / rate * 1000);
    constraints = (opts && opts.constraints) || null;
    flushChain = Promise.resolve();
    sink = 'rec';
    flushTimer = setInterval(flushDraft, FLUSH_MS);
    setState('recording');
    if (total) flushDraft(); // さかのぼった音は、すぐ書きかけに入れて守る
  }

  // ワンタップ録音を始める(録音ボタンを押した瞬間に呼ぶ)
  R.start = async function (opts) {
    if (R.state !== 'idle') return;
    cancelReq = false;
    setState('starting');
    H.wake.request();
    try { await openMic(); } catch (e) { return failStart(e); }
    R.standby = false;
    beginRec([], opts);
  };

  // さかのぼり待機を始める
  R.startStandby = async function () {
    if (R.state !== 'idle') return;
    cancelReq = false;
    snapshot = null;
    setState('starting');
    H.wake.request();
    try { await openMic(); } catch (e) { return failStart(e); }
    R.standby = true;
    clearRing();
    sink = 'ring';
    setState('standby');
  };

  function failStart(e) {
    closeMic();
    setState('idle');
    if (!(e && e.message === 'cancel')) emit('error', e);
  }
  R.cancel = function () { if (R.state === 'starting') cancelReq = true; };

  // 「今の、保存!」:回転棚の最後の sec 秒 + ここからの延長 を1つの録音にする
  R.grab = function (sec, opts) {
    if (R.state !== 'standby') return;
    const past = lastOf(ring, ringLen, rate, sec);
    clearRing();
    beginRec(past, opts);
  };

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

  /* ---- 録音停止 → 保存 ---- */
  R.stop = async function (reason) {
    reason = reason || 'user';
    if (R.state === 'starting') { cancelReq = true; return; }
    if (R.state !== 'recording') return;
    setState('stopping');
    clearInterval(flushTimer); flushTimer = null;

    // 係の手元に残っている音を受け取る(届かなければ0.4秒であきらめる)
    await new Promise(res => {
      flushResolve = res;
      try { node.port.postMessage({ type: 'flush' }); } catch (e) { res(); }
      setTimeout(res, 400);
    });
    flushResolve = null;

    const myDraft = draftId, myRate = rate, myTotal = total, myStart = startedAt, myCons = constraints;
    const myChunks = chunks, myRetro = retroLen / rate;
    flushDraft();          // 最後の分も書きかけに入れておく(保存中に落ちても大丈夫なように)
    draftId = null;
    chunks = []; total = 0; retroLen = 0;

    // 待機中からの録音なら、待機に戻る(中断の場合は戻らない)
    const back = R.standby && (reason === 'user' || reason === 'max');
    if (back) {
      clearRing();
      sink = 'ring';
    } else {
      closeMic();
      if (R.standby) { R.standby = false; emit('standbyEnd', { reason, snapSec: 0 }); }
    }
    const endState = back ? 'standby' : 'idle';

    const dur = myTotal / myRate;
    try {
      await flushChain;
      if (myTotal === 0 && reason !== 'user') {
        // 一度も音が届かなかった(マイクの起動に失敗した)
        await H.db.deleteDraft(myDraft);
        setState(endState);
        const err = new Error('マイクの音が届きませんでした');
        err.name = 'NoDataError';
        emit('error', err);
        return;
      }
      if (dur < MIN_SEC) {
        await H.db.deleteDraft(myDraft);
        setState(endState);
        emit('tooShort', dur);
        return;
      }
      const wav = H.wav.encode(myChunks, myRate);
      const idea = R.makeIdea({
        id: myDraft, createdAt: myStart, duration: dur, sampleRate: myRate,
        size: wav.byteLength, constraints: myCons,
        source: myRetro > 0 ? 'retro' : 'tap', retroSec: myRetro
      });
      await H.ideas.add(idea, wav);
      await H.db.deleteDraft(myDraft);
      setState(endState);
      emit('saved', { idea, reason });
    } catch (e) {
      // 書きかけは残っているので、次に開いたとき復元を試みる
      setState(endState);
      emit('error', e);
    }
  };

  // さかのぼり待機をやめる。中断(ユーザー操作以外)なら直前の音を snapshot に残す
  R.stopStandby = function (reason) {
    reason = reason || 'user';
    if (R.state === 'starting') { cancelReq = true; return; }
    if (R.state !== 'standby') return;
    const neverGot = !gotData;
    snapshot = (reason !== 'user' && ringLen / rate >= MIN_SEC)
      ? { list: ring.slice(), len: ringLen, rate, at: Date.now() } : null;
    clearRing();
    closeMic();
    R.standby = false;
    setState('idle');
    if (neverGot && reason !== 'user') {
      const err = new Error('マイクの音が届きませんでした');
      err.name = 'NoDataError';
      emit('error', err);
      return;
    }
    emit('standbyEnd', { reason, snapSec: snapshot ? snapshot.len / snapshot.rate : 0 });
  };

  // 中断前に残しておいた音を保存する
  R.snapshotSec = () => (snapshot ? snapshot.len / snapshot.rate : 0);
  R.dropSnapshot = () => { snapshot = null; };
  R.saveSnapshot = async function (sec, opts) {
    const s = snapshot;
    snapshot = null;
    if (!s) return null;
    const list = lastOf(s.list, s.len, s.rate, sec);
    let n = 0;
    list.forEach(c => { n += c.length; });
    const dur = n / s.rate;
    if (dur < MIN_SEC) return null;
    const wav = H.wav.encode(list, s.rate);
    const idea = R.makeIdea({
      createdAt: s.at - Math.round(dur * 1000), duration: dur, sampleRate: s.rate, size: wav.byteLength,
      constraints: (opts && opts.constraints) || null, source: 'retro', retroSec: dur
    });
    await H.ideas.add(idea, wav);
    return idea;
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
    if (document.visibilityState !== 'hidden') return;
    if (R.state === 'recording') {
      flushDraft();
      // iPhoneは裏に回るとマイクが止まるので、その場で保存する。Macは録音を続ける。
      if (U.isIOS) R.stop('hidden');
    } else if (R.state === 'standby' && U.isIOS) {
      R.stopStandby('hidden');
    }
  });
  window.addEventListener('pagehide', () => { if (R.state === 'recording') flushDraft(); });

  H.recorder = R;
})(window.H);

/*
 * 画面を自動で消さない係(Screen Wake Lock)
 *   録音中・待機中だけ、画面が勝手に暗くならないようにお願いする。
 *   ※ iOSのバージョンによっては、ホーム画面のアプリで効かないことがある。
 */
(function (H) {
  'use strict';
  const W = { lock: null, want: false, status: 'off' };
  const fns = [];
  W.onChange = fn => fns.push(fn);
  function set(s) { W.status = s; fns.forEach(fn => { try { fn(s); } catch (e) { /* noop */ } }); }
  W.supported = 'wakeLock' in navigator;

  W.request = function () {
    W.want = true;
    if (!W.supported) { set('unsupported'); return; }
    if (W.lock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(lock => {
      if (!W.want) { lock.release().catch(() => {}); return; }
      W.lock = lock;
      set('on');
      lock.addEventListener('release', () => { W.lock = null; if (W.want) set('paused'); });
    }).catch(() => set('failed'));
  };
  W.release = function () {
    W.want = false;
    if (W.lock) { W.lock.release().catch(() => {}); W.lock = null; }
    set('off');
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && W.want && !W.lock) W.request();
  });
  H.wake = W;
})(window.H);
