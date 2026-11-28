/*
 * screen-gacha.js — 「ガチャ」画面の見た目と操作
 */
window.H = window.H || {};
H.screens = H.screens || {};

(function (H) {
  'use strict';
  const U = H.util, G = H.gacha;
  const S = {};
  let root, levelBtns = {}, levelInfo, catsEl, recBtn, clearBtn;

  S.init = function (el) {
    root = el;
    build();
    G.onChange(fresh => render(fresh));
    H.custom.onChange(() => render([]));
    render([]);
  };

  function build() {
    const seg = U.el('div', { class: 'seg', role: 'radiogroup', 'aria-label': '難易度' });
    G.levels().forEach(l => {
      const b = U.el('button', {
        class: 'seg-btn lv-' + l.id, type: 'button', role: 'radio',
        on: { click: () => G.setLevel(l.id) }
      }, l.name);
      levelBtns[l.id] = b;
      seg.appendChild(b);
    });
    levelInfo = U.el('div', { class: 'lv-info' });
    const big = U.el('button', { class: 'btn big gacha-btn', type: 'button', on: { click: () => G.drawAll() } },
      H.icon('dice'), U.el('span', null, 'セットで一発ガチャ!'));
    const hint = U.el('p', { class: 'hint' }, H.icon('lock', 'inline'), ' でロックした縛りは、引き直しても残ります');
    catsEl = U.el('div', { class: 'g-cats' });
    clearBtn = U.el('button', { class: 'btn', type: 'button', on: { click: () => G.clear() } }, 'ぜんぶクリア');
    recBtn = U.el('button', { class: 'btn primary', type: 'button', on: { click: () => H.app.go('record') } },
      H.icon('mic'), 'この縛りで録音へ');
    const win = U.el('section', { class: 'win gacha-win' },
      U.el('div', { class: 'win-title' }, H.icon('dice', 'title-icon'), U.el('span', { class: 'win-title-text' }, U.exe('縛りガチャ.exe'))),
      U.el('div', { class: 'win-body' },
        U.el('div', { class: 'lbl' }, '難易度'), seg, levelInfo, big, hint, catsEl,
        U.el('div', { class: 'gacha-foot' }, clearBtn, recBtn),
        U.el('div', { class: 'gacha-edit' },
          U.el('button', { class: 'btn sm', type: 'button', on: { click: () => H.editor.open() } }, H.icon('pencil'), '縛りの候補・単語リストを編集'))));
    root.appendChild(win);
  }

  function render(fresh) {
    G.levels().forEach(l => {
      const on = l.id === G.level;
      levelBtns[l.id].classList.toggle('is-on', on);
      levelBtns[l.id].setAttribute('aria-checked', String(on));
    });
    const c = G.levelDef().counts;
    levelInfo.textContent = '縛りの数:' + G.categories().map(cat => cat.name.replace('系', '') + ' ' + (c[cat.id] || 0)).join(' / ');

    U.clear(catsEl);
    G.categories().forEach(cat => {
      const lines = G.lines.filter(l => l.cat === cat.id);
      const head = U.el('div', { class: 'g-head' },
        U.el('span', { class: 'g-name' }, cat.name),
        U.el('span', { class: 'sp' }),
        U.el('button', { class: 'btn sm', type: 'button', on: { click: () => G.drawCat(cat.id) } },
          H.icon('dice'), lines.length ? '引き直す' : '1つ引く'),
        lines.length ? U.el('button', {
          class: 'btn sm', type: 'button', 'aria-label': cat.name + 'の縛りを1つ追加',
          on: { click: () => G.addOne(cat.id) }
        }, H.icon('plus'), '追加') : null);
      const list = U.el('div', { class: 'g-lines' });
      if (!lines.length) list.appendChild(U.el('div', { class: 'g-empty' }, '— まだ引いていません —'));
      lines.forEach(l => list.appendChild(lineEl(l, fresh.indexOf(l.uid) >= 0)));
      catsEl.appendChild(U.el('section', { class: 'g-cat cat-' + cat.id }, head, list));
    });
    recBtn.disabled = !G.lines.length;
    clearBtn.disabled = !G.lines.length;
  }

  function iconBtn(icon, label, fn, extra, disabled) {
    return U.el('button', {
      class: 'btn icon sm-icon ' + (extra || ''), type: 'button', 'aria-label': label, title: label, disabled: !!disabled,
      on: { click: fn }
    }, H.icon(icon));
  }

  function lineEl(l, isFresh) {
    const val = U.el('div', { class: 'g-val' }, l.text);
    const timerBtn = l.minutes ? U.el('button', {
      class: 'btn sm timer-btn', type: 'button',
      on: { click: () => startTimer(l) }
    }, H.icon('timer'), 'タイマー開始') : null;
    const acts = U.el('div', { class: 'g-acts' },
      iconBtn('dice', 'この縛りだけ引き直す', () => G.reroll(l.uid), '', l.locked),
      iconBtn(l.locked ? 'lock' : 'unlock', l.locked ? 'ロックを外す' : 'ロックする', () => G.toggleLock(l.uid), l.locked ? 'is-on' : ''),
      iconBtn('close', 'この縛りを消す', () => G.remove(l.uid), '', l.locked));
    const el = U.el('div', { class: 'g-line' + (l.locked ? ' is-locked' : '') },
      U.el('div', { class: 'g-text' }, U.el('div', { class: 'g-slot' }, l.name), val, timerBtn), acts);
    if (isFresh) spin(val, l);
    return el;
  }

  // ガチャっぽく、少しのあいだ候補がくるくる変わる演出
  function spin(valEl, l) {
    if (U.reducedMotion) return;
    let n = 0;
    valEl.classList.add('spinning');
    const iv = setInterval(() => {
      n++;
      if (n > 9) {
        clearInterval(iv);
        valEl.textContent = l.text;
        valEl.classList.remove('spinning');
        valEl.classList.add('pop');
        return;
      }
      valEl.textContent = G.randomValue(l);
    }, 55);
  }

  async function startTimer(l) {
    if (H.timer.st) {
      const ok = await U.confirm({ message: '動いているタイマーを止めて、' + l.minutes + '分のタイマーを始めますか?', ok: '始める' });
      if (!ok) return;
    }
    H.timer.start(l.minutes, l.text);
  }

  H.screens.gacha = S;
})(window.H);
