/*
 * screen-list.js — 「一覧」画面と「メモ・タグの編集」小窓
 */
window.H = window.H || {};
H.screens = H.screens || {};

(function (H) {
  'use strict';
  const U = H.util, P = H.player;
  const PRESET_TAGS = ['明るい', '暗い', '不穏', 'ノリ', 'サビ候補', '歌詞あり', 'メロ', 'リフ', 'リズム'];
  const S = { filter: { q: '', fav: false, tags: [] }, PRESET_TAGS };
  let root, listEl, chipsEl, searchEl, favBtn, statsEl, storageEl, digBtn, digInfo, selBtn, selBar;
  let rows = {};
  let selecting = false;
  const selected = new Set();

  S.init = function (el) {
    root = el;
    build();
    H.ideas.onChange(() => { render(); if (!root.hidden) updateStorage(); });
    P.onChange(updatePlay);
    render();
  };
  S.onShow = function () { render(); updateStorage(); };

  function build() {
    searchEl = U.el('input', {
      class: 'field', type: 'search', placeholder: 'メモ・タグ・縛りで検索', 'aria-label': '検索',
      on: { input: U.debounce(e => { S.filter.q = e.target.value; render(); }, 150) }
    });
    favBtn = U.el('button', {
      class: 'btn icon fav-filter', type: 'button', 'aria-label': 'お気に入りだけ表示', 'aria-pressed': 'false',
      on: { click: () => { S.filter.fav = !S.filter.fav; render(); } }
    }, H.icon('star'));
    chipsEl = U.el('div', { class: 'chips scroll' });
    digBtn = U.el('button', {
      class: 'btn dig-btn', type: 'button',
      on: { click: () => H.dig.open(S.filtered) }
    }, H.icon('pick'), '掘り起こしガチャ');
    digInfo = U.el('span', { class: 'dig-info' }, '');
    selBtn = U.el('button', { class: 'btn sm sel-btn', type: 'button', on: { click: () => S.startSelect() } }, H.icon('check'), '選んで書き出す');
    selBar = U.el('div', { class: 'sel-bar win', hidden: true });
    statsEl = U.el('div', { class: 'stats' });
    listEl = U.el('ul', { class: 'idea-list' });
    storageEl = U.el('div', { class: 'storage' });
    const win = U.el('section', { class: 'win list-win' },
      U.el('div', { class: 'win-title' }, H.icon('list', 'title-icon'), U.el('span', { class: 'win-title-text' }, U.exe('アイデア一覧.exe'))),
      U.el('div', { class: 'win-body' },
        U.el('div', { class: 'search-row' }, U.el('span', { class: 'search-ico' }, H.icon('search')), searchEl, favBtn),
        chipsEl, U.el('div', { class: 'dig-row' }, digBtn, digInfo), U.el('div', { class: 'stats-row' }, statsEl, selBtn), listEl, storageEl));
    root.appendChild(win);
    root.appendChild(selBar);
  }

  /* ---- 絞り込み ---- */
  function haystack(i) {
    return [i.memo || '', (i.tags || []).join(' '),
      i.constraints ? i.constraints.items.map(x => x.text).join(' ') : ''].join(' ').toLowerCase();
  }
  function matches(i) {
    const f = S.filter;
    if (f.fav && !i.fav) return false;
    if (f.tags.length && !f.tags.every(t => (i.tags || []).indexOf(t) >= 0)) return false;
    const words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length) { const h = haystack(i); if (!words.every(w => h.indexOf(w) >= 0)) return false; }
    return true;
  }
  S.filtered = () => H.ideas.list.filter(matches);
  function filtering() { return S.filter.fav || S.filter.tags.length || S.filter.q.trim(); }

  function renderChips() {
    const used = H.ideas.usedTags();
    S.filter.tags = S.filter.tags.filter(t => used.indexOf(t) >= 0);
    U.clear(chipsEl);
    chipsEl.hidden = !used.length;
    used.forEach(t => {
      const on = S.filter.tags.indexOf(t) >= 0;
      chipsEl.appendChild(U.el('button', {
        class: 'chip' + (on ? ' is-on' : ''), type: 'button', 'aria-pressed': String(on),
        on: { click: () => { S.filter.tags = on ? S.filter.tags.filter(x => x !== t) : S.filter.tags.concat([t]); render(); } }
      }, '#' + t));
    });
  }

  function render() {
    if (!listEl) return;
    renderChips();
    favBtn.classList.toggle('is-on', S.filter.fav);
    favBtn.setAttribute('aria-pressed', String(S.filter.fav));
    const all = H.ideas.list;
    const shown = all.filter(matches);
    let total = 0;
    all.forEach(i => { total += i.duration || 0; });
    digBtn.disabled = !shown.length;
    digInfo.textContent = shown.length ? (filtering() ? '絞り込み中の ' : '全 ') + shown.length + '件から引く' : '';
    statsEl.textContent = filtering()
      ? all.length + '件中 ' + shown.length + '件を表示'
      : all.length + '件 ・ 合計 ' + U.fmtDur(total);
    U.clear(listEl);
    rows = {};
    if (!all.length) {
      listEl.appendChild(U.el('li', { class: 'empty' }, H.icon('mic', 'empty-ico'), U.el('br'), 'まだアイデアがありません。', U.el('br'), '「録音」タブの大きなボタンから録ってみよう。'));
    } else if (!shown.length) {
      listEl.appendChild(U.el('li', { class: 'empty' }, '条件に合うアイデアがありません。',
        U.el('br'), U.el('button', { class: 'btn sm', type: 'button', on: { click: resetFilter } }, '絞り込みを解除')));
    } else {
      shown.forEach(i => listEl.appendChild(row(i)));
    }
    updatePlay();
    renderSelBar();
  }

  /* ---- 選んで書き出す ---- */
  S.startSelect = function () {
    selecting = true;
    selected.clear();
    render();
  };
  function stopSelect() {
    selecting = false;
    selected.clear();
    render();
  }
  function toggleSel(id) {
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    const r = rows[id];
    if (r) {
      r.li.classList.toggle('is-selected', selected.has(id));
      r.check.setAttribute('aria-checked', String(selected.has(id)));
    }
    renderSelBar();
  }
  function renderSelBar() {
    root.classList.toggle('is-selecting', selecting);
    selBtn.hidden = selecting || !H.ideas.list.length;
    U.clear(selBar);
    selBar.hidden = !selecting;
    if (!selecting) return;
    // 消えた録音は選択から外す
    Array.from(selected).forEach(id => { if (!H.ideas.has(id)) selected.delete(id); });
    const shown = S.filtered();
    const allOn = shown.length > 0 && shown.every(i => selected.has(i.id));
    let size = 0;
    selected.forEach(id => { const i = H.ideas.get(id); if (i) size += i.size || 0; });
    selBar.appendChild(U.el('div', { class: 'sel-info' }, selected.size + '件を選択中' + (selected.size ? '(' + U.fmtBytes(size) + ')' : '')));
    selBar.appendChild(U.el('div', { class: 'sel-acts' },
      U.el('button', {
        class: 'btn sm', type: 'button',
        on: { click: () => { shown.forEach(i => { if (allOn) selected.delete(i.id); else selected.add(i.id); }); render(); } }
      }, allOn ? '選択を解除' : '表示中を全部選ぶ'),
      U.el('button', { class: 'btn sm', type: 'button', on: { click: stopSelect } }, 'やめる'),
      U.el('button', {
        class: 'btn sm primary', type: 'button', disabled: !selected.size,
        on: { click: () => H.transfer.exportZip(H.ideas.list.filter(i => selected.has(i.id)), { onDone: stopSelect }) }
      }, 'ZIPで書き出す')));
  }

  function resetFilter() {
    S.filter = { q: '', fav: false, tags: [] };
    searchEl.value = '';
    render();
  }

  function row(i) {
    const play = U.el('button', {
      class: 'btn icon play-btn', type: 'button', 'aria-label': '再生',
      on: { click: () => P.toggle(i.id) }
    }, H.icon('play'));
    const fav = U.el('button', {
      class: 'fav-btn' + (i.fav ? ' is-on' : ''), type: 'button', 'aria-pressed': String(!!i.fav),
      'aria-label': i.fav ? 'お気に入りを外す' : 'お気に入りにする',
      on: { click: () => toggleFav(i.id) }
    }, H.icon('star'));
    const meta = U.el('span', { class: 'idea-meta' },
      U.el('span', { class: 'idea-date' }, U.fmtShort(i.createdAt)),
      U.el('span', { class: 'idea-dur' }, U.fmtDur(i.duration)),
      i.constraints ? U.el('span', { class: 'badge cons', title: '縛り付き' }, '縛') : null,
      i.source === 'retro' ? U.el('span', { class: 'badge retro', title: 'さかのぼり録音' }, 'さかのぼり') : null,
      i.source === 'recovered' ? U.el('span', { class: 'badge recov', title: '中断から復元' }, '復元') : null,
      i.midi && i.midi.notes && i.midi.notes.length ? U.el('span', { class: 'badge midi', title: 'MIDIあり' }, 'MIDI') : null);
    const memo = U.el('span', { class: 'idea-memo' + (i.memo ? '' : ' is-empty') }, i.memo || '(メモなし)');
    const tags = (i.tags || []).length
      ? U.el('span', { class: 'idea-tags' }, i.tags.map(t => U.el('span', { class: 'tag' }, '#' + t))) : null;
    const info = U.el('button', {
      class: 'idea-info', type: 'button',
      'aria-label': U.fmtShort(i.createdAt) + (selecting ? ' を選ぶ' : ' のメモ・タグを編集'),
      on: { click: () => (selecting ? toggleSel(i.id) : S.openEditor(i.id)) }
    }, meta, memo, tags);
    const check = U.el('button', {
      class: 'sel-check', type: 'button', role: 'checkbox', 'aria-checked': String(selected.has(i.id)), 'aria-label': '選ぶ',
      on: { click: () => toggleSel(i.id) }
    }, H.icon('check'));
    const prog = U.el('div', {
      class: 'prog seekable', on: {
        click: e => { const r = prog.getBoundingClientRect(); P.seek((e.clientX - r.left) / r.width); }
      }
    }, U.el('i'));
    const li = U.el('li', { class: 'idea' + (selected.has(i.id) ? ' is-selected' : '') }, play, info, selecting ? check : fav, prog);
    rows[i.id] = { li, play, prog, check, playing: null };
    return li;
  }

  function updatePlay() {
    for (const id in rows) {
      const r = rows[id];
      const active = P.id === id, playing = P.isPlaying(id);
      r.li.classList.toggle('is-playing', active);
      if (r.playing !== playing) {
        r.playing = playing;
        U.clear(r.play).appendChild(H.icon(playing ? 'pause' : 'play'));
        r.play.setAttribute('aria-label', playing ? '一時停止' : '再生');
      }
      r.prog.firstChild.style.width = active ? (P.progress() * 100).toFixed(1) + '%' : '0';
    }
  }

  async function toggleFav(id) {
    const i = H.ideas.get(id);
    if (!i) return;
    i.fav = !i.fav;
    await H.ideas.update(i);
  }

  async function updateStorage() {
    const s = await H.storageInfo();
    const parts = ['録音データ ' + U.fmtBytes(s.own)];
    if (s.usage != null) parts.push('このアプリ全体の使用量 ' + U.fmtBytes(s.usage));
    if (s.quota != null && s.usage != null) parts.push('使える目安 あと約 ' + U.fmtBytes(Math.max(0, s.quota - s.usage)));
    U.clear(storageEl).appendChild(U.el('div', null, H.icon('list', 'inline'), ' 保存容量'));
    parts.forEach(p => storageEl.appendChild(U.el('div', { class: 'storage-line' }, p)));
  }

  /* ---- メモ・タグの編集(録音直後にも使う) ---- */
  S.openEditor = function (id, opts) {
    opts = opts || {};
    const idea = H.ideas.get(id);
    if (!idea) return;
    const fresh = !!opts.fresh;
    const draft = { memo: idea.memo || '', tags: (idea.tags || []).slice(), fav: !!idea.fav, constraints: idea.constraints || null };
    let dirty = false, deleted = false;

    // 1行目:日時・長さ・再生・★
    const playBtn = U.el('button', { class: 'btn icon play-btn', type: 'button', 'aria-label': '再生', on: { click: () => P.toggle(id) } }, H.icon(P.isPlaying(id) ? 'pause' : 'play'));
    const favBtn2 = U.el('button', {
      class: 'fav-btn' + (draft.fav ? ' is-on' : ''), type: 'button', 'aria-pressed': String(draft.fav), 'aria-label': 'お気に入り',
      on: { click: () => { draft.fav = !draft.fav; favBtn2.classList.toggle('is-on', draft.fav); favBtn2.setAttribute('aria-pressed', String(draft.fav)); markDirty(); } }
    }, H.icon('star'));
    const head = U.el('div', { class: 'ed-head' }, playBtn,
      U.el('div', { class: 'ed-when' }, U.el('div', null, U.fmtDate(idea.createdAt)), U.el('div', { class: 'muted' }, '長さ ' + U.fmtDur(idea.duration))),
      favBtn2);
    const offPlay = () => { U.clear(playBtn).appendChild(H.icon(P.isPlaying(id) ? 'pause' : 'play')); };
    const unsubPlay = P.onChange(offPlay);

    // メモ
    const memoIn = U.el('input', {
      class: 'field', type: 'text', value: draft.memo, maxlength: '200', enterkeyhint: 'done',
      placeholder: '一言メモ(例:雨の帰り道、サビっぽい)', 'aria-label': '一言メモ',
      on: {
        input: e => { draft.memo = e.target.value; markDirty(); },
        keydown: e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); d.close('ok'); } }
      }
    });
    if (!U.isTouch) memoIn.setAttribute('data-autofocus', '');

    // タグ
    const tagWrap = U.el('div', { class: 'chips wrap' });
    function allTags() {
      const seen = {}, out = [];
      H.custom.tags(PRESET_TAGS).concat(H.ideas.usedTags(), draft.tags).forEach(t => { if (!seen[t]) { seen[t] = 1; out.push(t); } });
      return out;
    }
    function renderTags() {
      U.clear(tagWrap);
      allTags().forEach(t => {
        const on = draft.tags.indexOf(t) >= 0;
        tagWrap.appendChild(U.el('button', {
          class: 'chip' + (on ? ' is-on' : ''), type: 'button', 'aria-pressed': String(on),
          on: { click: () => { draft.tags = on ? draft.tags.filter(x => x !== t) : draft.tags.concat([t]); markDirty(); renderTags(); } }
        }, '#' + t));
      });
    }
    renderTags();
    const newTag = U.el('input', {
      class: 'field', type: 'text', maxlength: '20', placeholder: '新しいタグ', 'aria-label': '新しいタグ', enterkeyhint: 'done',
      on: {
        input: () => markDirty(),
        keydown: e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); addTag(); } }
      }
    });
    function addTag() {
      const t = U.normTag(newTag.value);
      if (!t) return;
      if (draft.tags.indexOf(t) < 0) draft.tags.push(t);
      newTag.value = '';
      markDirty();
      renderTags();
    }
    const addBtn = U.el('button', { class: 'btn sm', type: 'button', on: { click: addTag } }, H.icon('plus'), '追加');

    // 縛り
    const consBox = U.el('div', { class: 'ed-cons' });
    function renderCons() {
      U.clear(consBox);
      const c = draft.constraints;
      if (!c) {
        consBox.appendChild(U.el('div', { class: 'muted' }, idea.constraints ? '縛りの紐づけを外しました' : '縛りは紐づいていません'));
        if (idea.constraints) consBox.appendChild(U.el('button', { class: 'btn sm', type: 'button', on: { click: () => { draft.constraints = idea.constraints; markDirty(); renderCons(); } } }, '元に戻す'));
        return;
      }
      consBox.appendChild(U.el('div', { class: 'muted' }, '難易度:' + (c.levelName || '')));
      consBox.appendChild(U.el('ul', { class: 'cons-list' }, c.items.map(x => U.el('li', { class: 'cat-' + x.cat }, U.el('span', { class: 'k' }, x.name), U.el('span', { class: 'v' }, x.text)))));
      consBox.appendChild(U.el('button', { class: 'btn sm', type: 'button', on: { click: () => { draft.constraints = null; markDirty(); renderCons(); } } }, '紐づけを外す'));
    }
    renderCons();

    // 鼻歌 → MIDI
    const midiBox = U.el('div', { class: 'ed-midi' });
    function renderMidi() {
      U.clear(midiBox);
      const m = (H.ideas.get(id) || idea).midi;
      const text = m && m.notes
        ? 'BPM ' + m.bpm + ' ・ ' + (m.key && m.key[0] ? m.key[0].name + '?' : 'キー不明') + ' ・ 音 ' + m.notes.length + '個'
        : '鼻歌から音程を読み取って、MIDIにします';
      midiBox.appendChild(U.el('div', { class: 'muted' }, text));
      midiBox.appendChild(U.el('button', {
        class: 'btn sm', type: 'button',
        on: { click: async () => { await persist(); H.midi.open(id); } } // メモをファイル名に使えるよう、先に保存
      }, H.icon('note'), m ? 'MIDIを開く' : 'MIDIに変換'));
    }
    renderMidi();
    const unsubIdeas = H.ideas.onChange((kind, cid) => { if (cid === id && kind === 'update') renderMidi(); });

    const body = U.el('div', { class: 'editor-body' },
      fresh ? U.el('p', { class: 'fresh-note' }, '録音は保存済みです。メモやタグは付けなくてもOK。') : null,
      head,
      U.el('label', { class: 'lbl' }, 'メモ'), memoIn,
      U.el('div', { class: 'lbl' }, 'タグ'), tagWrap,
      U.el('div', { class: 'tag-add' }, newTag, addBtn),
      (idea.constraints ? [U.el('div', { class: 'lbl' }, '縛り'), consBox] : null),
      U.el('div', { class: 'lbl' }, '鼻歌→MIDI'), midiBox);

    // 書き出し用に、WAVを先に読み込んでおく(iPhoneでは共有をタップの直後に開く必要があるため)
    let wavBuf = null;
    H.db.getAudio(id).then(b => { wavBuf = b; }).catch(() => {});
    function exportWav() {
      if (!wavBuf) { U.toast('準備中です。もう一度押してください'); return; }
      H.transfer.exportOne(H.ideas.get(id) || idea, wavBuf);
    }

    const d = U.openDialog({
      title: fresh ? '保存しました!' : 'アイデアの編集',
      className: 'editor' + (fresh ? ' is-fresh' : ''),
      body,
      buttons: [
        { label: '削除', class: 'danger push-left', onClick: () => del() },
        { label: '書き出し', onClick: exportWav },
        { label: fresh ? 'スキップ' : '閉じる', id: 'okBtn', class: 'primary', value: 'ok' }
      ],
      onClose: commit
    });

    function markDirty() { dirty = true; if (d && d.okBtn) d.okBtn.textContent = 'OK'; }

    // 入力中の内容を保存する(閉じたとき・MIDIを開く前)
    async function persist() {
      if (deleted || !dirty) return;
      if (newTag.value.trim()) addTag();
      const cur = H.ideas.get(id);
      if (!cur) return;
      dirty = false;
      cur.memo = draft.memo.trim();
      cur.tags = draft.tags;
      cur.fav = draft.fav;
      cur.constraints = draft.constraints;
      try { await H.ideas.update(cur); } catch (e) { U.toast('保存に失敗しました'); }
    }
    async function commit() {
      unsubPlay();
      unsubIdeas();
      await persist();
    }

    async function del() {
      const ok = await U.confirm({
        title: '削除の確認', ok: '削除する', danger: true,
        message: 'この録音(' + U.fmtShort(idea.createdAt) + '・' + U.fmtDur(idea.duration) + ')を削除しますか?元に戻せません。'
      });
      if (!ok) return;
      deleted = true;
      try {
        await H.ideas.remove(id);
        d.close('deleted');
        U.toast('削除しました');
      } catch (e) {
        deleted = false;
        U.toast('削除に失敗しました');
      }
    }
    return d;
  };

  H.screens.list = S;
})(window.H);
