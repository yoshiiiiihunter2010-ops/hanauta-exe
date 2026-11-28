/*
 * db.js — 端末内の保存庫(IndexedDB)とのやりとり
 *
 *   保存庫の中には4つの「引き出し」があります:
 *     ideas  … 録音の情報(日時・長さ・メモ・タグ・★・縛り など)
 *     audio  … 録音の音そのもの(WAVファイルの中身)
 *     drafts … 録音中の「書きかけ」。途中で落ちても音を失わないための一時置き場
 *     kv     … 設定などの小物
 *
 *   ここに入るデータは、この端末のこのブラウザの中だけにあり、ネットには送られません。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const NAME = 'hanauta-exe';
  const VERSION = 1;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('このブラウザでは保存機能(IndexedDB)が使えません')); return; }
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('ideas')) {
          db.createObjectStore('ideas', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
        }
        if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'k' });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  // 1回分の読み書きをまとめて行う。body が IDBRequest を返したら、その結果を返す。
  function run(names, mode, body) {
    return open().then(db => new Promise((resolve, reject) => {
      const list = [].concat(names);
      const t = db.transaction(list, mode);
      const s = {};
      list.forEach(n => { s[n] = t.objectStore(n); });
      let out;
      try { out = body(s); } catch (e) { try { t.abort(); } catch (_) { /* noop */ } reject(e); return; }
      t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('保存が中断されました'));
    }));
  }

  const pad6 = n => String(n).padStart(6, '0');

  H.db = {
    open,
    allIdeas: () => run('ideas', 'readonly', s => s.ideas.getAll()),
    putIdea: idea => run('ideas', 'readwrite', s => { s.ideas.put(idea); }),
    saveRecording: (idea, wav) => run(['ideas', 'audio'], 'readwrite', s => {
      s.ideas.put(idea);
      s.audio.put({ id: idea.id, wav });
    }),
    getAudio: id => run('audio', 'readonly', s => s.audio.get(id)).then(r => (r ? r.wav : null)),
    deleteIdea: id => run(['ideas', 'audio'], 'readwrite', s => { s.ideas.delete(id); s.audio.delete(id); }),

    // 録音中の書きかけ
    putDraftChunk: (draftId, seq, pcm, meta) => run('drafts', 'readwrite', s => {
      s.drafts.put({ key: draftId + ':' + pad6(seq), draftId, seq, pcm });
      s.drafts.put({ key: draftId + ':meta', draftId, meta, updatedAt: Date.now() });
    }),
    allDrafts: () => run('drafts', 'readonly', s => s.drafts.getAll()),
    deleteDraft: draftId => run('drafts', 'readwrite', s => {
      s.drafts.delete(IDBKeyRange.bound(draftId + ':', draftId + ':￿'));
    }),

    kvGet: k => run('kv', 'readonly', s => s.kv.get(k)).then(r => (r ? r.v : undefined)),
    kvSet: (k, v) => run('kv', 'readwrite', s => { s.kv.put({ k, v }); })
  };

  /* ---------- アイデア一覧(画面どうしで共有する控え) ---------- */
  const listeners = [];
  function sortDesc(a, b) { return b.createdAt - a.createdAt; }
  function emit(kind, id) { listeners.forEach(fn => { try { fn(kind, id); } catch (e) { console.error(e); } }); }

  H.ideas = {
    list: [],
    onChange: fn => { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
    load: async function () {
      const all = await H.db.allIdeas();
      all.sort(sortDesc);
      this.list = all;
      emit('load');
    },
    get: function (id) { return this.list.find(i => i.id === id) || null; },
    has: function (id) { return this.list.some(i => i.id === id); },
    add: async function (idea, wav) {
      await H.db.saveRecording(idea, wav);
      this.list = this.list.filter(i => i.id !== idea.id);
      this.list.push(idea);
      this.list.sort(sortDesc);
      emit('add', idea.id);
    },
    update: async function (idea, opts) {
      // メモ・タグ・★などを変えた日時(読み込み時に、どちらが新しいか判断するのに使う)
      if (!(opts && (opts.silent || opts.keepUpdatedAt))) idea.updatedAt = Date.now();
      await H.db.putIdea(idea);
      const i = this.list.findIndex(x => x.id === idea.id);
      if (i >= 0) this.list[i] = idea;
      if (!(opts && opts.silent)) emit('update', idea.id);
    },
    remove: async function (id) {
      await H.db.deleteIdea(id);
      this.list = this.list.filter(i => i.id !== id);
      emit('remove', id);
    },
    // 使われているタグ(多い順)
    usedTags: function () {
      const count = {};
      this.list.forEach(i => (i.tags || []).forEach(t => { count[t] = (count[t] || 0) + 1; }));
      return Object.keys(count).sort((a, b) => count[b] - count[a]);
    }
  };

  /* ---------- 保存容量 ---------- */
  H.storageInfo = async function () {
    const info = { usage: null, quota: null, persisted: null, own: 0, totalSec: 0 };
    H.ideas.list.forEach(i => { info.own += i.size || 0; info.totalSec += i.duration || 0; });
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        info.usage = e.usage; info.quota = e.quota;
      }
    } catch (e) { /* 取得できない環境もある */ }
    try {
      if (navigator.storage && navigator.storage.persisted) info.persisted = await navigator.storage.persisted();
    } catch (e) { /* noop */ }
    return info;
  };
  // 「容量が足りなくなっても勝手に消さないで」とブラウザにお願いする
  H.requestPersist = async function () {
    try {
      if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
    } catch (e) { /* noop */ }
    return false;
  };
})(window.H);
