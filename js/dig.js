/*
 * dig.js — 掘り起こしガチャ(過去のアイデアをランダムに1つ再生)
 *
 *   出やすさ(重み)の決め方:
 *     ・古いほど出やすい          … 経過日数の平方根で増える(1日≒1.4倍、1か月≒5.6倍、1年≒19倍)
 *     ・聴き返した回数が少ないほど出やすい … 1 ÷ (再生回数 + 1)
 *     ・ここ3日以内に聴いたものは出にくい … ×0.3
 *     ・直前に出たものは続けて出ない
 *   引く対象は「一覧でいま表示されているもの」(タグ・★・検索で絞り込んだ結果)です。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util, P = H.player;
  const DAY = 864e5;
  const D = {};
  let lastId = null;

  D.weight = function (i, now) {
    const ageDays = Math.max(0, (now - i.createdAt) / DAY);
    const fAge = Math.sqrt(1 + ageDays);
    const fPlay = 1 / (1 + (i.playCount || 0));
    const fRecent = i.lastPlayedAt && now - i.lastPlayedAt < 3 * DAY ? 0.3 : 1;
    return fAge * fPlay * fRecent;
  };

  D.pick = function (pool) {
    if (!pool.length) return null;
    const cands = pool.length > 1 ? pool.filter(i => i.id !== lastId) : pool;
    const now = Date.now();
    const it = U.pickWeighted(cands, i => D.weight(i, now));
    lastId = it.id;
    return it;
  };

  // 「3日前」「2か月前」のような言い方
  D.ago = function (ms) {
    const day0 = new Date(); day0.setHours(0, 0, 0, 0);
    const d1 = new Date(ms); d1.setHours(0, 0, 0, 0);
    const d = Math.round((day0 - d1) / DAY);
    if (d <= 0) return '今日';
    if (d === 1) return '昨日';
    if (d < 14) return d + '日前';
    if (d < 60) return Math.floor(d / 7) + '週間前';
    if (d < 365) return Math.floor(d / 30) + 'か月前';
    return Math.floor(d / 365) + '年前';
  };

  // getPool: 引く対象の一覧を返す関数(押すたびに最新の絞り込みを使う)
  D.open = function (getPool) {
    if (!getPool().length) { U.toast('掘り起こせるアイデアがありません'); return; }
    P.unlock(); // iPhoneで、少しあとに自動再生できるようにしておく
    let cur = null, spinTimer = null;

    const agoEl = U.el('div', { class: 'dig-ago' });
    const whenEl = U.el('div', { class: 'dig-when' });
    const memoEl = U.el('div', { class: 'dig-memo' });
    const tagsEl = U.el('div', { class: 'idea-tags' });
    const consEl = U.el('ul', { class: 'cons-list' });
    const playBtn = U.el('button', {
      class: 'btn icon play-btn', type: 'button', 'aria-label': '再生',
      on: { click: () => { if (cur) P.toggle(cur.id); } }
    }, H.icon('play'));
    const prog = U.el('div', {
      class: 'prog seekable is-on', on: {
        click: e => { if (!cur || P.id !== cur.id) return; const r = prog.getBoundingClientRect(); P.seek((e.clientX - r.left) / r.width); }
      }
    }, U.el('i'));
    const timeEl = U.el('span', { class: 'dig-time' }, '');
    const statsEl = U.el('div', { class: 'dig-stats' });
    const card = U.el('div', { class: 'dig-card' },
      agoEl, whenEl, memoEl, tagsEl, consEl,
      U.el('div', { class: 'dig-player' }, playBtn, U.el('div', { class: 'dig-bar' }, prog, timeEl)),
      statsEl);

    const d = U.openDialog({
      title: '掘り起こしガチャ.exe',
      className: 'dig',
      body: card,
      buttons: [
        { id: 'favBtn', label: H.icon('star'), class: 'fav-foot', onClick: toggleFav },
        { label: 'メモ・タグ', onClick: () => { if (cur) H.screens.list.openEditor(cur.id); } },
        { label: 'もう1回!', class: 'primary', onClick: () => { P.unlock(); draw(); } }
      ],
      onClose: () => {
        clearInterval(spinTimer);
        unsubP();
        unsubI();
        closed = true;
        if (cur && P.id === cur.id) P.stop();
      }
    });
    d.favBtn.setAttribute('aria-label', 'お気に入り');
    let closed = false;
    const unsubP = P.onChange(updatePlay);
    const unsubI = H.ideas.onChange((kind, id) => {
      if (closed || !cur || id !== cur.id) return;
      if (kind === 'remove') { d.close('removed'); return; }
      cur = H.ideas.get(id) || cur;
      render();
    });

    function render() {
      if (!cur) return;
      agoEl.textContent = D.ago(cur.createdAt);
      whenEl.textContent = U.fmtDate(cur.createdAt) + ' ・ ' + U.fmtDur(cur.duration);
      memoEl.textContent = cur.memo || '(メモなし)';
      memoEl.classList.toggle('is-empty', !cur.memo);
      U.clear(tagsEl);
      (cur.tags || []).forEach(t => tagsEl.appendChild(U.el('span', { class: 'tag' }, '#' + t)));
      U.clear(consEl);
      if (cur.constraints) {
        cur.constraints.items.forEach(x => consEl.appendChild(U.el('li', { class: 'cat-' + x.cat }, U.el('span', { class: 'k' }, x.name), U.el('span', { class: 'v' }, x.text))));
      }
      consEl.hidden = !cur.constraints;
      statsEl.textContent = '再生 ' + (cur.playCount || 0) + '回目 ・ 表示中の ' + getPool().length + '件から';
      d.favBtn.classList.toggle('is-on', !!cur.fav);
      d.favBtn.setAttribute('aria-pressed', String(!!cur.fav));
      updatePlay();
    }

    function updatePlay() {
      if (!cur) return;
      const playing = P.isPlaying(cur.id), active = P.id === cur.id;
      U.clear(playBtn).appendChild(H.icon(playing ? 'pause' : 'play'));
      playBtn.setAttribute('aria-label', playing ? '一時停止' : '再生');
      prog.firstChild.style.width = active ? (P.progress() * 100).toFixed(1) + '%' : '0';
      timeEl.textContent = U.fmtDur(active ? P.current() : 0) + ' / ' + U.fmtDur(cur.duration);
    }

    async function toggleFav() {
      if (!cur) return;
      const i = H.ideas.get(cur.id);
      if (!i) return;
      i.fav = !i.fav;
      await H.ideas.update(i);
    }

    // くるくる回してから1つ出し、再生する
    function draw() {
      const pool = getPool();
      if (!pool.length) { U.toast('掘り起こせるアイデアがありません'); return; }
      clearInterval(spinTimer);
      if (cur && P.id === cur.id) P.stop();
      const next = D.pick(pool);
      card.classList.add('is-spinning');
      let n = 0;
      const frames = U.reducedMotion ? 0 : 8;
      spinTimer = setInterval(() => {
        if (n++ >= frames) {
          clearInterval(spinTimer);
          card.classList.remove('is-spinning');
          cur = H.ideas.get(next.id) || next;
          P.play(cur.id).then(render);
          render();
          return;
        }
        const r = U.rand(pool);
        agoEl.textContent = D.ago(r.createdAt);
        whenEl.textContent = U.fmtDate(r.createdAt);
      }, 60);
    }

    draw();
    return d;
  };

  H.dig = D;
})(window.H);
