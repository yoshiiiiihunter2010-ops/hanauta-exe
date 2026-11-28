/*
 * wav.js — WAVファイルを作る
 *   録音した音(数字の列)に「これはWAVです、1秒に何回の細かさです」という
 *   見出し(ヘッダー)を付けて、どのDAWでも読めるファイルの形にします。
 *   形式:モノラル / 16bit
 */
window.H = window.H || {};

(function (H) {
  'use strict';

  function writeStr(view, offset, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  }

  H.wav = {
    // -1〜1 の小数 → 16bit の整数
    floatToInt16: function (f32) {
      const out = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) {
        let s = f32[i];
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return out;
    },

    // 16bit の音のかたまり(複数)→ WAVファイルの中身(ArrayBuffer)
    encode: function (chunks, sampleRate) {
      let n = 0;
      chunks.forEach(c => { n += c.length; });
      const buf = new ArrayBuffer(44 + n * 2);
      const v = new DataView(buf);
      writeStr(v, 0, 'RIFF');
      v.setUint32(4, 36 + n * 2, true);
      writeStr(v, 8, 'WAVE');
      writeStr(v, 12, 'fmt ');
      v.setUint32(16, 16, true);          // fmt の長さ
      v.setUint16(20, 1, true);           // PCM
      v.setUint16(22, 1, true);           // モノラル
      v.setUint32(24, sampleRate, true);
      v.setUint32(28, sampleRate * 2, true);
      v.setUint16(32, 2, true);
      v.setUint16(34, 16, true);          // 16bit
      writeStr(v, 36, 'data');
      v.setUint32(40, n * 2, true);
      const out = new Int16Array(buf, 44, n);
      let o = 0;
      chunks.forEach(c => { out.set(c, o); o += c.length; });
      return buf;
    },

    // ごく短い無音(iPhoneで再生を「解錠」するのに使う)
    silentBlobURL: function () {
      return URL.createObjectURL(new Blob([H.wav.encode([new Int16Array(800)], 8000)], { type: 'audio/wav' }));
    }
  };
})(window.H);
