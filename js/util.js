/*
 * util.js — いろんな画面で使う「便利道具」
 *   画面部品の作成、日付や時間の表示、確認ダイアログ、お知らせ(トースト)など
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = {};

  /* ---------- 画面部品をつくる ---------- */
  // U.el('button', { class: 'btn', on: { click: fn } }, '押す')
  U.el = function (tag, props) {
    const n = document.createElement(tag);
    if (props) {
      for (const k in props) {
        const v = props[k];
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'on') { for (const ev in v) n.addEventListener(ev, v[ev]); }
        else if (k === 'style') n.style.cssText = v;
        else if (k === 'dataset') Object.assign(n.dataset, v);
        else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden') n[k] = v;
        else n.setAttribute(k, v === true ? '' : v);
      }
    }
    for (let i = 2; i < arguments.length; i++) U.append(n, arguments[i]);
    return n;
  };
  U.append = function (parent, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) { kid.forEach(k => U.append(parent, k)); return; }
    parent.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  };
  // 「鼻歌.exe」の「.」の後ろが空きすぎないように、点だけ別の部品にする
  U.exe = function (text) {
    const s = String(text), m = /\.([a-z]{2,4})$/.exec(s);
    if (!m) return s;
    return [s.slice(0, m.index), U.el('span', { class: 'exe-dot' }, '.'), m[1]];
  };
  U.clear = function (n) { while (n.firstChild) n.removeChild(n.firstChild); return n; };
  U.$ = (sel, root) => (root || document).querySelector(sel);

  /* ---------- 日付・時間の表示 ---------- */
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const pad = n => String(n).padStart(2, '0');
  U.pad = pad;
  // 2026/11/28(土) 14:32
  U.fmtDate = function (ms) {
    const d = new Date(ms);
    return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) +
      '(' + WD[d.getDay()] + ') ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  };
  // 11/28(土) 14:32 (今年以外は年も付ける)
  U.fmtShort = function (ms) {
    const d = new Date(ms);
    const y = d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + '/' : '';
    return y + (d.getMonth() + 1) + '/' + d.getDate() + '(' + WD[d.getDay()] + ') ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes());
  };
  // 秒 → 0:42 / 12:05 / 1:02:03
  U.fmtDur = function (sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
    return h ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  };
  // 秒 → 00:12.3 (録音中の表示用)
  U.fmtLcd = function (sec) {
    sec = Math.max(0, sec || 0);
    const m = Math.floor(sec / 60), s = Math.floor(sec) % 60, t = Math.floor(sec * 10) % 10;
    return pad(m) + ':' + pad(s) + '.' + t;
  };
  U.fmtBytes = function (n) {
    if (n == null) return '?';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB';
  };

  /* ---------- ランダム ---------- */
  U.rand = arr => arr[Math.floor(Math.random() * arr.length)];
  U.randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  U.pickWeighted = function (arr, wfn) {
    let sum = 0;
    const ws = arr.map(x => { const w = Math.max(0, wfn(x)); sum += w; return w; });
    if (sum <= 0) return U.rand(arr);
    let r = Math.random() * sum;
    for (let i = 0; i < arr.length; i++) { r -= ws[i]; if (r < 0) return arr[i]; }
    return arr[arr.length - 1];
  };
  U.uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  };

  /* ---------- その他 ---------- */
  U.debounce = function (fn, ms) {
    let t; return function () { const a = arguments; clearTimeout(t); t = setTimeout(() => fn.apply(null, a), ms); };
  };
  U.normTag = s => String(s || '').replace(/^[#＃\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 20);

  // 小さな設定(画面の状態など)の保存。録音データは db.js 側。
  U.lsGet = function (k, def) {
    try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch (e) { return def; }
  };
  U.lsSet = function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 保存できなくても動く */ } };

  /* ---------- 端末の種類 ---------- */
  const ua = navigator.userAgent;
  U.isIOS = /iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  U.isStandalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  U.isTouch = window.matchMedia ? matchMedia('(pointer: coarse)').matches : false;
  U.reducedMotion = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)').matches : false;
  U.isTyping = function (t) {
    t = t || document.activeElement;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  };

  /* ---------- お知らせ(トースト) ---------- */
  function layer() { return document.getElementById('layer'); }
  U.toast = function (msg, ms) {
    const t = U.el('div', { class: 'toast', role: 'status' }, msg);
    layer().appendChild(t);
    requestAnimationFrame(() => t.classList.add('is-in'));
    setTimeout(() => { t.classList.remove('is-in'); setTimeout(() => t.remove(), 300); }, ms || 2600);
  };

  /* ---------- ダイアログ(90年代風の小窓) ---------- */
  const stack = [];
  U.openDialog = function (o) {
    const overlay = U.el('div', { class: 'overlay' });
    const win = U.el('div', { class: 'win dialog ' + (o.className || ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title });
    let closed = false;
    const api = { close, el: win };
    function close(reason) {
      if (closed) return;
      closed = true;
      overlay.classList.remove('is-in');
      setTimeout(() => overlay.remove(), 120);
      const i = stack.indexOf(api);
      if (i >= 0) stack.splice(i, 1);
      if (o.onClose) o.onClose(reason);
    }
    const title = U.el('div', { class: 'win-title' },
      U.el('span', { class: 'win-title-text' }, U.exe(o.title)),
      U.el('button', { class: 'ctl', type: 'button', 'aria-label': '閉じる', on: { click: () => close('x') } }, H.icon('close')));
    const body = U.el('div', { class: 'win-body' }, o.body);
    win.appendChild(title);
    win.appendChild(body);
    api.body = body;
    if (o.buttons && o.buttons.length) {
      const foot = U.el('div', { class: 'dialog-foot' });
      o.buttons.forEach(b => {
        const btn = U.el('button', {
          class: 'btn ' + (b.class || ''), type: 'button',
          on: { click: () => (b.onClick ? b.onClick(api) : close(b.value)) }
        }, b.label);
        if (b.id) api[b.id] = btn;
        foot.appendChild(btn);
      });
      win.appendChild(foot);
      api.foot = foot;
    }
    overlay.appendChild(win);
    overlay.addEventListener('click', e => { if (e.target === overlay && o.closeOnBackdrop !== false) close('backdrop'); });
    layer().appendChild(overlay);
    stack.push(api);
    requestAnimationFrame(() => overlay.classList.add('is-in'));
    // キーボード操作用に最初のボタンへ
    setTimeout(() => {
      const f = win.querySelector('[data-autofocus]') || (api.foot && api.foot.lastChild);
      if (f && !(U.isTouch && f.tagName === 'INPUT')) f.focus({ preventScroll: true });
    }, 30);
    return api;
  };
  U.dialogOpen = () => stack.length > 0;
  U.closeTopDialog = () => { if (stack.length) stack[stack.length - 1].close('esc'); };

  U.confirm = function (o) {
    return new Promise(res => {
      U.openDialog({
        title: o.title || '確認',
        body: U.el('p', { class: 'msg' }, o.message),
        buttons: [
          { label: o.cancel || 'やめる', value: false },
          { label: o.ok || 'OK', value: true, class: o.danger ? 'danger' : 'primary' }
        ],
        onClose: r => res(r === true)
      });
    });
  };
  U.alert = function (o) {
    return new Promise(res => {
      U.openDialog({
        title: o.title || 'お知らせ',
        body: o.body || U.el('p', { class: 'msg' }, o.message),
        buttons: [{ label: o.ok || 'OK', value: true, class: 'primary' }],
        onClose: () => res()
      });
    });
  };

  H.util = U;
})(window.H);
