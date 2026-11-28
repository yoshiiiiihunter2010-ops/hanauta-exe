/*
 * screen-record.js — 「録音」画面
 *   すぐ録る(ワンタップ録音)/ さかのぼり(待機して、押した瞬間から過去N秒を保存)の2つのモード、
 *   録音中の表示(時間・音量メーター)、いまの縛り、直前のアイデア
 */
window.H = window.H || {};
H.screens = H.screens || {};

(function (H) {
  'use strict';
  const U = H.util, R = H.recorder, G = H.gacha, P = H.player;
  const SEGS = 24;
  const RETRO_CHOICES = [30, 60, 120];
  const S = {};
  let root, win, btn, btnDot, btnLabel, lcdStatus, lcdTime, lcdSub, segs = [], msgEl, titleText, consWin, lastWin, noteEl;
  let modeBtns = {}, retroRow, retroBtns = {}, standbyRow, wakeEl;
  let mode = 'tap';                                   // 'tap' = すぐ録る / 'retro' = さかのぼり
  let retroSec = U.lsGet('hanauta.retroSec', 60);
  if (RETRO_CHOICES.indexOf(retroSec) < 0) retroSec = 60;
  let peak = 0, shown = 0, raf = null, lastTitle = '';
  let lastRefs = null, pendingResume = null;

  S.init = function (el) {
    root = el;
    build();
    R.on('state', onState);
    R.on('level', p => { if (p > peak) peak = p; });
    R.on('saved', onSaved);
    R.on('error', onError);
    R.on('tooShort', () => U.toast('短すぎたので保存しませんでした'));
    R.on('standbyEnd', onStandbyEnd);
    H.wake.onChange(renderWake);
    G.onChange(renderCons);
    H.ideas.onChange(renderLast);
    P.onChange(updateLastPlay);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && pendingResume) showResume();
    });
    renderCons();
    renderLast();
    setMode('tap');
  };
  S.toggle = onTap;
  S.mode = () => mode;

  function build() {
    // iPhoneのSafariで開いているときの注意書き
    noteEl = U.el('div', { class: 'note-banner', hidden: true });
    root.appendChild(noteEl);

    titleText = U.el('span', { class: 'win-title-text' }, U.exe('鼻歌.exe'));
    const help = U.el('button', {
      class: 'ctl', type: 'button', 'aria-label': '使い方',
      on: { click: () => H.app.showHelp() }
    }, '?');
    const title = U.el('div', { class: 'win-title' }, H.icon('note', 'title-icon'), titleText, help);

    // モード切り替え
    const seg = U.el('div', { class: 'seg mode-seg', role: 'radiogroup', 'aria-label': '録音のモード' });
    [['tap', 'すぐ録る'], ['retro', 'さかのぼり']].forEach(([id, label]) => {
      const b = U.el('button', { class: 'seg-btn', type: 'button', role: 'radio', on: { click: () => setMode(id) } }, label);
      modeBtns[id] = b;
      seg.appendChild(b);
    });

    lcdStatus = U.el('span', { class: 'lcd-status' }, 'READY');
    lcdTime = U.el('span', { class: 'lcd-time' }, '00:00.0');
    lcdSub = U.el('div', { class: 'lcd-sub' }, '');
    const meter = U.el('div', { class: 'meter', 'aria-hidden': 'true' });
    for (let i = 0; i < SEGS; i++) { const s = U.el('i'); meter.appendChild(s); segs.push(s); }
    const lcd = U.el('div', { class: 'lcd' }, U.el('div', { class: 'lcd-row' }, lcdStatus, lcdTime), lcdSub, meter);

    // さかのぼる長さ
    retroRow = U.el('div', { class: 'retro-row' }, U.el('span', { class: 'retro-lbl' }, 'さかのぼる長さ'));
    RETRO_CHOICES.forEach(sec => {
      const b = U.el('button', {
        class: 'chip', type: 'button', 'aria-pressed': 'false',
        on: { click: () => setRetro(sec) }
      }, sec + '秒');
      retroBtns[sec] = b;
      retroRow.appendChild(b);
    });

    btnDot = U.el('span', { class: 'rec-dot' }, H.icon('recBig'));
    btnLabel = U.el('span', { class: 'rec-label' }, '録音');
    btn = U.el('button', { class: 'rec-btn', type: 'button', 'aria-label': '録音を開始', on: { click: onTap } }, btnDot, btnLabel);

    standbyRow = U.el('div', { class: 'standby-row', hidden: true },
      U.el('button', { class: 'btn sm', type: 'button', on: { click: () => R.stopStandby('user') } }, H.icon('close'), '待機をやめる(マイクOFF)'));
    msgEl = U.el('p', { class: 'rec-msg', 'aria-live': 'polite' }, '');
    wakeEl = U.el('p', { class: 'wake-note', hidden: true });
    const hint = U.isTouch ? null : U.el('p', { class: 'rec-hint' },
      U.el('kbd', null, 'R'), ' か ', U.el('kbd', null, 'スペース'), ' でも 操作できます');

    win = U.el('section', { class: 'win rec-win' }, title,
      U.el('div', { class: 'win-body rec-body' }, seg, lcd, retroRow,
        U.el('div', { class: 'rec-area' }, btn), standbyRow, msgEl, wakeEl, hint));
    consWin = U.el('section', { class: 'win sub-win cons-win', hidden: true });
    lastWin = U.el('section', { class: 'win sub-win last-win', hidden: true });
    root.appendChild(win);
    root.appendChild(consWin);
    root.appendChild(lastWin);
  }

  // お知らせの帯(バックアップの案内など)。key ごとに1つ
  const banners = {};
  S.showBanner = function (key, content, actions) {
    S.hideBanner(key);
    const acts = (actions || []).map(a => U.el('button', {
      class: 'btn sm ' + (a.class || ''), type: 'button',
      on: { click: () => { S.hideBanner(key); if (a.onClick) a.onClick(); } }
    }, a.label));
    const el = U.el('div', { class: 'note-banner' }, U.el('div', { class: 'note-text' }, content,
      acts.length ? U.el('div', { class: 'note-actions' }, acts) : null));
    root.insertBefore(el, consWin); // 録音ボタンを押し下げないよう、録音の窓の下に出す
    banners[key] = el;
  };
  S.hideBanner = function (key) {
    if (banners[key]) { banners[key].remove(); delete banners[key]; }
  };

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

  function setMode(m) {
    if (R.state !== 'idle') return; // マイクが動いている間は切り替えない
    mode = m;
    for (const id in modeBtns) {
      modeBtns[id].classList.toggle('is-on', id === mode);
      modeBtns[id].setAttribute('aria-checked', String(id === mode));
    }
    setRetro(retroSec);
  }
  function setRetro(sec) {
    retroSec = sec;
    U.lsSet('hanauta.retroSec', sec);
    for (const k in retroBtns) {
      const on = Number(k) === sec;
      retroBtns[k].classList.toggle('is-on', on);
      retroBtns[k].setAttribute('aria-pressed', String(on));
    }
    onState(R.state);
  }

  function onTap() {
    const st = R.state;
    if (st === 'stopping') return;
    if (st === 'starting') { R.cancel(); return; }
    if (st === 'recording') { R.stop('user'); return; }
    if (st === 'standby') { R.grab(retroSec, { constraints: G.snapshot() }); return; }
    const prob = R.problem();
    if (prob) { showProblem(prob); return; }
    P.stop();
    if (mode === 'retro') R.startStandby();
    else R.start({ constraints: G.snapshot() });
  }

  function onState(st) {
    const rec = st === 'recording', sb = st === 'standby';
    const micOn = rec || sb || (st === 'stopping' && R.standby);
    document.body.classList.toggle('is-recording', rec);
    document.body.classList.toggle('is-standby', micOn && !rec);
    win.classList.toggle('is-standby', sb);
    btn.classList.toggle('is-rec', rec);
    btn.classList.toggle('is-grab', sb);
    btn.classList.toggle('is-busy', st === 'starting' || st === 'stopping');
    for (const id in modeBtns) modeBtns[id].disabled = st !== 'idle' && id !== mode;

    let label, icon = 'recBig', aria, lcdS, msg = '';
    if (st === 'starting') {
      label = '準備中…'; aria = '準備をやめる'; lcdS = 'MIC ON…';
      msg = 'マイクを準備しています。許可を求められたら「許可」を押してください';
    } else if (st === 'stopping') {
      label = '保存中…'; icon = 'stop'; aria = '保存中'; lcdS = 'SAVING…';
    } else if (rec) {
      label = '停止'; icon = 'stop'; aria = '録音を停止して保存'; lcdS = '● REC';
      msg = R.standby ? 'さかのぼった音に続けて録音中。押すと保存して待機に戻ります' : 'もう一度押すと停止して保存します';
    } else if (sb) {
      label = '今の、保存!'; aria = '直前の音を保存'; lcdS = '◉ MIC ON';
      msg = '押した瞬間から、過去' + retroSec + '秒ぶんを保存します';
    } else if (mode === 'retro') {
      label = '待機開始'; icon = 'mic'; aria = 'さかのぼり録音の待機を開始'; lcdS = 'MIC OFF';
      msg = '待機中はマイクの音を直前' + retroSec + '秒ぶん覚え続けます(端末の外には出ません)';
    } else {
      label = '録音'; aria = '録音を開始'; lcdS = 'READY';
    }
    btnLabel.textContent = label;
    btn.setAttribute('aria-label', aria);
    U.clear(btnDot).appendChild(H.icon(icon, 'ic-' + icon));
    lcdStatus.textContent = lcdS;
    lcdStatus.classList.toggle('blink', rec);
    lcdStatus.classList.toggle('pulse', sb);
    U.append(U.clear(titleText), U.exe(rec ? '録音中 - 鼻歌.exe' : sb ? '待機中(マイクON) - 鼻歌.exe' : '鼻歌.exe'));
    msgEl.textContent = msg;
    retroRow.hidden = mode !== 'retro' || rec || st === 'stopping';
    standbyRow.hidden = !sb;
    renderWake();
    if (rec || sb) {
      lastTitle = '';
      if (!raf) raf = requestAnimationFrame(loop);
    } else {
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      peak = 0; shown = 0;
      segs.forEach(s => { s.className = ''; });
      if (st === 'idle') { lcdTime.textContent = '00:00.0'; lcdSub.textContent = ''; }
      document.title = '鼻歌.exe';
    }
  }

  function loop() {
    let t;
    if (R.state === 'recording') {
      const sec = R.elapsed(), rp = R.retroPart();
      lcdTime.textContent = U.fmtLcd(sec);
      lcdSub.textContent = rp > 0 ? 'さかのぼり ' + U.fmtDur(rp) + ' + 延長 ' + U.fmtDur(sec - rp) : '';
      t = '● 録音中 ' + U.fmtDur(sec) + ' — 鼻歌.exe';
    } else {
      const b = Math.min(R.bufferedSec(), retroSec);
      lcdTime.textContent = U.fmtLcd(b);
      lcdSub.textContent = '記憶中:直前 ' + U.fmtDur(b) + ' / ' + U.fmtDur(retroSec);
      t = '◉ 待機中 — 鼻歌.exe';
    }
    const db = peak > 0 ? 20 * Math.log10(peak) : -100;
    const lit = Math.max(0, Math.min(SEGS, Math.round((db + 50) / 50 * SEGS)));
    shown = Math.max(lit, shown - 0.5);
    peak = 0;
    for (let i = 0; i < SEGS; i++) {
      const c = i < shown ? (i >= SEGS - 2 ? 'hot' : i >= SEGS - 7 ? 'warm' : 'on') : '';
      if (segs[i].className !== c) segs[i].className = c;
    }
    if (t !== lastTitle) { lastTitle = t; document.title = t; }
    raf = requestAnimationFrame(loop);
  }

  // 画面を消さない設定がうまくいったかの表示
  function renderWake() {
    if (!wakeEl) return;
    const st = R.state, s = H.wake.status;
    const active = st === 'standby' || st === 'recording';
    // Macは画面が消えても録音は止まらないので、注意はiPhoneだけ
    const bad = U.isIOS && (s === 'unsupported' || s === 'failed');
    let text = '';
    if (active && bad) {
      text = 'この端末では画面の自動ロックを止められませんでした。画面が消えると止まるので、設定 → 画面表示と明るさ → 自動ロック を長めにしてください';
    } else if (st === 'standby' && s === 'on') {
      text = '待機中は画面が自動で消えないようにしています';
    }
    wakeEl.textContent = text;
    wakeEl.hidden = !text;
    wakeEl.classList.toggle('warn', bad);
  }

  /* ---- 待機が止まったとき(アプリが裏に回った・電話など) ---- */
  function onStandbyEnd(info) {
    if (info.reason === 'user') return;
    pendingResume = info;
    if (document.visibilityState === 'visible') showResume();
  }
  function showResume() {
    const info = pendingResume;
    pendingResume = null;
    if (!info || R.state !== 'idle') return;
    H.app.go('record');
    setMode('retro');
    const why = { hidden: 'アプリが裏に回った', interrupted: '電話などで音が途切れた', ended: 'マイクが切れた' }[info.reason] || '中断された';
    const useSec = Math.min(R.snapshotSec(), retroSec);
    let cb = null;
    const body = U.el('div', null, U.el('p', { class: 'msg' }, why + 'ため、さかのぼり録音の待機が止まりました。'));
    if (useSec >= R.MIN_SEC) {
      cb = U.el('input', { type: 'checkbox' });
      body.appendChild(U.el('label', { class: 'check' }, cb, U.el('span', null, '止まる前の ' + U.fmtDur(useSec) + ' を保存する')));
    }
    body.appendChild(U.el('p', { class: 'muted' }, '再開すると、マイクがまたONになります。'));
    let handled = false;
    function finish(resume) {
      if (handled) return;
      handled = true;
      // ※ 保存は待機の再開より先に(再開すると残しておいた音が片付けられるため)
      const saving = cb && cb.checked ? R.saveSnapshot(retroSec, { constraints: G.snapshot() }) : (R.dropSnapshot(), null);
      if (resume && R.state === 'idle') R.startStandby();
      if (saving) {
        saving.then(idea => {
          if (!idea) return;
          if (resume) U.toast('止まる前の音を保存しました');
          else H.screens.list.openEditor(idea.id, { fresh: true });
        }).catch(onError);
      }
    }
    U.openDialog({
      title: '待機を再開しますか?',
      body,
      buttons: [
        { label: 'やめておく', onClick: d => { finish(false); d.close('no'); } },
        { label: '待機を再開', class: 'primary', onClick: d => { finish(true); d.close('resume'); } }
      ],
      onClose: () => finish(false)
    });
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
