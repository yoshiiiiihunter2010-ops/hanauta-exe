/*
 * app.js — アプリ全体の司令塔
 *   起動の手順、タブの切り替え、キーボード操作、スタートメニュー、時計、
 *   新しい版が出たときのお知らせ(更新)を担当します。
 */
window.H = window.H || {};
H.screens = H.screens || {};

(function (H) {
  'use strict';
  const U = H.util;
  const A = { tab: 'record' };
  let updateWorker = null, updateRequested = false, startMenu = null;

  /* ---------- タブ切り替え ---------- */
  A.go = function (tab) {
    A.tab = tab;
    document.querySelectorAll('.screen').forEach(s => { s.hidden = s.dataset.screen !== tab; });
    document.querySelectorAll('[data-tab]').forEach(b => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('is-active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    const scr = H.screens[tab];
    if (scr && scr.onShow) scr.onShow();
    window.scrollTo(0, 0);
  };

  /* ---------- 起動 ---------- */
  async function boot() {
    H.gacha.load();
    let dbOk = true;
    try { await H.db.open(); await H.ideas.load(); } catch (e) {
      dbOk = false;
      console.error(e);
    }
    H.screens.record.init(document.querySelector('[data-screen="record"]'));
    H.screens.gacha.init(document.querySelector('[data-screen="gacha"]'));
    H.screens.list.init(document.querySelector('[data-screen="list"]'));
    H.timer.init();
    setupTabs();
    setupKeys();
    setupClock();
    document.getElementById('start-btn').addEventListener('click', toggleStart);
    setupDesktop();
    setupServiceWorker();
    A.go('record');
    document.body.classList.add('is-ready');

    if (!dbOk) {
      U.alert({ title: '保存機能が使えません', message: 'このブラウザでは録音を保存する場所(IndexedDB)が使えないようです。プライベートブラウズ中の場合は、通常のウィンドウで開いてください。' });
      return;
    }
    const n = await H.recorder.recoverDrafts();
    if (n) U.toast('中断されていた録音を ' + n + ' 件 復元しました', 5000);
    H.transfer.checkReminder();

    // iPhoneのSafariで直接開いているときは、ホーム画面への追加をすすめる
    if (U.isIOS && !U.isStandalone && !U.lsGet('hanauta.noteClosed', 0)) {
      H.screens.record.showNote(['Safariで開いています。共有ボタン → 「ホーム画面に追加」でアプリとして使えます。',
        U.el('br'), '※ Safariとホーム画面のアプリは保存場所が別々です。録音はホーム画面のアプリで。']);
    }
  }

  function setupTabs() {
    document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { closeStart(); A.go(b.dataset.tab); }));
  }

  /* ---------- キーボード(Mac) ---------- */
  function setupKeys() {
    let spaceHandled = false;
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (startMenu) { closeStart(); e.preventDefault(); return; }
        if (U.dialogOpen()) { U.closeTopDialog(); e.preventDefault(); return; }
      }
      if (U.dialogOpen() || U.isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const isR = e.code === 'KeyR';
      const isSpace = e.code === 'Space' && A.tab === 'record';
      if (!isR && !isSpace) return;
      e.preventDefault();
      if (e.repeat) return;
      spaceHandled = isSpace;
      // ボタンにフォーカスがあるとスペースで二重に押されるので外しておく
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') document.activeElement.blur();
      closeStart();
      if (A.tab !== 'record') A.go('record');
      H.screens.record.toggle();
    });
    document.addEventListener('keyup', e => {
      if (e.code === 'Space' && spaceHandled) { e.preventDefault(); spaceHandled = false; }
    });
    // 録音中にタブを閉じようとしたら確認する(Mac)
    window.addEventListener('beforeunload', e => {
      if (H.recorder.state === 'recording') { e.preventDefault(); e.returnValue = ''; }
    });
  }

  /* ---------- 広い画面(Mac)のデスクトップアイコン ---------- */
  function setupDesktop() {
    const nav = U.el('nav', { id: 'desktop-icons', 'aria-label': 'デスクトップ' });
    [['note', '鼻歌.exe', () => A.go('record')], ['dice', '縛りガチャ.exe', () => A.go('gacha')],
      ['list', 'アイデア一覧.exe', () => A.go('list')], ['pencil', '縛りエディタ.exe', () => H.editor.open()],
      ['search', '読んでね.txt', () => A.showHelp()]].forEach(([icon, label, fn]) => {
      nav.appendChild(U.el('button', { class: 'dt-icon', type: 'button', on: { click: fn } },
        U.el('span', { class: 'dt-pic' }, H.icon(icon)), U.el('span', { class: 'dt-label' }, U.exe(label))));
    });
    document.body.appendChild(nav);
  }

  /* ---------- タスクバーの時計 ---------- */
  function setupClock() {
    const el = document.getElementById('clock');
    const upd = () => { const d = new Date(); el.textContent = U.pad(d.getHours()) + ':' + U.pad(d.getMinutes()); };
    upd();
    setInterval(upd, 10000);
  }

  /* ---------- スタートメニュー ---------- */
  function toggleStart(e) {
    if (e) e.stopPropagation();
    if (startMenu) { closeStart(); return; }
    const item = (icon, label, fn, note) => U.el('button', {
      class: 'sm-item', type: 'button', disabled: !fn, role: 'menuitem',
      on: { click: () => { closeStart(); if (fn) fn(); } }
    }, icon ? H.icon(icon) : U.el('span', { class: 'px-icon' }), U.el('span', null, label), note ? U.el('small', null, note) : null);
    startMenu = U.el('div', { class: 'start-menu win', role: 'menu' },
      U.el('div', { class: 'sm-side', 'aria-hidden': 'true' }, U.el('span', null, '鼻歌', U.el('b', null, U.el('i', { class: 'exe-dot' }, '.'), 'exe'))),
      U.el('div', { class: 'sm-items' },
        item('note', '鼻歌.exe について', showAbout),
        item('list', '使い方', A.showHelp),
        U.el('hr'),
        item('list', '書き出し・読み込み', () => H.transfer.openMenu()),
        item('pencil', '縛りの候補・単語リストを編集', () => H.editor.open()),
        U.el('hr'),
        item('note', '起動画面:' + (H.boot.enabled() ? 'ON' : 'OFF'), toggleBoot),
        item('dice', '更新を確認 / 再読み込み', checkUpdate)));
    document.body.appendChild(startMenu);
    document.getElementById('start-btn').classList.add('is-active');
    setTimeout(() => document.addEventListener('click', outside), 0);
  }
  function outside(e) { if (startMenu && !startMenu.contains(e.target)) closeStart(); }
  function closeStart() {
    if (!startMenu) return;
    startMenu.remove();
    startMenu = null;
    document.getElementById('start-btn').classList.remove('is-active');
    document.removeEventListener('click', outside);
  }

  function toggleBoot() {
    const on = !H.boot.enabled();
    H.boot.setEnabled(on);
    if (on) H.boot.run(true); // ONにしたら、試しに一度流す
    else U.toast('起動画面をOFFにしました(次から出ません)');
  }

  async function showAbout() {
    const ver = await getVersion();
    const s = await H.storageInfo();
    U.alert({
      title: '鼻歌.exe について',
      body: U.el('div', { class: 'about' },
        U.el('p', { class: 'about-logo' }, H.icon('note'), ' ', U.exe('鼻歌.exe')),
        U.el('p', null, 'バージョン:' + (ver || '(オフライン機能なしで動作中)')),
        U.el('p', null, '録音・メモ・タグは、この端末のこのブラウザの中にだけ保存されます。インターネットには送信されません。'),
        U.el('p', null, '保存した録音:' + H.ideas.list.length + '件 / ' + U.fmtBytes(s.own)),
        U.el('p', null, '「消えにくい保存」:' + (s.persisted === true ? 'ON' : s.persisted === false ? 'OFF(ブラウザ任せ)' : '不明')),
        U.el('p', { class: 'muted' }, 'フォント:DotGothic16(SIL Open Font License)'))
    });
  }

  A.showHelp = function () {
    const li = (t) => U.el('li', null, t);
    U.alert({
      title: '使い方',
      body: U.el('div', { class: 'help' },
        U.el('p', { class: 'lbl' }, '録音'),
        U.el('ul', null,
          li('大きなボタンを押すと録音開始、もう一度押すと停止して保存。'),
          li('起動画面はタップで飛ばせます。スタートメニューの「起動画面」でOFFにもできます。'),
          li('Macでは R キーかスペースキーでも開始/停止できます。'),
          li('保存した直後にメモとタグを付ける小窓が出ます(スキップOK)。'),
          li('電話やアプリの切り替えで中断されても、そこまでの音は保存されます。')),
        U.el('p', { class: 'lbl' }, 'さかのぼり録音'),
        U.el('ul', null,
          li('録音画面で「さかのぼり」を選び「待機開始」。マイクがONになり、直前の音を覚え続けます。'),
          li('「今の、保存!」を押すと、押した瞬間から過去30/60/120秒ぶんを保存。そのまま歌い続けると延長され、もう一度押すと保存して待機に戻ります。'),
          li('iPhoneでは、画面ロックや他のアプリへの切り替えで待機が止まります(戻ると再開を聞かれます)。'),
          li('待機中の音は端末の中で覚えているだけで、保存を押すまでどこにも残りません。')),
        U.el('p', { class: 'lbl' }, '縛りガチャ'),
        U.el('ul', null,
          li('「セットで一発ガチャ!」で3カテゴリから縛りがまとめて出ます。'),
          li('カテゴリごとの「1つ引く/引き直す」「追加」、1行ずつの引き直しもできます。'),
          li('鍵のボタンでロックすると、引き直しても残ります。'),
          li('制限時間が出たら「タイマー開始」で時間を計れます。'),
          li('縛りがある状態で録音すると、その縛りが録音に記録されます。'),
          li('候補や単語リストは「縛りの候補・単語リストを編集」で自由に書き換えられます(ガチャ画面の下、またはスタートメニュー)。')),
        U.el('p', { class: 'lbl' }, '一覧'),
        U.el('ul', null,
          li('新しい順に並びます。▶で再生、★でお気に入り。'),
          li('行をタップするとメモ・タグの編集や削除ができます。'),
          li('検索欄・★・タグで絞り込めます。'),
          li('「掘り起こしガチャ」で、表示中のアイデアからランダムに1つ再生。古いもの・聴き返していないものが出やすくなっています。')),
        U.el('p', { class: 'lbl' }, '書き出し・読み込み'),
        U.el('ul', null,
          li('1件:一覧で録音をタップ →「書き出し」でWAV。Reaper や GarageBand にそのままドラッグできます。'),
          li('まとめて:一覧の「選んで書き出す」、またはスタートメニュー →「書き出し・読み込み」→「全部をZIPで書き出す」。'),
          li('iPhoneでは共有シートが開くので、AirDrop で Mac に送るか「ファイルに保存」へ。'),
          li('Macのアプリで「ZIPを読み込む」と、録音・メモ・タグ・縛りが一覧に入ります。同じ録音は二重に入りません。')),
        U.el('p', { class: 'lbl' }, '鼻歌→MIDI'),
        U.el('ul', null,
          li('一覧で録音をタップ →「MIDIに変換」。音の高さを読み取って音符にし、キーの候補を2つ出します。'),
          li('BPMは数字で入れるか「タップ」で。原音を再生しながら拍に合わせてタップすると、拍の位置もそろいます(Macは T キーでもタップ)。'),
          li('クオンタイズ(なし/8分/16分)と「細かさ」を変えると、すぐ図に反映されます。「電子音」「重ねて」で試聴できます。'),
          li('細かい修正はDAWで。ZIPで書き出すと、MIDIも一緒に入ります。')))
    });
  };

  /* ---------- 更新(新しい版)のしくみ ---------- */
  function setupServiceWorker() {
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
    navigator.serviceWorker.register('sw.js').then(reg => {
      A.swReg = reg;
      if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (!w) return;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w);
        });
      });
    }).catch(e => console.warn('Service Worker 登録失敗', e));
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (updateRequested) location.reload();
    });
    // アプリに戻ってきたときに新しい版がないか確認
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && A.swReg) A.swReg.update().catch(() => {});
    });
  }

  function showUpdate(worker) {
    updateWorker = worker;
    const bar = document.getElementById('update-bar');
    U.clear(bar);
    bar.appendChild(U.el('span', null, '新しい版があります'));
    bar.appendChild(U.el('button', { class: 'btn sm primary', type: 'button', on: { click: applyUpdate } }, '更新する'));
    bar.hidden = false;
  }
  function applyUpdate() {
    if (H.recorder.state !== 'idle') { U.toast('録音が終わってから更新してください'); return; }
    if (!updateWorker) { location.reload(); return; }
    updateRequested = true;
    try { sessionStorage.setItem('hanauta.skipBoot', '1'); } catch (e) { /* noop */ } // 更新直後は起動画面を出さない
    updateWorker.postMessage({ type: 'skipWaiting' });
    setTimeout(() => location.reload(), 3000); // 念のため
  }
  async function checkUpdate() {
    if (H.recorder.state !== 'idle') { U.toast('録音が終わってから試してください'); return; }
    if (!A.swReg) { location.reload(); return; }
    U.toast('更新を確認しています…');
    try { await A.swReg.update(); } catch (e) { /* オフラインなど */ }
    setTimeout(() => {
      if (A.swReg.waiting) showUpdate(A.swReg.waiting);
      else { try { sessionStorage.setItem('hanauta.skipBoot', '1'); } catch (e) { /* noop */ } location.reload(); }
    }, 1500);
  }
  function getVersion() {
    return new Promise(res => {
      const c = navigator.serviceWorker && navigator.serviceWorker.controller;
      if (!c) { res(null); return; }
      const ch = new MessageChannel();
      ch.port1.onmessage = e => res(e.data && e.data.version);
      c.postMessage({ type: 'version' }, [ch.port2]);
      setTimeout(() => res(null), 800);
    });
  }

  H.app = A;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})(window.H);
