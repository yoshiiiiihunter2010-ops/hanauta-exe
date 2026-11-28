/*
 * custom.js — 自分で編集した内容を覚えておく係
 *   (縛りの候補・単語リスト・難易度ごとの縛りの数・タグの候補・起動画面の謎の一文)
 *
 *   初期データは各ファイル(gacha-data.js など)にあり、ここには「自分で変えたところだけ」を保存します。
 *   例えるなら、印刷された教科書(初期データ)に貼る付箋(自分の変更)。
 *   アプリを更新して教科書が新しくなっても、付箋を貼っていないページには新しい内容がそのまま反映されます。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;
  const KEY = 'hanauta.custom';
  const C = {};
  const fns = [];
  let ov = sanitize(U.lsGet(KEY, {}));
  let cache = null;

  C.onChange = fn => fns.push(fn);
  function commit() {
    cache = null;
    ov.at = Date.now();
    U.lsSet(KEY, ov);
    fns.forEach(f => { try { f(); } catch (e) { console.error(e); } });
  }
  C.get = () => JSON.parse(JSON.stringify(ov));
  C.isEmpty = () => !Object.keys(ov).some(k => k !== 'at');

  /* ---- 縛りの候補(項目ごと) ---- */
  const sk = (cat, slot) => cat + '.' + slot;
  C.setSlot = (cat, slot, field, value) => {
    ov.slots = ov.slots || {};
    const k = sk(cat, slot);
    ov.slots[k] = ov.slots[k] || {};
    ov.slots[k][field] = value;
    commit();
  };
  C.resetSlot = (cat, slot) => { if (ov.slots) delete ov.slots[sk(cat, slot)]; commit(); };
  C.slotEdited = (cat, slot) => !!(ov.slots && ov.slots[sk(cat, slot)]);

  /* ---- 単語リスト ---- */
  C.setWords = (key, list) => { ov.words = ov.words || {}; ov.words[key] = list; commit(); };
  C.resetWords = key => { if (ov.words) delete ov.words[key]; commit(); };
  C.wordsEdited = key => !!(ov.words && ov.words[key]);

  /* ---- 難易度ごとの縛りの数 ---- */
  C.setCount = (level, cat, n) => {
    ov.counts = ov.counts || {};
    ov.counts[level] = ov.counts[level] || {};
    ov.counts[level][cat] = n;
    commit();
  };
  C.resetCounts = () => { delete ov.counts; commit(); };

  /* ---- タグの候補・起動画面の文 ---- */
  C.setList = (name, list) => { ov[name] = list; commit(); };
  C.resetList = name => { delete ov[name]; commit(); };
  C.listEdited = name => Array.isArray(ov[name]);
  C.tags = def => (Array.isArray(ov.tags) ? ov.tags : def);
  C.bootLines = def => (Array.isArray(ov.boot) && ov.boot.length ? ov.boot : def);

  C.resetAll = () => { ov = {}; commit(); };
  C.replaceAll = o => { ov = sanitize(o); commit(); };

  /* ---- 初期データ + 自分の変更 = 実際に使うガチャのデータ ---- */
  C.gacha = function () {
    if (cache) return cache;
    const d = JSON.parse(JSON.stringify(H.gachaDefaults));
    if (ov.counts) d.levels.forEach(l => { if (ov.counts[l.id]) Object.assign(l.counts, ov.counts[l.id]); });
    if (ov.words) Object.keys(ov.words).forEach(k => { d.words[k] = ov.words[k]; });
    if (ov.slots) {
      d.categories.forEach(c => c.slots.forEach(s => {
        const o = ov.slots[sk(c.id, s.id)];
        if (o) Object.keys(o).forEach(f => { s[f] = o[f]; });
      }));
    }
    cache = d;
    return d;
  };

  /* ---- 読み込んだデータ(ZIPなど)を安全な形に整える ---- */
  function strList(a, max) {
    if (!Array.isArray(a)) return null;
    return a.filter(x => typeof x === 'string').map(x => x.trim().slice(0, 80)).filter(Boolean).slice(0, max || 1000);
  }
  function levelLists(o) {
    if (!o || typeof o !== 'object') return null;
    const out = {};
    ['yurui', 'futsu', 'oni'].forEach(l => { const v = strList(o[l]); if (v) out[l] = v; });
    return out;
  }
  function sanitize(o) {
    const out = {};
    if (!o || typeof o !== 'object') return out;
    if (o.slots && typeof o.slots === 'object') {
      out.slots = {};
      Object.keys(o.slots).forEach(k => {
        if (!/^[a-z]+\.[a-z]+$/.test(k)) return;
        const s = o.slots[k], r = {};
        if (!s || typeof s !== 'object') return;
        if (s.items) r.items = levelLists(s.items);
        if (s.scales) r.scales = levelLists(s.scales);
        if (s.roots) r.roots = strList(s.roots, 24);
        if (typeof s.weight === 'number' && isFinite(s.weight)) r.weight = Math.max(0, Math.min(9, Math.round(s.weight)));
        if (Array.isArray(s.templates)) {
          r.templates = s.templates.filter(t => t && typeof t.t === 'string' && t.t.trim())
            .map(t => ({ t: t.t.trim().slice(0, 80), w: Math.max(1, Math.min(20, Math.round(Number(t.w) || 1))) })).slice(0, 200);
        }
        if (s.range && typeof s.range === 'object') {
          r.range = {};
          ['yurui', 'futsu', 'oni'].forEach(l => {
            const v = s.range[l];
            if (Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && isFinite(n))) {
              const lo = Math.max(20, Math.min(400, v[0])), hi = Math.max(lo, Math.min(400, v[1]));
              r.range[l] = [lo, hi, Math.max(1, Math.min(50, v[2]))];
            }
          });
        }
        Object.keys(r).forEach(f => { if (r[f] == null) delete r[f]; });
        if (Object.keys(r).length) out.slots[k] = r;
      });
    }
    if (o.words && typeof o.words === 'object') {
      out.words = {};
      Object.keys(o.words).forEach(k => { if (/^[a-z]+$/.test(k)) { const v = strList(o.words[k]); if (v) out.words[k] = v; } });
    }
    if (o.counts && typeof o.counts === 'object') {
      out.counts = {};
      ['yurui', 'futsu', 'oni'].forEach(l => {
        const c = o.counts[l];
        if (!c || typeof c !== 'object') return;
        out.counts[l] = {};
        ['music', 'time', 'theme'].forEach(cat => {
          if (typeof c[cat] === 'number' && isFinite(c[cat])) out.counts[l][cat] = Math.max(0, Math.min(8, Math.round(c[cat])));
        });
      });
    }
    const tags = strList(o.tags, 60);
    if (tags) out.tags = tags.map(U.normTag).filter(Boolean);
    const boot = strList(o.boot, 200);
    if (boot) out.boot = boot;
    if (typeof o.at === 'number') out.at = o.at;
    return out;
  }
  C.sanitize = sanitize;

  H.custom = C;
})(window.H);
