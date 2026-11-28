/*
 * transfer.js — 書き出し・読み込み・バックアップのお知らせ
 *
 *   書き出し
 *     ・1件 → WAVファイル(DAWにそのままドラッグ&ドロップできる)
 *     ・複数/全部 → ZIP(WAV + 「アイデア一覧.txt」 + 読み込み用の「hanauta.json」)
 *     ・iPhoneは共有シート(AirDrop・ファイルに保存・iCloud Drive)、Macは普通のダウンロード
 *   読み込み
 *     ・書き出したZIP(または展開したフォルダの中身)から、録音・メモ・タグ・縛りを復元
 *     ・同じ録音(同じID)は二重に取り込まない。メモなどの上書きは、選んだときだけ
 *
 *   ファイル名の例:2026-11-28_1432_サビ候補_雨の帰り道.wav
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const U = H.util;
  const T = {};
  const DAY = 864e5;
  const BACKUP_KEY = 'hanauta.lastBackup';
  const SNOOZE_KEY = 'hanauta.backupSnooze';
  const IOS_BIG = 300 * 1024 * 1024; // iPhoneで一度に書き出すと重くなる目安

  // 段階5以降で「一緒に書き出すファイル」(MIDIなど)を足すための差し込み口
  // 関数(idea, base) → Promise<[{ name, data: Uint8Array }]>
  T.extras = [];

  /* ---------- ファイル名 ---------- */
  function safe(s, max) {
    return String(s || '').normalize('NFC')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[\\/:*?"<>|#%&{}$!'@`=+^~]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[._]+|[._]+$/g, '')
      .slice(0, max);
  }
  T.baseName = function (i) {
    const d = new Date(i.createdAt), p = U.pad;
    const parts = [d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()), p(d.getHours()) + p(d.getMinutes())];
    const tag = safe((i.tags || [])[0], 12);
    if (tag) parts.push(tag);
    const memo = safe(i.memo, 20);
    if (memo) parts.push(memo);
    return parts.join('_');
  };
  // 同じ名前が重なったら _2, _3 … を付ける
  function uniqueNames(list) {
    const used = {}, out = {};
    list.forEach(i => {
      const b = T.baseName(i);
      let name = b, n = 2;
      while (used[name.toLowerCase()]) name = b + '_' + (n++);
      used[name.toLowerCase()] = true;
      out[i.id] = name;
    });
    return out;
  }
  function stamp(ms) {
    const d = new Date(ms), p = U.pad;
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
  }

  /* ---------- 渡し方:iPhoneは共有シート、Macはダウンロード ---------- */
  T.usesShare = () => U.isIOS && !!navigator.canShare;
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = U.el('a', { href: url, download: name, style: 'display:none' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  // ※ ボタンを押した瞬間に呼ぶこと(iPhoneの共有シートはタップの直後でないと開けない)
  T.deliver = async function (blob, name, type) {
    const file = new File([blob], name, { type });
    if (T.usesShare() && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return 'shared';
      } catch (e) {
        if (e && e.name === 'AbortError') return 'cancel';
        if (e && e.name === 'NotAllowedError') { U.toast('もう一度ボタンを押してください'); return 'cancel'; }
        console.warn(e);
      }
    }
    download(blob, name);
    return 'downloaded';
  };

  /* ---------- 1件をWAVで(buf は先に読み込んでおいたWAVの中身) ---------- */
  T.exportOne = function (idea, buf) {
    return T.deliver(new Blob([buf], { type: 'audio/wav' }), T.baseName(idea) + '.wav', 'audio/wav');
  };

  /* ---------- テキスト(アイデア一覧.txt) ---------- */
  function ideaText(i, files) {
    const L = [];
    L.push('■ ' + files.join(' / '));
    L.push('  日時:' + U.fmtDate(i.createdAt) + '  長さ:' + U.fmtDur(i.duration) + (i.fav ? '  ★' : ''));
    if (i.memo) L.push('  メモ:' + i.memo);
    if (i.tags && i.tags.length) L.push('  タグ:' + i.tags.map(t => '#' + t).join(' '));
    if (i.source === 'retro') L.push('  種類:さかのぼり録音(押す前の ' + U.fmtDur(i.retroSec || 0) + ' を含む)');
    if (i.source === 'recovered') L.push('  種類:中断から復元した録音');
    if (i.midi && i.midi.notes && i.midi.notes.length) {
      const k = (i.midi.key || []).map(x => x.name + '?').join(' / ');
      L.push('  MIDI:BPM ' + i.midi.bpm + ' ・ クオンタイズ ' + ({ none: 'なし', 8: '8分', 16: '16分' }[i.midi.quant] || '') + (k ? ' ・ 推定キー ' + k : ''));
    }
    if (i.constraints) {
      L.push('  縛り(' + (i.constraints.levelName || '') + '):');
      i.constraints.items.forEach(x => L.push('    ' + x.name + ':' + x.text));
    }
    return L.join('\n');
  }

  /* ---------- 複数をZIPで ---------- */
  T.exportZip = async function (ideas, opts) {
    opts = opts || {};
    const list = ideas.slice().sort((a, b) => a.createdAt - b.createdAt);
    if (!list.length) { U.toast('書き出すアイデアがありません'); return false; }
    let total = 0;
    list.forEach(i => { total += i.size || 0; });
    if (U.isIOS && total > IOS_BIG) {
      const ok = await U.confirm({
        title: '大きな書き出し', ok: 'それでも書き出す',
        message: '合計 ' + U.fmtBytes(total) + ' あります。iPhoneでは一度に書き出すと重くなったり失敗したりすることがあります。うまくいかない場合は「選んで書き出す」で何回かに分けてください。'
      });
      if (!ok) return false;
    }

    let cancelled = false, done = false;
    const status = U.el('p', { class: 'msg' }, '準備しています…');
    const bar = U.el('div', { class: 'prog is-on xfer-bar' }, U.el('i'));
    const action = U.el('div', { class: 'xfer-action' });
    const d = U.openDialog({
      title: '書き出し',
      body: U.el('div', null, status, bar, action),
      buttons: [{ label: '閉じる', value: 'close' }],
      closeOnBackdrop: false,
      onClose: () => { cancelled = true; }
    });
    const setProg = f => { bar.firstChild.style.width = (f * 100).toFixed(1) + '%'; };

    try {
      const names = uniqueNames(list);
      const z = H.zip.create();
      const meta = [], text = [];
      let missing = 0;
      for (let k = 0; k < list.length; k++) {
        if (cancelled) return false;
        const i = list[k];
        status.textContent = '準備しています… ' + (k + 1) + ' / ' + list.length;
        setProg(k / list.length);
        const buf = await H.db.getAudio(i.id);
        if (!buf) { missing++; continue; }
        const base = names[i.id];
        const files = { wav: base + '.wav' };
        z.add(files.wav, new Uint8Array(buf), new Date(i.createdAt));
        for (const fn of T.extras) {
          const extra = await fn(i, base);
          (extra || []).forEach(x => { z.add(x.name, x.data, new Date(i.createdAt)); files[x.name.split('.').pop()] = x.name; });
        }
        meta.push(Object.assign({}, i, { files }));
        text.push(ideaText(i, Object.keys(files).map(k2 => files[k2])));
      }
      const now = Date.now();
      const head = '鼻歌.exe 書き出し ' + U.fmtDate(now) + ' ・ ' + meta.length + '件\n\n';
      z.add('アイデア一覧.txt', enc('﻿' + head + text.join('\n\n') + '\n'), new Date(now));
      const custom = H.custom && !H.custom.isEmpty() ? H.custom.get() : undefined; // 縛りエディタで書き換えた内容も一緒に
      z.add('hanauta.json', enc(JSON.stringify({ app: 'hanauta-exe', format: 1, exportedAt: now, ideas: meta, custom }, null, 1)), new Date(now));
      const blob = z.finish();
      if (cancelled) return false;
      const zipName = 'hanauta_' + stamp(now) + (opts.full ? '_全部' : '_' + meta.length + '件') + '.zip';
      setProg(1);
      status.textContent = '準備ができました:' + meta.length + '件(' + U.fmtBytes(blob.size) + ')' +
        (missing ? ' ※ 音声が見つからない ' + missing + '件は除きました' : '');
      U.clear(action);
      const go = U.el('button', {
        class: 'btn primary big', type: 'button',
        on: {
          click: () => {
            T.deliver(blob, zipName, 'application/zip').then(res => {
              if (res === 'cancel') return;
              done = true;
              if (opts.full) U.lsSet(BACKUP_KEY, now);
              if (H.screens.record.hideBanner) H.screens.record.hideBanner('backup');
              U.toast(res === 'shared' ? '書き出しました' : 'ダウンロードしました(「ダウンロード」フォルダ)');
              d.close('done');
              if (opts.onDone) opts.onDone();
            });
          }
        }
      }, T.usesShare() ? '共有する(AirDrop・ファイルに保存)' : 'ダウンロード');
      action.appendChild(U.el('p', { class: 'muted' }, zipName));
      action.appendChild(go);
      go.focus();
      return true;
    } catch (e) {
      console.error(e);
      status.textContent = '書き出しに失敗しました:' + (e.message || e);
      return false;
    }
  };
  function enc(s) { return new TextEncoder().encode(s); }

  T.exportAll = () => T.exportZip(H.ideas.list, { full: true });

  /* ---------- 読み込み ---------- */
  T.pickImport = function () {
    const input = U.el('input', { type: 'file', accept: '.zip,application/zip,.json,.wav', multiple: true, style: 'display:none' });
    document.body.appendChild(input);
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      input.remove();
      if (!files.length) return;
      const zip = files.length === 1 && /\.zip$/i.test(files[0].name);
      T.importFrom(zip ? files[0] : files, zip);
    });
    input.click();
  };

  const SOURCES = ['tap', 'retro', 'recovered', 'import'];
  // ファイルから来た情報を、安全な形に整える
  function clean(m, size) {
    const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
    const c = m.constraints;
    return {
      id: String(m.id),
      createdAt: num(m.createdAt, Date.now()),
      duration: num(m.duration, 0),
      sampleRate: num(m.sampleRate, 48000),
      size,
      memo: typeof m.memo === 'string' ? m.memo.slice(0, 200) : '',
      tags: Array.isArray(m.tags) ? m.tags.map(U.normTag).filter(Boolean).slice(0, 30) : [],
      fav: !!m.fav,
      constraints: c && Array.isArray(c.items) ? {
        level: String(c.level || ''), levelName: String(c.levelName || ''), at: num(c.at, 0),
        items: c.items.slice(0, 30).map(x => ({ cat: String(x.cat || ''), slot: String(x.slot || ''), name: String(x.name || ''), text: String(x.text || '') }))
      } : null,
      playCount: num(m.playCount, 0),
      lastPlayedAt: num(m.lastPlayedAt, null),
      source: SOURCES.indexOf(m.source) >= 0 ? m.source : 'import',
      retroSec: num(m.retroSec, 0),
      midi: cleanMidi(m.midi),
      updatedAt: num(m.updatedAt, 0),
      v: 1
    };
  }
  function cleanMidi(x) {
    if (!x || !Array.isArray(x.notes)) return null;
    const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
    return {
      bpm: Math.max(30, Math.min(300, num(x.bpm, 120))),
      quant: ['none', '8', '16'].indexOf(x.quant) >= 0 ? x.quant : 'none',
      detail: ['fine', 'normal', 'rough'].indexOf(x.detail) >= 0 ? x.detail : 'normal',
      phase: num(x.phase, null),
      notes: x.notes.slice(0, 20000).filter(n => Array.isArray(n) && n.length >= 4)
        .map(n => [num(n[0], 0), num(n[1], 0), Math.max(0, Math.min(127, Math.round(num(n[2], 60)))), Math.max(1, Math.min(127, Math.round(num(n[3], 90))))]),
      key: Array.isArray(x.key) ? x.key.slice(0, 2).map(k => ({ tonic: Math.round(num(k.tonic, 0)) % 12, mode: k.mode === 'minor' ? 'minor' : 'major', name: String(k.name || ''), score: num(k.score, 0) })) : [],
      tuning: num(x.tuning, 0),
      at: num(x.at, 0)
    };
  }
  const sig = i => [i.memo || '', (i.tags || []).join('\u0001'), !!i.fav, JSON.stringify(i.constraints || null),
    i.midi ? [i.midi.bpm, i.midi.quant, i.midi.notes.length].join(',') : ''].join('\u0002');

  T.importFrom = async function (src, isZip) {
    let z;
    try {
      z = isZip ? await H.zip.read(src) : H.zip.fromFiles(src);
    } catch (e) {
      U.alert({ title: '読み込めませんでした', message: 'ZIPファイルを開けませんでした。(' + (e.message || e) + ')' });
      return;
    }
    const metaEntry = z.entries.find(e => e.name === 'hanauta.json' || /\/hanauta\.json$/.test(e.name));
    if (!metaEntry) {
      U.alert({ title: '読み込めませんでした', message: '鼻歌.exeで書き出したZIPではないようです(中に hanauta.json がありません)。' });
      return;
    }
    let meta;
    try {
      meta = JSON.parse(new TextDecoder().decode(await z.data(metaEntry)));
      if (!meta || meta.app !== 'hanauta-exe' || !Array.isArray(meta.ideas)) throw new Error('形式が違います');
    } catch (e) {
      U.alert({ title: '読み込めませんでした', message: 'hanauta.json を読めませんでした。(' + (e.message || e) + ')' });
      return;
    }
    const prefix = metaEntry.name.slice(0, metaEntry.name.length - 'hanauta.json'.length);
    const byName = {};
    z.entries.forEach(e => { byName[e.name] = e; byName[e.name.split('/').pop()] = byName[e.name.split('/').pop()] || e; });

    // 仕分け:新しい / 同じ / メモなどが違う
    const fresh = [], same = [], differ = [];
    meta.ideas.forEach(m => {
      if (!m || !m.id || !m.files || !m.files.wav) return;
      const local = H.ideas.get(String(m.id)) ||
        H.ideas.list.find(x => x.createdAt === m.createdAt && Math.abs((x.duration || 0) - (m.duration || 0)) < 0.01);
      if (!local) fresh.push(m);
      else if (sig(local) === sig(clean(m, 0))) same.push(m);
      else differ.push({ m, local, zipNewer: (m.updatedAt || 0) > (local.updatedAt || 0) });
    });

    // 確認
    let cb = null;
    const body = U.el('div', null,
      U.el('p', { class: 'msg' }, 'ZIPの中の録音:' + meta.ideas.length + '件' + (meta.exportedAt ? '(' + U.fmtDate(meta.exportedAt) + ' に書き出し)' : '')),
      U.el('ul', { class: 'steps' },
        U.el('li', null, '新しく追加:' + fresh.length + '件'),
        U.el('li', null, 'すでにある(同じ内容):' + same.length + '件 → そのまま'),
        differ.length ? U.el('li', null, 'すでにあるが、メモ・タグ・★・縛りが違う:' + differ.length + '件') : null));
    if (differ.length) {
      cb = U.el('input', { type: 'checkbox' });
      const newer = differ.filter(x => x.zipNewer).length;
      body.appendChild(U.el('label', { class: 'check' }, cb,
        U.el('span', null, '違う ' + differ.length + '件は、ZIPの内容で上書きする' + (newer ? '(うち ' + newer + '件はZIPの方が新しい)' : ''))));
      body.appendChild(U.el('p', { class: 'muted' }, '上書きしても録音の音は変わりません。変わるのはメモ・タグ・★・縛りだけです。チェックしなければ、この端末の内容を残します。'));
    }
    // 縛りエディタの内容(縛りの候補・単語リストなど)が違うか
    let cbCustom = null;
    const strip = o => { const c = Object.assign({}, o); delete c.at; return JSON.stringify(c); };
    const zipCustom = meta.custom ? H.custom.sanitize(meta.custom) : null;
    const customDiff = !!(zipCustom && Object.keys(zipCustom).some(k => k !== 'at') && strip(zipCustom) !== strip(H.custom.get()));
    if (customDiff) {
      cbCustom = U.el('input', { type: 'checkbox' });
      const newer = (zipCustom.at || 0) > (H.custom.get().at || 0);
      body.appendChild(U.el('label', { class: 'check' }, cbCustom,
        U.el('span', null, '縛りの候補・単語リスト・タグの候補・起動画面の文も、ZIPの内容にする' + (newer ? '(ZIPの方が新しい)' : ''))));
      body.appendChild(U.el('p', { class: 'muted' }, 'チェックすると、この端末の縛りエディタで書き換えた内容は、ZIPの内容に置き換わります。'));
    }
    if (!fresh.length && !differ.length && !customDiff) {
      U.alert({ title: '読み込み', message: 'このZIPの録音は、すべて読み込み済みでした。' });
      return;
    }
    const go = await new Promise(res => {
      U.openDialog({
        title: '読み込みの確認', body,
        buttons: [{ label: 'やめる', value: false }, { label: '読み込む', value: true, class: 'primary' }],
        onClose: r => res(r === true)
      });
    });
    if (!go) return;
    const overwrite = !!(cb && cb.checked);
    const takeCustom = !!(cbCustom && cbCustom.checked);

    // 実行
    const status = U.el('p', { class: 'msg' }, '読み込んでいます…');
    const bar = U.el('div', { class: 'prog is-on xfer-bar' }, U.el('i'));
    const pd = U.openDialog({ title: '読み込み中', body: U.el('div', null, status, bar), closeOnBackdrop: false });
    let added = 0, updated = 0;
    const failed = [];
    for (let k = 0; k < fresh.length; k++) {
      const m = fresh[k];
      status.textContent = '読み込んでいます… ' + (k + 1) + ' / ' + fresh.length;
      bar.firstChild.style.width = (100 * k / Math.max(1, fresh.length)).toFixed(1) + '%';
      try {
        const e = byName[prefix + m.files.wav] || byName[m.files.wav];
        if (!e) throw new Error('WAVがありません');
        const u8 = await z.data(e);
        if (u8.length < 44 || String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== 'RIFF') throw new Error('WAVではありません');
        const buf = u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.slice().buffer;
        await H.ideas.add(clean(m, buf.byteLength), buf);
        added++;
      } catch (err) {
        failed.push(m.files.wav + '(' + (err.message || err) + ')');
      }
    }
    if (overwrite) {
      for (const x of differ) {
        const c = clean(x.m, x.local.size);
        const local = H.ideas.get(x.local.id);
        if (!local) continue;
        local.memo = c.memo; local.tags = c.tags; local.fav = c.fav; local.constraints = c.constraints;
        if (c.midi) local.midi = c.midi;
        local.playCount = Math.max(local.playCount || 0, c.playCount);
        local.updatedAt = c.updatedAt || Date.now();
        await H.ideas.update(local, { keepUpdatedAt: true });
        updated++;
      }
    }
    if (takeCustom) H.custom.replaceAll(zipCustom);
    pd.close('done');
    const lines = ['追加:' + added + '件'];
    if (overwrite) lines.push('上書き:' + updated + '件');
    if (takeCustom) lines.push('縛りエディタの内容も読み込みました');
    if (failed.length) lines.push('読めなかったもの:' + failed.length + '件 … ' + failed.slice(0, 3).join('、') + (failed.length > 3 ? ' ほか' : ''));
    U.alert({ title: '読み込みが終わりました', message: lines.join(' / ') });
    if (added) H.requestPersist();
  };

  /* ---------- スタートメニューの「書き出し・読み込み」 ---------- */
  T.openMenu = function () {
    const n = H.ideas.list.length;
    let total = 0;
    H.ideas.list.forEach(i => { total += i.size || 0; });
    const last = U.lsGet(BACKUP_KEY, 0);
    const body = U.el('div', { class: 'xfer-menu' },
      U.el('div', { class: 'lbl' }, '書き出し'),
      U.el('button', { class: 'btn big', type: 'button', disabled: !n, on: { click: () => { d.close('x'); T.exportAll(); } } }, '全部を書き出す(ZIP)'),
      U.el('p', { class: 'muted' }, n + '件・約 ' + U.fmtBytes(total) + ' / 前回のバックアップ:' + (last ? U.fmtDate(last) : 'まだありません')),
      U.el('button', { class: 'btn', type: 'button', disabled: !n, on: { click: () => { d.close('x'); H.app.go('list'); H.screens.list.startSelect(); } } }, '選んで書き出す'),
      U.el('p', { class: 'muted' }, '1件だけWAVで書き出すときは、一覧で録音をタップ →「書き出し」。'),
      U.el('div', { class: 'lbl' }, '読み込み'),
      U.el('button', { class: 'btn', type: 'button', on: { click: () => { d.close('x'); T.pickImport(); } } }, 'ZIPを読み込む'),
      U.el('p', { class: 'muted' }, '別の端末で書き出したZIPから、録音・メモ・タグ・縛りを取り込みます。同じ録音は二重に入りません。ZIPが展開されてしまった場合は、フォルダの中身をまとめて選んでもOK。'));
    const d = U.openDialog({ title: '書き出し・読み込み.exe', body, buttons: [{ label: '閉じる', value: 'close' }] });
  };

  /* ---------- バックアップのお知らせ(控えめに) ---------- */
  T.checkReminder = function () {
    const list = H.ideas.list;
    if (!list.length) return;
    const now = Date.now();
    if (now < U.lsGet(SNOOZE_KEY, 0)) return;
    const last = U.lsGet(BACKUP_KEY, 0);
    const changed = list.filter(i => i.createdAt > last || (i.updatedAt || 0) > last).length;
    if (!changed) return;
    let oldest = now;
    list.forEach(i => { if (i.createdAt < oldest) oldest = i.createdAt; });
    const due = last ? now - last > 14 * DAY : now - oldest > 7 * DAY;
    if (!due) return;
    const text = last
      ? '前回のバックアップから' + Math.floor((now - last) / DAY) + '日(新しい・変更した録音 ' + changed + '件)。'
      : 'まだバックアップがありません(録音 ' + list.length + '件)。';
    H.screens.record.showBanner('backup', [text, U.isIOS ? '念のため「ファイル」などに書き出しておくと安心です。' : '念のため書き出しておくと安心です。'],
    [
      { label: '全部を書き出す', class: 'primary', onClick: () => T.exportAll() },
      { label: 'あとで', onClick: () => U.lsSet(SNOOZE_KEY, now + 7 * DAY) }
    ]);
  };

  H.transfer = T;
})(window.H);
