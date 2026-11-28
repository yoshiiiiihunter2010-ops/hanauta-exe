/*
 * editor.js — 「縛りエディタ.exe」(縛りの候補・単語リスト・その他の設定を、アプリの中で書き換える画面)
 *
 *   ・書き換えると自動で保存されます(少し間をおいて/入力欄から離れたとき)
 *   ・保存されるのは「初期データから変えたところ」だけ(custom.js)
 *   ・項目ごとに「初期状態に戻す」ができます
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;
  const C = H.custom;
  const E = {};
  const LV = [['yurui', 'ゆるい'], ['futsu', 'ふつう'], ['oni', '鬼']];
  const WORDS = [
    ['mono', 'もの', '「お題」の主役になる名詞。例:自販機、片方だけの手袋'],
    ['keiyou', 'ものにかかる言葉', '「もの」の前に付く言葉。例:湿った、少しだけ壊れた'],
    ['basho', '場所', '例:プール、無人駅'],
    ['toki', '時', '例:夕方、夏休み最後の日'],
    ['joutai', '場所にかかる言葉', '「時」「場所」の前に付く言葉。例:誰もいない、水の抜かれた'],
    ['kanjou', '気分', '「気分」の縛りに出る言葉。例:懐かしさ、帰りたくない']
  ];
  const PLACEHOLDER_HINT = '{mono} {keiyou} {basho} {toki} {joutai} {kanjou} と書くと、単語リストから1つ選んで差し込みます。';
  const parseLines = (s, max) => s.split(/\r?\n/).map(x => x.trim().slice(0, 80)).filter(Boolean).slice(0, max || 1000);
  const slotOf = (catId, slotId) => H.gacha.slot(catId, slotId);

  let curTab = 'slots', curCat = 'music';

  E.open = function (tab) {
    let flushers = [];
    const statusEl = U.el('span', { class: 'ed-status', 'aria-live': 'polite' }, '');
    let statusT = null;
    function saved() {
      statusEl.textContent = '保存しました';
      clearTimeout(statusT);
      statusT = setTimeout(() => { statusEl.textContent = ''; }, 1500);
    }
    function flushAll() { flushers.forEach(f => f()); flushers = []; }

    const tabs = U.el('div', { class: 'seg ed-tabs', role: 'tablist' });
    const tabBtns = {};
    [['slots', '縛りの候補'], ['words', '単語リスト'], ['other', 'その他']].forEach(([id, label]) => {
      const b = U.el('button', { class: 'seg-btn', type: 'button', role: 'tab', on: { click: () => show(id) } }, label);
      tabBtns[id] = b;
      tabs.appendChild(b);
    });
    const content = U.el('div', { class: 'ed-content' });
    const d = U.openDialog({
      title: '縛りエディタ.exe', className: 'edit-dlg',
      body: U.el('div', null, tabs, content),
      buttons: [{ label: '閉じる', value: 'close', class: 'primary' }],
      closeOnBackdrop: false,
      onClose: flushAll
    });
    d.foot.insertBefore(statusEl, d.foot.firstChild);

    function show(id) {
      flushAll();
      curTab = id;
      for (const k in tabBtns) {
        tabBtns[k].classList.toggle('is-on', k === id);
        tabBtns[k].setAttribute('aria-selected', String(k === id));
      }
      U.clear(content);
      ({ slots: renderSlots, words: renderWords, other: renderOther })[id]();
      d.body.scrollTop = 0;
    }

    /* ---------- 部品:1行1つの入力欄(自動保存) ---------- */
    function listArea(values, onSave, o) {
      o = o || {};
      const ta = U.el('textarea', {
        class: 'field list-area', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
        rows: String(Math.min(o.maxRows || 8, Math.max(3, values.length + 1))), 'aria-label': o.label || '一覧'
      });
      ta.value = values.join('\n');
      const cnt = U.el('span', { class: 'cnt' }, values.length + '個');
      let t = null;
      function doSave() {
        clearTimeout(t); t = null;
        const arr = parseLines(ta.value, o.max);
        cnt.textContent = arr.length + '個';
        onSave(arr);
        saved();
      }
      function flush() { if (t) doSave(); }
      ta.addEventListener('input', () => { clearTimeout(t); t = setTimeout(doSave, 600); });
      ta.addEventListener('blur', flush);
      flushers.push(flush);
      return U.el('div', { class: 'list-edit' },
        U.el('div', { class: 'le-head' }, U.el('span', { class: 'le-label' }, o.label || ''), cnt),
        ta,
        o.hint ? U.el('p', { class: 'le-hint' }, o.hint) : null);
    }
    function resetBtn(label, onReset) {
      return U.el('button', {
        class: 'btn sm reset-btn', type: 'button',
        on: {
          click: async () => {
            flushAll();
            const ok = await U.confirm({ title: '初期状態に戻す', message: label + 'を初期状態に戻しますか?ここで書き換えた内容は消えます。', ok: '戻す' });
            if (ok) { onReset(); saved(); }
          }
        }
      }, '初期状態に戻す');
    }
    function samples(make, n) {
      const box = U.el('ul', { class: 'sample-list' });
      const btn = U.el('button', {
        class: 'btn sm', type: 'button',
        on: {
          click: () => {
            flushAll();
            U.clear(box);
            for (let i = 0; i < (n || 5); i++) { const s = make(); if (s) box.appendChild(U.el('li', null, s)); }
          }
        }
      }, H.icon('dice'), '試しに' + (n || 5) + 'つ作る');
      return U.el('div', { class: 'sample' }, btn, box);
    }

    /* ---------- 縛りの候補 ---------- */
    function renderSlots() {
      const data = H.gacha.data();
      content.appendChild(U.el('p', { class: 'le-hint' },
        '1行に1つずつ書きます。新しい種類の縛りを足したいときは、各カテゴリの「◯◯ルール」に書き足すのがおすすめです。'));
      const cats = U.el('div', { class: 'chips ed-cats' });
      data.categories.forEach(c => cats.appendChild(U.el('button', {
        class: 'chip' + (c.id === curCat ? ' is-on' : ''), type: 'button',
        on: { click: () => { flushAll(); curCat = c.id; U.clear(content); renderSlots(); } }
      }, c.name)));
      content.appendChild(cats);
      const cat = data.categories.find(c => c.id === curCat) || data.categories[0];
      cat.slots.forEach(s => content.appendChild(slotBlock(cat.id, s.id, false)));
    }

    function summaryOf(s) {
      if (s.type === 'list') return LV.map(([l, n]) => n.slice(0, 1) + ((s.items[l] || []).length)).join('・');
      if (s.type === 'key') return '音名' + s.roots.length + ' / ' + LV.map(([l, n]) => n.slice(0, 1) + ((s.scales[l] || []).length)).join('・');
      if (s.type === 'bpm') return LV.map(([l, n]) => (s.range[l] ? n.slice(0, 1) + s.range[l][0] + '〜' + s.range[l][1] : '')).join(' ');
      if (s.type === 'template') return s.templates.length + '種類の形';
      return '';
    }

    function slotBlock(catId, slotId, open) {
      const s = slotOf(catId, slotId);
      const det = U.el('details', { class: 'slot-edit' });
      det.appendChild(U.el('summary', null,
        U.el('span', { class: 'se-name' }, s.name),
        U.el('span', { class: 'se-cnt' }, summaryOf(s)),
        C.slotEdited(catId, slotId) ? U.el('span', { class: 'badge' }, '編集済み') : null));
      const body = U.el('div', { class: 'se-body' });
      det.appendChild(body);
      let built = false;
      const build = () => {
        if (built) return;
        built = true;
        buildSlot(body, catId, slotId, () => {
          const fresh = slotBlock(catId, slotId, true);
          det.replaceWith(fresh);
        });
      };
      det.addEventListener('toggle', () => { if (det.open) build(); });
      if (open) { det.open = true; build(); }
      return det;
    }

    function buildSlot(body, catId, slotId, rerender) {
      const s = slotOf(catId, slotId);
      const cur = () => slotOf(catId, slotId);
      // 出やすさ
      const w = U.el('input', {
        class: 'field num', type: 'number', min: '0', max: '9', step: '1', inputmode: 'numeric',
        value: String(s.weight == null ? 1 : s.weight), 'aria-label': '出やすさ',
        on: { change: () => { const v = Math.max(0, Math.min(9, Math.round(Number(w.value) || 0))); w.value = String(v); C.setSlot(catId, slotId, 'weight', v); saved(); } }
      });
      const pinText = s.pin && s.pin.length
        ? '※ ' + s.pin.map(p => LV.find(x => x[0] === p)[1]).join('・') + 'では必ず1つ出ます(0にすると出なくなります)'
        : '0にすると出なくなります';
      body.appendChild(U.el('div', { class: 'se-row' }, U.el('span', null, '出やすさ(0〜9)'), w, U.el('span', { class: 'le-hint' }, pinText)));

      if (s.type === 'list') {
        const hint = /\{/.test(JSON.stringify(s.items)) || catId === 'theme' ? PLACEHOLDER_HINT : (s.timer ? '「15分」のように「数字+分」を入れると、ガチャ画面でタイマーを開始できます。' : '');
        LV.forEach(([l, name]) => body.appendChild(listArea(s.items[l] || [], arr => {
          C.setSlot(catId, slotId, 'items', Object.assign({}, cur().items, { [l]: arr }));
        }, { label: name + 'のときに出る候補', hint: l === 'oni' ? hint + '(空にすると、その難易度では出ません)' : '' })));
      } else if (s.type === 'key') {
        body.appendChild(listArea(s.roots, arr => C.setSlot(catId, slotId, 'roots', arr), { label: 'キーの音名(どの難易度でも共通)', max: 24 }));
        LV.forEach(([l, name]) => body.appendChild(listArea(s.scales[l] || [], arr => {
          C.setSlot(catId, slotId, 'scales', Object.assign({}, cur().scales, { [l]: arr }));
        }, { label: name + 'のときのスケール/モード' })));
      } else if (s.type === 'bpm') {
        LV.forEach(([l, name]) => {
          const r = s.range[l] || [80, 130, 5];
          const mk = (idx, label) => U.el('label', { class: 'bpm-f' }, label, U.el('input', {
            class: 'field num', type: 'number', inputmode: 'numeric', min: '20', max: '400', value: String(r[idx]),
            on: {
              change: e => {
                const range = Object.assign({}, cur().range);
                const v = (range[l] || r).slice();
                v[idx] = Number(e.target.value) || r[idx];
                if (v[1] < v[0]) v[1] = v[0];
                range[l] = v;
                C.setSlot(catId, slotId, 'range', range);
                saved();
              }
            }
          }));
          body.appendChild(U.el('div', { class: 'se-row bpm-row-ed' }, U.el('span', { class: 'lvn' }, name), mk(0, '最小'), mk(1, '最大'), mk(2, 'きざみ')));
        });
      } else if (s.type === 'template') {
        const lines = s.templates.map(t => t.t + (t.w && t.w > 1 ? ' ×' + t.w : ''));
        body.appendChild(listArea(lines, arr => {
          C.setSlot(catId, slotId, 'templates', arr.map(line => {
            const m = /\s*[×xX*]\s*(\d+)\s*$/.exec(line);
            return { t: m ? line.slice(0, m.index).trim() : line, w: m ? Math.max(1, Math.min(20, Number(m[1]))) : 1 };
          }).filter(t => t.t));
        }, { label: '形(1行に1つ)', hint: PLACEHOLDER_HINT + ' 行の最後に「×4」と付けると、その形が4倍出やすくなります。' }));
      }
      body.appendChild(samples(() => H.gacha.sample(catId, slotId)));
      body.appendChild(U.el('div', { class: 'se-foot' }, resetBtn('「' + s.name + '」', () => { C.resetSlot(catId, slotId); rerender(); })));
    }

    /* ---------- 単語リスト ---------- */
    function renderWords() {
      content.appendChild(U.el('p', { class: 'le-hint' },
        'お題は、これらの単語を組み合わせて作ります。例:「ものにかかる言葉」+「もの」→ 湿った自販機/「場所にかかる言葉」+「時」の「場所」→ 誰もいない夕方のプール'));
      content.appendChild(samples(() => H.gacha.sample('theme', 'odai'), 5));
      const words = H.gacha.data().words;
      WORDS.forEach(([key, name, desc]) => {
        const block = U.el('section', { class: 'word-block' });
        block.appendChild(listArea(words[key] || [], arr => C.setWords(key, arr), { label: name + (C.wordsEdited(key) ? '(編集済み)' : ''), hint: desc, maxRows: 10 }));
        block.appendChild(U.el('div', { class: 'se-foot' }, resetBtn('「' + name + '」', () => { C.resetWords(key); U.clear(content); renderWords(); })));
        content.appendChild(block);
      });
    }

    /* ---------- その他 ---------- */
    function renderOther() {
      // 難易度ごとの縛りの数
      const data = H.gacha.data();
      const table = U.el('div', { class: 'count-grid' });
      table.appendChild(U.el('span'));
      data.categories.forEach(c => table.appendChild(U.el('span', { class: 'cg-h' }, c.name.replace('系', ''))));
      data.levels.forEach(l => {
        table.appendChild(U.el('span', { class: 'cg-h' }, l.name));
        data.categories.forEach(c => table.appendChild(U.el('input', {
          class: 'field num', type: 'number', inputmode: 'numeric', min: '0', max: '8', value: String(l.counts[c.id] || 0),
          'aria-label': l.name + ' ' + c.name + 'の数',
          on: { change: e => { const v = Math.max(0, Math.min(8, Math.round(Number(e.target.value) || 0))); e.target.value = String(v); C.setCount(l.id, c.id, v); saved(); } }
        })));
      });
      content.appendChild(U.el('section', { class: 'word-block' },
        U.el('div', { class: 'le-head' }, U.el('span', { class: 'le-label' }, '難易度ごとの縛りの数(セットで一発ガチャ)')),
        table,
        U.el('div', { class: 'se-foot' }, resetBtn('縛りの数', () => { C.resetCounts(); U.clear(content); renderOther(); }))));

      // タグの候補
      const defTags = H.screens.list.PRESET_TAGS;
      content.appendChild(U.el('section', { class: 'word-block' },
        listArea(C.tags(defTags), arr => C.setList('tags', arr.map(U.normTag).filter(Boolean)), { label: 'タグの候補(メモ・タグの小窓に最初から並ぶもの)', max: 60 }),
        U.el('div', { class: 'se-foot' }, resetBtn('タグの候補', () => { C.resetList('tags'); U.clear(content); renderOther(); }))));

      // 起動画面の謎の一文
      content.appendChild(U.el('section', { class: 'word-block' },
        listArea(C.bootLines(H.boot.LINES), arr => C.setList('boot', arr), { label: '起動画面の謎の一文', hint: '体言止め多め・英単語は頭か真ん中、がコツ。', maxRows: 10, max: 200 }),
        U.el('div', { class: 'se-foot' },
          U.el('button', { class: 'btn sm', type: 'button', on: { click: () => { flushAll(); H.boot.run(true); } } }, '起動画面を見る'),
          resetBtn('起動画面の文', () => { C.resetList('boot'); U.clear(content); renderOther(); }))));

      // 全部戻す
      content.appendChild(U.el('section', { class: 'word-block danger-zone' },
        U.el('p', { class: 'le-hint' }, 'このエディタで書き換えた内容を、すべて初期状態に戻します(録音には影響しません)。'),
        U.el('button', {
          class: 'btn sm danger', type: 'button', disabled: C.isEmpty(),
          on: {
            click: async () => {
              flushAll();
              const ok = await U.confirm({ title: 'すべて初期状態に戻す', message: '縛りの候補・単語リスト・縛りの数・タグの候補・起動画面の文を、すべて初期状態に戻しますか?', ok: 'すべて戻す', danger: true });
              if (ok) { C.resetAll(); saved(); U.clear(content); renderOther(); }
            }
          }
        }, 'すべて初期状態に戻す')));
    }

    show(tab || curTab);
    return d;
  };

  H.editor = E;
})(window.H);
