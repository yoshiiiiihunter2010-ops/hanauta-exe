/*
 * gacha.js — 縛りガチャの「中身」(引く・ロック・引き直しのルール)
 *   画面の見た目は screen-gacha.js 、候補リストは gacha-data.js にあります。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;
  const STORE_KEY = 'hanauta.gacha';

  const G = { level: 'futsu', lines: [], link: true };
  const handlers = [];
  G.onChange = fn => handlers.push(fn);
  function emit(fresh) {
    U.lsSet(STORE_KEY, { level: G.level, lines: G.lines, link: G.link });
    handlers.forEach(fn => { try { fn(fresh || []); } catch (e) { console.error(e); } });
  }

  // 段階6で「自分で編集した候補」に差し替えられるよう、データの取り出し口を1か所にしておく
  // 初期データ + 自分で編集した内容(custom.js)
  G.data = () => (H.custom ? H.custom.gacha() : H.gachaDefaults);
  G.levels = () => G.data().levels;
  G.levelDef = id => G.levels().find(l => l.id === (id || G.level)) || G.levels()[1];
  G.categories = () => G.data().categories;
  G.cat = id => G.categories().find(c => c.id === id);
  G.slot = (catId, slotId) => { const c = G.cat(catId); return c ? c.slots.find(s => s.id === slotId) : null; };

  G.load = function () {
    const s = U.lsGet(STORE_KEY, null);
    if (s) {
      G.level = s.level || 'futsu';
      G.lines = Array.isArray(s.lines) ? s.lines : [];
      G.link = s.link !== false;
    }
  };

  /* ---- 候補から1つ作る ---- */
  function fill(str) {
    const words = G.data().words;
    const used = {};
    return str.replace(/\{(\w+)\}/g, (m, key) => {
      const list = words[key];
      if (!list || !list.length) return m;
      let w, tries = 0;
      do { w = U.rand(list); } while (used[w] && tries++ < 10);
      used[w] = true;
      return w;
    });
  }
  function hasItems(slot, lv) {
    switch (slot.type) {
      case 'key': return !!(slot.scales[lv] && slot.scales[lv].length && slot.roots.length);
      case 'bpm': return !!slot.range[lv];
      case 'list': return !!(slot.items[lv] && slot.items[lv].length);
      case 'template': return !!(slot.templates && slot.templates.length);
    }
    return false;
  }
  function levelFor(slot, lv) {
    if (hasItems(slot, lv)) return lv;
    return G.levels().map(l => l.id).find(id => hasItems(slot, id)) || lv;
  }
  function gen(cat, slot, lv) {
    lv = levelFor(slot, lv);
    let text = '';
    if (slot.type === 'key') text = U.rand(slot.roots) + ' ' + U.rand(slot.scales[lv]);
    else if (slot.type === 'bpm') {
      const r = slot.range[lv], st = r[2] || 1;
      text = String(r[0] + st * U.randInt(0, Math.floor((r[1] - r[0]) / st)));
    } else if (slot.type === 'list') text = fill(U.rand(slot.items[lv]));
    else if (slot.type === 'template') text = fill(U.pickWeighted(slot.templates, t => t.w || 1).t);
    const line = { uid: U.uuid().slice(0, 8), cat: cat.id, slot: slot.id, name: slot.name, text, locked: false };
    if (slot.timer) {
      const m = /(\d+)\s*分/.exec(text);
      if (m) line.minutes = Number(m[1]);
    }
    return line;
  }
  // 編集画面の「試しに作る」用:ある項目の候補を1つ作る
  G.sample = function (catId, slotId, level) {
    const cat = G.cat(catId), slot = G.slot(catId, slotId);
    return cat && slot ? gen(cat, slot, level || G.level).text : '';
  };
  G.randomValue = function (line) {
    const cat = G.cat(line.cat), slot = G.slot(line.cat, line.slot);
    return cat && slot ? gen(cat, slot, G.level).text : line.text;
  };

  function sortLines() {
    const order = G.categories().map(c => c.id);
    G.lines.sort((a, b) => order.indexOf(a.cat) - order.indexOf(b.cat));
  }

  // カテゴリの縛りを target 個にそろえる。keepAll=false ならロックしていないものは引き直す
  function fillCategory(catId, target, keepAll) {
    const cat = G.cat(catId);
    if (!cat) return [];
    const lv = G.level;
    const cur = G.lines.filter(l => l.cat === catId);
    const result = keepAll ? cur.slice() : cur.filter(l => l.locked);
    const used = new Set(result.map(l => l.slot));
    const fresh = [];
    // 出やすさ 0 の項目は出さない(編集画面で 0 にしたもの)
    const wOf = s => (typeof s.weight === 'number' ? s.weight : 1);
    const avail = cat.slots.filter(s => hasItems(s, lv) && wOf(s) > 0);
    function add(slot) {
      let line, tries = 0;
      do { line = gen(cat, slot, lv); } while (tries++ < 8 && result.some(r => r.text === line.text));
      result.push(line);
      fresh.push(line.uid);
      used.add(slot.id);
    }
    avail.forEach(s => {
      if (result.length < target && s.pin && s.pin.indexOf(lv) >= 0 && !used.has(s.id)) add(s);
    });
    while (result.length < target) {
      const cands = avail.filter(s => s.multi || !used.has(s.id));
      if (!cands.length) break;
      add(U.pickWeighted(cands, wOf));
    }
    const order = cat.slots.map(s => s.id);
    result.sort((a, b) => order.indexOf(a.slot) - order.indexOf(b.slot));
    G.lines = G.lines.filter(l => l.cat !== catId).concat(result);
    sortLines();
    return fresh;
  }

  /* ---- 画面から使う操作 ---- */
  G.count = catId => G.lines.filter(l => l.cat === catId).length;

  // セットで一発ガチャ(ロック中のものは残す)
  G.drawAll = function () {
    const counts = G.levelDef().counts;
    let fresh = [];
    G.categories().forEach(c => { fresh = fresh.concat(fillCategory(c.id, counts[c.id] || 1, false)); });
    emit(fresh);
  };
  // カテゴリだけ引く/引き直す
  G.drawCat = function (catId) {
    emit(fillCategory(catId, Math.max(1, G.count(catId)), false));
  };
  // カテゴリに1つ追加
  G.addOne = function (catId) {
    emit(fillCategory(catId, G.count(catId) + 1, true));
  };
  // 1行だけ引き直す(同じ種類のまま)
  G.reroll = function (uid) {
    const i = G.lines.findIndex(l => l.uid === uid);
    if (i < 0) return;
    const old = G.lines[i];
    const cat = G.cat(old.cat), slot = G.slot(old.cat, old.slot);
    if (!cat || !slot) return;
    let line, tries = 0;
    do { line = gen(cat, slot, G.level); } while (tries++ < 10 && line.text === old.text);
    G.lines[i] = line;
    emit([line.uid]);
  };
  G.toggleLock = function (uid) {
    const l = G.lines.find(x => x.uid === uid);
    if (l) { l.locked = !l.locked; emit(); }
  };
  G.remove = function (uid) { G.lines = G.lines.filter(l => l.uid !== uid); emit(); };
  G.clear = function () { G.lines = []; emit(); };
  G.setLevel = function (lv) { G.level = lv; emit(); };
  G.setLink = function (on) { G.link = !!on; emit(); };

  // 録音に紐づける内容(縛りが無い/紐づけOFFなら null)
  G.snapshot = function () {
    if (!G.link || !G.lines.length) return null;
    return {
      level: G.level,
      levelName: G.levelDef().name,
      at: Date.now(),
      items: G.lines.map(l => ({ cat: l.cat, slot: l.slot, name: l.name, text: l.text }))
    };
  };
  G.catName = id => { const c = G.cat(id); return c ? c.name : id; };

  H.gacha = G;
})(window.H);
