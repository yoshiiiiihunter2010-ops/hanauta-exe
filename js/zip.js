/*
 * zip.js — ZIPファイルを作る・読む(外部ライブラリなし)
 *
 *   作るときは「圧縮しない」方式(WAVはもともと圧縮がほとんど効かないため)。
 *   読むときは、圧縮なし と 一般的な圧縮(deflate)の両方に対応(Macで作り直したZIPも読めるように)。
 *   大きなファイルでもメモリを使いすぎないよう、読むときは必要な部分だけ切り出して読みます。
 */
window.H = window.H || {};

(function (H) {
  'use strict';

  // 中身が壊れていないかを確かめる数値(CRC32)
  const TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = (c >>> 8) ^ TABLE[(c ^ u8[i]) & 0xff];
    return (c ^ 0xffffffff) >>> 0;
  }
  const dosTime = d => (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = d => ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const enc = new TextEncoder();

  /* ---------- 作る ---------- */
  function create() {
    const parts = [], central = [];
    let offset = 0;
    return {
      // name: ファイル名 / data: Uint8Array / date: 日時
      add(name, data, date) {
        const nameBytes = enc.encode(String(name).normalize('NFC'));
        const d = date || new Date();
        const crc = crc32(data);
        const h = new DataView(new ArrayBuffer(30));
        h.setUint32(0, 0x04034b50, true);
        h.setUint16(4, 20, true);
        h.setUint16(6, 0x0800, true);        // ファイル名はUTF-8
        h.setUint16(8, 0, true);             // 圧縮なし
        h.setUint16(10, dosTime(d), true);
        h.setUint16(12, dosDate(d), true);
        h.setUint32(14, crc, true);
        h.setUint32(18, data.length, true);
        h.setUint32(22, data.length, true);
        h.setUint16(26, nameBytes.length, true);
        h.setUint16(28, 0, true);
        parts.push(h.buffer, nameBytes, data);
        central.push({ nameBytes, crc, size: data.length, offset, time: dosTime(d), date: dosDate(d) });
        offset += 30 + nameBytes.length + data.length;
      },
      get size() { return offset; },
      finish() {
        const cd = [];
        let cdSize = 0;
        central.forEach(e => {
          const h = new DataView(new ArrayBuffer(46));
          h.setUint32(0, 0x02014b50, true);
          h.setUint16(4, 20, true);
          h.setUint16(6, 20, true);
          h.setUint16(8, 0x0800, true);
          h.setUint16(10, 0, true);
          h.setUint16(12, e.time, true);
          h.setUint16(14, e.date, true);
          h.setUint32(16, e.crc, true);
          h.setUint32(20, e.size, true);
          h.setUint32(24, e.size, true);
          h.setUint16(28, e.nameBytes.length, true);
          h.setUint32(42, e.offset, true);
          cd.push(h.buffer, e.nameBytes);
          cdSize += 46 + e.nameBytes.length;
        });
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, central.length, true);
        end.setUint16(10, central.length, true);
        end.setUint32(12, cdSize, true);
        end.setUint32(16, offset, true);
        return new Blob(parts.concat(cd, [end.buffer]), { type: 'application/zip' });
      }
    };
  }

  /* ---------- 読む ---------- */
  async function read(file) {
    const size = file.size;
    if (size < 22) throw new Error('ZIPファイルではありません');
    const tailLen = Math.min(size, 22 + 65535);
    const tail = new Uint8Array(await file.slice(size - tailLen).arrayBuffer());
    let p = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { p = i; break; }
    }
    if (p < 0) throw new Error('ZIPファイルではありません');
    const ev = new DataView(tail.buffer, p);
    const count = ev.getUint16(10, true), cdSize = ev.getUint32(12, true), cdOff = ev.getUint32(16, true);
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const entries = [];
    let q = 0;
    const utf8 = new TextDecoder('utf-8');
    for (let i = 0; i < count; i++) {
      if (cd.getUint32(q, true) !== 0x02014b50) throw new Error('ZIPの目次が壊れています');
      const method = cd.getUint16(q + 10, true);
      const crc = cd.getUint32(q + 16, true);
      const csize = cd.getUint32(q + 20, true), usize = cd.getUint32(q + 24, true);
      const nlen = cd.getUint16(q + 28, true), elen = cd.getUint16(q + 30, true), clen = cd.getUint16(q + 32, true);
      const lho = cd.getUint32(q + 42, true);
      const name = utf8.decode(new Uint8Array(cd.buffer, cd.byteOffset + q + 46, nlen)).normalize('NFC');
      if (!name.endsWith('/') && name.indexOf('__MACOSX/') !== 0) entries.push({ name, method, crc, csize, usize, lho });
      q += 46 + nlen + elen + clen;
    }
    return {
      entries,
      async data(e) {
        const lh = new DataView(await file.slice(e.lho, e.lho + 30).arrayBuffer());
        if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('ZIPの中身が壊れています');
        const start = e.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const raw = file.slice(start, start + e.csize);
        let u8;
        if (e.method === 0) u8 = new Uint8Array(await raw.arrayBuffer());
        else if (e.method === 8 && window.DecompressionStream) {
          u8 = new Uint8Array(await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
        } else throw new Error('この圧縮形式には対応していません');
        if (crc32(u8) !== e.crc) throw new Error('「' + e.name + '」が壊れています');
        return u8;
      }
    };
  }

  // ZIPではなく、ファイルをまとめて選んだ場合も同じ形で扱えるようにする
  function fromFiles(files) {
    const entries = Array.from(files).map(f => ({ name: f.name.normalize('NFC'), file: f }));
    return { entries, async data(e) { return new Uint8Array(await e.file.arrayBuffer()); } };
  }

  H.zip = { create, read, fromFiles, crc32 };
})(window.H);
