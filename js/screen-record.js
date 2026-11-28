/*
 * screen-record.js — 「録音」画面
 *   大きな録音ボタン、録音中の表示(時間・音量メーター)、いまの縛り、直前のアイデア
 */
window.H = window.H || {};
H.screens = H.screens || {};

(function (H) {
  'use strict';
  const U = H.util, R = H.recorder, G = H.gacha, P = H.player;
  const SEGS = 24;
  const S = {};
  let root, btn, btnDot, btnLabel, lcdStatus, lcdTime, segs = [], msgEl, titleText, consWin, lastWin, noteEl;
  let peak = 0, shown = 0, raf = null, lastTitleSec = -1;
  let lastRefs = null;

  S.init = function (el) {
    root = el;
    build();
    R.on('state', onState);
    R.on('level', p => { if (p > peak) peak = p; });
    R.on('saved', onSaved);
    R.on('error', onError);
    R.on('tooShort', () => U.toast('短すぎたので保存しませんでした'));
    G.onChange(renderCons);
    H.ideas.onChange(renderLast);
    P.onChange(updateLastPlay);
    renderCons();
    renderLast();
    onState(R.state);
  };
  S.toggle = onTap;

  function build() {
    // iPhoneのSafariで開いているときの注意書き
    noteEl = U.el('div', { class: 'note-banner', hidden: true });
    root.appendChild(noteEl);

    titleText = U.el('span', { class: 'win-title-text' }, '鼻歌.exe');
    const help = U.el('button', {
      class: 'ctl', type: 'button', 'aria-label': '使い方',
      on: { click: () => H.app.showHelp() }
    }, '?');
    const title = U.el('div', { class: 'win-title' }, H.icon('note', 'title-icon'), titleText, help);

    lcdStatus = U.el('span', { class: 'lcd-status' }, 'STANDBY');
    lcdTime = U.el('span', { class: 'lcd-time' }, '00:00.0');
    const meter = U.el('div', { class: 'meter', 'aria-hidden': 'true' });
    for (let i = 0; i < SEGS; i++) { const s = U.el('i'); meter.appendChild(s); segs.push(s); }
    const lcd = U.el('div', { class: 'lcd' }, U.el('div', { class: 'lcd-row' }, lcdStatus, lcdTime), meter);

    btnDot = U.el('span', { class: 'rec-dot' }, H.icon('recBig'));
    btnLabel = U.el('span', { class: 'rec-label' }, '録音');
    btn = U.el('button', { class: 'rec-btn', type: 'button', 'aria-label': '録音を開始', on: { click: onTap } }, btnDot, btnLabel);

    msgEl = U.el('p', { class: 'rec-msg', 'aria-live': 'polite' }, '');
    const hint = U.isTouch ? null : U.el('p', { class: 'rec-hint' },
      U.el('kbd', null, 'R'), ' か ', U.el('kbd', null, 'スペース'), ' でも 録音/停止');

    const win = U.el('section', { class: 'win rec-win' }, title,
      U.el('div', { class: 'win-body rec-body' }, lcd, U.el('div', { class: 'rec-area' }, btn), msgEl, hint));
    consWin = U.el('section', { class: 'win sub-win cons-win', hidden: true });
    lastWin = U.el('section', { class: 'win sub-win last-win', hidden: true });
    root.appendChild(win);
    root.appendChild(consWin);
    root.appendChild(lastWin);
  }

  S.showNote = function (content) {
    U.clear(noteEl);
    if (!content) { noteEl.hidden = true; return; }
    noteEl.appendChild(U.el('div', { class: 'note-text' }, content));
    noteEl.appendChild(U.el('button', {
      class: 'ctl', type: 'button', 'aria-label': '閉じる',
      on: { click: () => { noteEl.hidden = true; U.lsSet('hanauta.noteClosed', Date.now()); } }
    }, H.icon('close')));
    noteEl.hidden = false;
  };

  function onTap() {
    if (R.state === 'stopping') return;
    if (R.state === 'idle') {
      const prob = R.problem();
      if (prob) { showProblem(prob); return; }
      P.stop();
      R.start({ constraints: G.snapshot() });
    } else {
      R.stop('user');
    }
  }

  const LABEL = { idle: '録音', starting: '準備中…', recording: '停止', stopping: '保存中…' };
  const LCD = { idle: 'STANDBY', starting: 'MIC ON…', recording: '● REC', stopping: 'SAVING…' };
  function onState(st) {
    const rec = st === 'recording';
    document.body.classList.toggle('is-recording', rec);
    btn.classList.toggle('is-rec', rec);
    btn.classList.toggle('is-busy', st === 'starting' || st === 'stopping');
    btnLabel.textContent = LABEL[st];
    btn.setAttribute('aria-label', rec ? '録音を停止して保存' : st === 'starting' ? '準備をやめる' : '録音を開始');
    U.clear(btnDot).appendChild(H.icon(rec ? 'stop' : 'recBig'));
    lcdStatus.textContent = LCD[st];
    lcdStatus.classList.toggle('blink', rec);
    titleText.textContent = rec ? '録音中 - 鼻歌.exe' : '鼻歌.exe';
    msgEl.textContent =
      st === 'starting' ? 'マイクを準備しています。許可を求められたら「許可」を押してください' :
      rec ? 'もう一度押すと停止して保存します' : '';
    if (rec) {
      lastTitleSec = -1;
      if (!raf) raf = requestAnimationFrame(loop);
    } else {
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      peak = 0; shown = 0;
      segs.forEach(s => { s.className = ''; });
      if (st === 'idle') lcdTime.textContent = '00:00.0';
      document.title = '鼻歌.exe';
    }
  }

  function loop() {
    const sec = R.elapsed();
    lcdTime.textContent = U.fmtLcd(sec);
    const db = peak > 0 ? 20 * Math.log10(peak) : -100;
    const lit = Math.max(0, Math.min(SEGS, Math.round((db + 50) / 50 * SEGS)));
    shown = Math.max(lit, shown - 0.5);
    peak = 0;
    for (let i = 0; i < SEGS; i++) {
      const c = i < shown ? (i >= SEGS - 2 ? 'hot' : i >= SEGS - 7 ? 'warm' : 'on') : '';
      if (segs[i].className !== c) segs[i].className = c;
    }
    const whole = Math.floor(sec);
    if (whole !== lastTitleSec) { lastTitleSec = whole; document.title = '● 録音中 ' + U.fmtDur(sec) + ' — 鼻歌.exe'; }
    raf = requestAnimationFrame(loop);
  }

  const REASON = {
    interrupted: '録音が中断されたので、そこまでを保存しました',
    hidden: 'アプリが裏に回ったので、そこまでを保存しました',
    ended: 'マイクが切れたので、そこまでを保存しました',
    max: '20分に達したので自動で保存しました'
  };
  function onSaved(d) {
    if (REASON[d.reason]) U.toast(REASON[d.reason], 4500);
    H.requestPersist();
    H.screens.list.openEditor(d.idea.id, { fresh: true });
  }

  function onError(e) {
    console.error(e);
    const name = e && e.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      U.alert({ title: 'マイクが許可されていません', body: permissionHelp() });
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      U.alert({ title: 'マイクが見つかりません', message: 'マイクが接続されているか確認してください。' });
    } else if (name === 'NoDataError') {
      U.alert({ title: 'マイクの音が届きませんでした', message: '録音を始めましたが、マイクから音が届きませんでした。もう一度録音ボタンを押してみてください。続く場合は、アプリを閉じて開き直してください。' });
    } else if (name === 'WorkletError') {
      U.alert({ title: '録音の準備に失敗しました', message: 'このブラウザでは録音の部品を読み込めませんでした。最新のSafariかGoogle Chromeで開いてください。(' + e.message + ')' });
    } else if (name === 'NotReadableError' || name === 'AbortError') {
      U.alert({ title: 'マイクを使えませんでした', message: '他のアプリがマイクを使っているかもしれません。少し待ってからもう一度試してください。' });
    } else if (name === 'QuotaExceededError') {
      U.alert({ title: '保存容量が足りません', message: '端末の空き容量が足りず保存できませんでした。いらない録音を削除してから試してください。録音中の音は「書きかけ」として残っているので、次回起動時に復元を試みます。' });
    } else {
      U.alert({ title: '録音でエラーが起きました', message: String((e && (e.message || e.name)) || e) });
    }
  }

  function permissionHelp() {
    const li = t => U.el('li', null, t);
    let steps;
    if (U.isIOS) {
      steps = [li('アプリを一度閉じて開き直し、録音ボタン → 「許可」を選ぶ'),
        li('それでも出ない場合:iPhoneの「設定」→「アプリ」→「Safari」→「マイク」を「確認」か「許可」にする')];
    } else if (/Chrome\//.test(navigator.userAgent)) {
      steps = [li('アドレスバーの左端にあるアイコン(︙や鍵のマーク)をクリック'),
        li('「マイク」を「許可」にして、ページを再読み込み')];
    } else {
      steps = [li('Safariのメニュー「Safari」→「設定」→「Webサイト」→「マイク」'),
        li('このページを「許可」にして、ページを再読み込み')];
    }
    return U.el('div', null, U.el('p', { class: 'msg' }, 'マイクの使用が許可されていないため録音できません。'), U.el('ol', { class: 'steps' }, steps));
  }

  function showProblem(prob) {
    let msg;
    if (location.protocol === 'file:') {
      msg = 'ファイルを直接開いた状態では、このブラウザはマイクを使わせてくれません。Google Chromeで開くか、ネットに公開した版(段階2)を使ってください。';
    } else if (prob === 'noworklet') {
      msg = 'このブラウザは録音機能に対応していません。最新のSafariかGoogle Chromeで開いてください。';
    } else {
      msg = 'この開き方ではマイクが使えません(https:// で始まるアドレスで開く必要があります)。';
    }
    U.alert({ title: '録音できません', message: msg });
  }

  /* ---- いまの縛り ---- */
  function renderCons() {
    U.clear(consWin);
    if (!G.lines.length) { consWin.hidden = true; return; }
    consWin.hidden = false;
    consWin.classList.toggle('is-off', !G.link);
    consWin.appendChild(U.el('div', { class: 'win-title small' }, H.icon('dice', 'title-icon'),
      U.el('span', { class: 'win-title-text' }, 'いまの縛り(' + G.levelDef().name + ')')));
    const list = U.el('ul', { class: 'cons-list' });
    G.lines.forEach(l => list.appendChild(U.el('li', { class: 'cat-' + l.cat }, U.el('span', { class: 'k' }, l.name), U.el('span', { class: 'v' }, l.text))));
    const linkBtn = U.el('button', {
      class: 'btn sm' + (G.link ? ' is-on' : ''), type: 'button', 'aria-pressed': String(G.link),
      on: { click: () => G.setLink(!G.link) }
    }, G.link ? '録音に紐づける:ON' : '録音に紐づける:OFF');
    const openBtn = U.el('button', { class: 'btn sm', type: 'button', on: { click: () => H.app.go('gacha') } }, 'ガチャを開く');
    consWin.appendChild(U.el('div', { class: 'win-body' }, list, U.el('div', { class: 'row-btns' }, linkBtn, openBtn)));
  }

  /* ---- 直前のアイデア ---- */
  function renderLast() {
    U.clear(lastWin);
    lastRefs = null;
    const idea = H.ideas.list[0];
    if (!idea) { lastWin.hidden = true; return; }
    lastWin.hidden = false;
    const play = U.el('button', { class: 'btn icon play-btn', type: 'button', 'aria-label': '再生', on: { click: () => P.toggle(idea.id) } }, H.icon('play'));
    const prog = U.el('div', { class: 'prog' }, U.el('i'));
    const info = U.el('div', { class: 'last-info' },
      U.el('div', { class: 'idea-meta' }, U.el('span', null, U.fmtShort(idea.createdAt)), U.el('span', { class: 'idea-dur' }, U.fmtDur(idea.duration))),
      U.el('div', { class: 'idea-memo' + (idea.memo ? '' : ' is-empty') }, idea.memo || '(メモなし)'),
      prog);
    const edit = U.el('button', { class: 'btn sm', type: 'button', on: { click: () => H.screens.list.openEditor(idea.id) } }, H.icon('pencil'), 'メモ');
    lastWin.appendChild(U.el('div', { class: 'win-title small' }, H.icon('list', 'title-icon'), U.el('span', { class: 'win-title-text' }, '直前のアイデア')));
    lastWin.appendChild(U.el('div', { class: 'win-body last-body' }, play, info, edit));
    lastRefs = { id: idea.id, play, prog, playing: null };
    updateLastPlay();
  }
  function updateLastPlay() {
    if (!lastRefs) return;
    const playing = P.isPlaying(lastRefs.id);
    if (playing !== lastRefs.playing) {
      lastRefs.playing = playing;
      U.clear(lastRefs.play).appendChild(H.icon(playing ? 'pause' : 'play'));
      lastRefs.play.setAttribute('aria-label', playing ? '一時停止' : '再生');
    }
    const active = P.id === lastRefs.id;
    lastRefs.prog.classList.toggle('is-on', active);
    lastRefs.prog.firstChild.style.width = active ? (P.progress() * 100).toFixed(1) + '%' : '0';
  }

  H.screens.record = S;
})(window.H);
