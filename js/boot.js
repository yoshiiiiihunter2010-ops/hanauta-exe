/*
 * boot.js — 起動画面(90年代のパソコン風。誤翻訳っぽい謎の一文が毎回ランダムに出る)
 *
 *   ・アプリを新しく開いたときだけ出ます(開きっぱなしで戻ってきたとき・更新直後は出ません)
 *   ・画面のどこかをタップ/キーを押すと、すぐ飛ばせます
 *   ・スタートメニューの「起動画面」で ON/OFF できます
 *   ・謎の一文は下の LINES に書いてあります(足したり消したりしてOK)
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;
  const KEY = 'hanauta.boot';
  const LAST = 'hanauta.bootLast';

  const LINES = [
    '全自動の湿布をお楽しみください thank you',
    '本日の靴下は very 公認されています',
    '領収書は温かいうちに cry してください',
    'この商品は消しゴムではありません。むしろ叔父です OK',
    '深呼吸の在庫が切れました。代わりに白菜を送信します',
    'ご注意ください、月曜日は濡れると縮みます yeah',
    'エレベーターの気持ちを3割引きで再起動しています',
    '大人の階段は本日 sorry 休業です',
    'メールアドレスを炊飯しています。しばらくお待ちください',
    'すべての父は液体のため持ち込み禁止 baby',
    '明日の天気は町内会の機嫌によります really',
    'あなたの傘はただいまギリシャで静養中 now',
    '保険証をかざすと鳩が少し増えます good luck',
    'この画面は安全な段ボールによって守られています',
    'おしぼり革命は第2関節から始まる yes',
    '正しい姿勢で冷凍されることがハッピーへの近道 my friend'
  ];
  const BIOS = [
    ['HANAUTA-BIOS (C)199X  鼻歌システムズ', ''],
    ['メモリを確認しています .......... ', '640K OK'],
    ['マイクを探しています ............ ', 'OK'],
    ['鼻を初期化しています ............ ', 'OK'],
    ['C:\\> HANAUTA.EXE', '']
  ];

  const B = { LINES };
  B.enabled = () => U.lsGet(KEY, 'on') !== 'off';
  B.setEnabled = on => {
    U.lsSet(KEY, on ? 'on' : 'off');
    document.documentElement.classList.toggle('no-boot', !on);
  };

  function pick() {
    const last = U.lsGet(LAST, -1);
    let i;
    do { i = Math.floor(Math.random() * LINES.length); } while (LINES.length > 1 && i === last);
    U.lsSet(LAST, i);
    return LINES[i];
  }

  // force: スタートメニューから「見る」ときは、設定に関係なく出す
  B.run = function (force) {
    return new Promise(resolve => {
      let el = document.getElementById('boot');
      let skipOnce = false;
      try { skipOnce = !!sessionStorage.getItem('hanauta.skipBoot'); sessionStorage.removeItem('hanauta.skipBoot'); } catch (e) { /* noop */ }
      if (!force && (!B.enabled() || skipOnce)) { if (el) el.remove(); resolve(); return; }
      if (!el) { el = U.el('div', { id: 'boot' }); document.body.appendChild(el); }
      el.className = 'boot';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-label', '起動中。タップで飛ばせます');
      U.clear(el);

      const bios = U.el('div', { class: 'boot-bios' });
      const cursor = U.el('span', { class: 'boot-cursor' });
      const splash = U.el('div', { class: 'boot-splash' },
        U.el('div', { class: 'boot-sun' }), U.el('div', { class: 'boot-grid' }),
        U.el('div', { class: 'boot-logo' }, '鼻歌', U.el('span', null, '.exe')),
        U.el('div', { class: 'boot-sub' }, 'HANAUTA OPERATING SYSTEM'),
        U.el('div', { class: 'boot-msg' }, '「' + pick() + '」'),
        U.el('div', { class: 'boot-bar' }, U.el('i')),
        U.el('div', { class: 'boot-foot' }, 'タップでスキップ'));
      el.appendChild(bios);
      el.appendChild(splash);

      const timers = [];
      const later = (fn, ms) => timers.push(setTimeout(fn, ms));
      let done = false;
      function finish() {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        window.removeEventListener('keydown', onKey, true);
        el.classList.add('is-out');
        setTimeout(() => { el.remove(); resolve(); }, 260);
      }
      function onKey(e) { e.preventDefault(); e.stopPropagation(); finish(); }
      el.addEventListener('pointerdown', e => { e.preventDefault(); finish(); });
      window.addEventListener('keydown', onKey, true);

      // 1) BIOS風の文字
      const step = U.reducedMotion ? 0 : 90;
      BIOS.forEach((ln, k) => later(() => {
        bios.appendChild(U.el('div', null, ln[0], ln[1] ? U.el('span', { class: 'ok' }, ln[1]) : null));
        bios.appendChild(cursor);
      }, k * step));
      // 2) スプラッシュ画面
      const t2 = BIOS.length * step + (U.reducedMotion ? 0 : 200);
      later(() => el.classList.add('is-splash'), t2);
      // 3) 終わり
      later(finish, t2 + 2000);
    });
  };

  H.boot = B;
  B.run();
})(window.H);
