/*
 * timer.js — 制限時間タイマー(画面上部の帯)
 *   「何時何分に終わるか」を覚えておく方式なので、画面を切り替えても時間はずれません。
 *   ※ iPhoneでアプリを閉じている間は音が鳴りません(OSの制限)。戻ったときに表示します。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;
  const KEY = 'hanauta.timer';
  const T = { st: U.lsGet(KEY, null) };
  let bar = null, tick = null, beepCtx = null;

  function save() { U.lsSet(KEY, T.st); }
  T.remaining = function () {
    if (!T.st) return 0;
    return T.st.paused ? T.st.remaining : Math.max(0, T.st.endAt - Date.now());
  };

  T.start = function (minutes, label) {
    ensureBeep();
    const ms = minutes * 60 * 1000;
    T.st = { label: label || (minutes + '分'), total: ms, endAt: Date.now() + ms, paused: false, remaining: ms };
    save(); render(); run();
    U.toast('⏱ ' + minutes + '分タイマーを開始しました');
  };
  T.pause = function () {
    if (!T.st || T.st.paused) return;
    T.st.remaining = T.remaining(); T.st.paused = true; save(); render();
  };
  T.resume = function () {
    if (!T.st || !T.st.paused) return;
    ensureBeep();
    T.st.endAt = Date.now() + T.st.remaining; T.st.paused = false; save(); render(); run();
  };
  T.stop = function () { T.st = null; save(); clearInterval(tick); tick = null; render(); };

  function run() {
    clearInterval(tick);
    tick = setInterval(() => {
      if (!T.st || T.st.paused) return;
      if (T.remaining() <= 0) finish(); else update();
    }, 250);
  }

  function finish() {
    const label = T.st ? T.st.label : '';
    T.stop();
    beep();
    document.body.classList.add('flash');
    setTimeout(() => document.body.classList.remove('flash'), 1600);
    U.alert({ title: '⏱ 時間です!', message: '制限時間(' + label + ')が終わりました。おつかれさま!' });
  }

  function ensureBeep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!beepCtx) beepCtx = new AC();
      if (beepCtx.state !== 'running') beepCtx.resume().catch(() => {});
    } catch (e) { /* noop */ }
  }
  // ピピピッ という電子音
  function beep() {
    if (!beepCtx) return;
    try {
      if (beepCtx.state !== 'running') beepCtx.resume().catch(() => {});
      const t0 = beepCtx.currentTime + 0.05;
      for (let i = 0; i < 6; i++) {
        const o = beepCtx.createOscillator(), g = beepCtx.createGain();
        o.type = 'square';
        o.frequency.value = i % 2 ? 1320 : 1760;
        const t = t0 + i * 0.16 + (i >= 3 ? 0.25 : 0);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
        o.connect(g); g.connect(beepCtx.destination);
        o.start(t); o.stop(t + 0.14);
      }
    } catch (e) { /* noop */ }
  }

  function fmt(ms) {
    const s = Math.ceil(ms / 1000);
    return U.pad(Math.floor(s / 60)) + ':' + U.pad(s % 60);
  }

  function update() {
    if (!bar || !T.st) return;
    const rem = T.remaining();
    bar.querySelector('.tb-time').textContent = fmt(rem);
    bar.querySelector('.tb-fill').style.width = (100 * (1 - rem / T.st.total)).toFixed(2) + '%';
  }

  function render() {
    bar = document.getElementById('timerbar');
    if (!bar) return;
    U.clear(bar);
    if (!T.st) { bar.hidden = true; return; }
    bar.hidden = false;
    const p = T.st.paused;
    bar.appendChild(U.el('div', { class: 'tb-fill' }));
    bar.appendChild(U.el('div', { class: 'tb-row' },
      H.icon('timer'),
      U.el('span', { class: 'tb-label' }, '制限時間 ' + T.st.label),
      U.el('span', { class: 'tb-time' + (p ? ' is-paused' : '') }, ''),
      U.el('button', { class: 'btn sm', type: 'button', on: { click: () => (p ? T.resume() : T.pause()) } },
        H.icon(p ? 'play' : 'pause'), p ? '再開' : '一時停止'),
      U.el('button', {
        class: 'btn sm icon-only', type: 'button', 'aria-label': 'タイマーを止める',
        on: { click: async () => { if (await U.confirm({ message: 'タイマーを止めますか?', ok: '止める' })) T.stop(); } }
      }, H.icon('close'))
    ));
    update();
  }

  T.init = function () {
    render();
    if (T.st && !T.st.paused) {
      if (T.remaining() <= 0) {
        const label = T.st.label;
        T.stop();
        U.alert({ title: '⏱ 時間切れ', message: 'アプリを閉じている間に、制限時間(' + label + ')が終わっていました。' });
      } else run();
    }
  };

  H.timer = T;
})(window.H);
