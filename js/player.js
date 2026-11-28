/*
 * player.js — 録音の再生係
 *   アプリ全体で再生プレーヤーは1台だけ。どこかで再生すると、前の再生は止まります。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;
  const a = new Audio();
  a.preload = 'auto';
  let silentURL = null, unlocked = false;

  const P = { id: null, audio: a };
  const handlers = [];
  P.onChange = fn => { handlers.push(fn); return () => { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); }; };
  function emit() { handlers.forEach(fn => { try { fn(P); } catch (e) { console.error(e); } }); }

  // iPhoneは「タップした瞬間」にしか再生を始められないため、最初のタップで無音を鳴らして解錠しておく
  function unlock() {
    if (unlocked) return;
    unlocked = true;
    try {
      silentURL = silentURL || H.wav.silentBlobURL();
      a.src = silentURL;
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* noop */ }
  }

  P.unlock = unlock;
  P.isPlaying = id => P.id === id && !a.paused;
  P.progress = () => (a.duration && isFinite(a.duration) ? a.currentTime / a.duration : 0);
  P.current = () => a.currentTime || 0;

  // ボタンから呼ぶ(タップの瞬間に呼ばれる前提)
  P.toggle = function (id) {
    if (P.id === id) {
      if (a.paused) { const p = a.play(); if (p && p.catch) p.catch(() => {}); } else a.pause();
      emit();
      return;
    }
    unlock();
    P.play(id);
  };

  P.play = async function (id) {
    P.stop(true);
    P.id = id;
    emit();
    let buf;
    try { buf = await H.db.getAudio(id); } catch (e) { buf = null; }
    if (P.id !== id) return;
    if (!buf) { P.id = null; emit(); U.toast('音声データが見つかりません'); return; }
    P.url = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    a.src = P.url;
    try { await a.play(); } catch (e) {
      U.toast('再生できませんでした。もう一度タップしてください');
    }
    const idea = H.ideas.get(id);
    if (idea) {
      idea.playCount = (idea.playCount || 0) + 1;
      idea.lastPlayedAt = Date.now();
      H.ideas.update(idea, { silent: true }).catch(() => {});
    }
    emit();
  };

  P.stop = function (silent) {
    try { a.pause(); } catch (e) { /* noop */ }
    if (P.url) { URL.revokeObjectURL(P.url); P.url = null; }
    a.removeAttribute('src');
    P.id = null;
    if (!silent) emit();
  };

  P.seek = function (frac) {
    if (a.duration && isFinite(a.duration)) { a.currentTime = Math.max(0, Math.min(1, frac)) * a.duration; emit(); }
  };

  a.addEventListener('timeupdate', emit);
  a.addEventListener('play', emit);
  a.addEventListener('pause', emit);
  a.addEventListener('ended', () => P.stop());

  // 削除されたら止める
  H.ideas.onChange((kind, id) => { if (kind === 'remove' && id === P.id) P.stop(); });

  H.player = P;
})(window.H);
