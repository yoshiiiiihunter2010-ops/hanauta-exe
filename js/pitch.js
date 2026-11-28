/*
 * pitch.js — 鼻歌から「音の高さ」を読み取って、音符に区切る/キーを推定する
 *
 *   しくみ(例え話):
 *     1. 録音を 1/100 秒ずつ細かく切って、それぞれ「いま何Hzで鳴っているか」を調べます(YIN という方法)。
 *        波の形を少しずらして元と重ね、いちばんピッタリ重なる「ずらし幅」= 1周期の長さ を探すイメージです。
 *     2. 高さがしばらく同じところを1つの音符にまとめます。高さが変わった所と、
 *        音量がいったん下がった所(「ダ・ダ・ダ」の切れ目)で区切ります。
 *     3. 短すぎる音や、雑音っぽい部分(高さがはっきりしない所)は捨てます。
 *     4. 鼻歌全体が少し低め/高めにずれていても、そのずれを差し引いてから音名を決めます。
 *     5. 出てきた音の「使われ方の分布」を、長調・短調の典型的な分布と比べてキーを推定します。
 */
window.H = window.H || {};

(function (H) {
  'use strict';
  const P = {};

  /* ---------- WAV を読む(16bit PCM) ---------- */
  P.readWav = function (buf) {
    const v = new DataView(buf);
    const tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    if (buf.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('WAVファイルではありません');
    let o = 12, fmt = null, data = null;
    while (o + 8 <= buf.byteLength) {
      const id = tag(o), len = v.getUint32(o + 4, true);
      if (id === 'fmt ') fmt = { ch: v.getUint16(o + 10, true), rate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
      else if (id === 'data') { data = { off: o + 8, len: Math.min(len, buf.byteLength - o - 8) }; break; }
      o += 8 + len + (len & 1);
    }
    if (!fmt || !data || fmt.bits !== 16) throw new Error('この形式のWAVには対応していません');
    const frames = Math.floor(data.len / 2 / fmt.ch);
    return { rate: fmt.rate, ch: fmt.ch, frames, pcm: new Int16Array(buf, data.off, frames * fmt.ch) };
  };

  /* ---------- 調べやすい細かさ(約12kHz)に間引く ---------- */
  // 高い音を先に取り除いて(ローパス)、から間引く。モノラルにもする
  P.downsample = function (w) {
    const factor = Math.max(1, Math.round(w.rate / 12000));
    const fc = 0.45 / factor, M = 6 * factor, taps = 2 * M + 1;
    const h = new Float32Array(taps);
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const x = k - M;
      const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      h[k] = sinc * (0.54 - 0.46 * Math.cos(2 * Math.PI * k / (taps - 1)));
      sum += h[k];
    }
    for (let k = 0; k < taps; k++) h[k] /= sum * 32768;
    const n = Math.floor(w.frames / factor), out = new Float32Array(n), pcm = w.pcm, ch = w.ch;
    for (let i = 0; i < n; i++) {
      const c = i * factor;
      let s = 0;
      for (let k = 0; k < taps; k++) {
        const j = c + k - M;
        if (j < 0 || j >= w.frames) continue;
        let val = pcm[j * ch];
        if (ch > 1) { for (let q = 1; q < ch; q++) val += pcm[j * ch + q]; val /= ch; }
        s += val * h[k];
      }
      out[i] = s;
    }
    return { rate: w.rate / factor, data: out };
  };

  /* ---------- YIN で高さを調べる ---------- */
  // 戻り値 track: { hop(秒), t0(最初のフレームの中心の秒), midi(Float32Array、無声はNaN), conf, rms, dur }
  P.analyze = async function (x, rate, onProgress, isCancelled) {
    const W = Math.round(rate * 0.032);
    const tauMin = Math.max(2, Math.floor(rate / 2000));          // 2000Hz(口笛くらい)まで
    const tauMax = Math.min(Math.ceil(rate / 60), W);               // 60Hz(低い男声)まで
    const hop = Math.round(rate * 0.01);
    const n = Math.max(0, Math.floor((x.length - W - tauMax) / hop) + 1);
    const f = new Float32Array(n), conf = new Float32Array(n), rms = new Float32Array(n);
    const d = new Float32Array(tauMax + 2), cm = new Float32Array(tauMax + 2);
    for (let i = 0; i < n; i++) {
      if (i % 200 === 0) {
        if (isCancelled && isCancelled()) throw new Error('cancel');
        if (onProgress) onProgress(i / n);
        await new Promise(r => setTimeout(r, 0)); // 画面を固まらせないよう、ときどき一息つく
      }
      const o = i * hop;
      let e = 0;
      for (let j = 0; j < W; j++) e += x[o + j] * x[o + j];
      rms[i] = Math.sqrt(e / W);
      if (rms[i] < 1e-4) { f[i] = NaN; conf[i] = 1; continue; }
      for (let tau = 1; tau <= tauMax; tau++) {
        let s = 0;
        for (let j = 0; j < W; j++) { const df = x[o + j] - x[o + j + tau]; s += df * df; }
        d[tau] = s;
      }
      let run = 0;
      cm[0] = 1;
      for (let tau = 1; tau <= tauMax; tau++) { run += d[tau]; cm[tau] = run > 0 ? d[tau] * tau / run : 1; }
      let t = -1;
      for (let tau = tauMin; tau <= tauMax; tau++) {
        if (cm[tau] < 0.15) {
          while (tau + 1 <= tauMax && cm[tau + 1] < cm[tau]) tau++;
          t = tau;
          break;
        }
      }
      if (t < 0) {
        t = tauMin;
        for (let tau = tauMin + 1; tau <= tauMax; tau++) if (cm[tau] < cm[t]) t = tau;
      }
      conf[i] = cm[t];
      let tt = t;
      if (t > 1 && t < tauMax) {
        const a = cm[t - 1], b = cm[t], c = cm[t + 1], den = a - 2 * b + c;
        if (den !== 0) tt = t + 0.5 * (a - c) / den;
      }
      f[i] = rate / tt;
    }
    if (onProgress) onProgress(1);

    // 有声(はっきり音程がある)フレームだけ残す
    let maxR = 0;
    for (let i = 0; i < n; i++) if (rms[i] > maxR) maxR = rms[i];
    const floor = Math.max(0.002, maxR * 0.04);
    const midi = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      midi[i] = (conf[i] < 0.25 && rms[i] > floor && f[i] > 55 && f[i] < 2100) ? 69 + 12 * Math.log2(f[i] / 440) : NaN;
    }
    // 1〜2フレームだけの飛び(オクターブ違いなど)をならす(5点の中央値)
    const sm = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (isNaN(midi[i])) { sm[i] = NaN; continue; }
      const w = [];
      for (let k = -2; k <= 2; k++) { const v = midi[i + k]; if (i + k >= 0 && i + k < n && !isNaN(v)) w.push(v); }
      w.sort((a, b) => a - b);
      sm[i] = w[w.length >> 1];
    }
    return { hop: hop / rate, t0: (W / 2) / rate, midi: sm, conf, rms, maxR, dur: x.length / rate };
  };

  /* ---------- 音符に区切る ---------- */
  // 細かさ:細かく / ふつう / 大まかに
  P.DETAIL = {
    fine:   { name: '細かく',   minDur: 0.05, split: 0.6, dip: 0.6 },
    normal: { name: 'ふつう',   minDur: 0.08, split: 0.75, dip: 0.5 },
    rough:  { name: '大まかに', minDur: 0.14, split: 1.0, dip: 0.35 }
  };
  function median(a) { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; }

  P.segment = function (tr, detailId) {
    const D = P.DETAIL[detailId] || P.DETAIL.normal;
    const n = tr.midi.length, hop = tr.hop;
    // 全体の音程のずれ(何セント低め/高めか)を求める
    let sx = 0, sy = 0;
    for (let i = 0; i < n; i++) {
      const m = tr.midi[i];
      if (isNaN(m)) continue;
      const a = 2 * Math.PI * (m - Math.round(m)), w = tr.rms[i];
      sx += Math.cos(a) * w; sy += Math.sin(a) * w;
    }
    const offset = sx || sy ? Math.atan2(sy, sx) / (2 * Math.PI) : 0;

    // 1) 高さの変化で区切る
    const raw = [];
    let cur = null, dev = 0;
    const close = (c, end) => { c.end = end; raw.push(c); };
    for (let i = 0; i < n; i++) {
      const m = tr.midi[i];
      if (isNaN(m)) { if (cur) { close(cur, i); cur = null; } dev = 0; continue; }
      const v = m - offset;
      if (!cur) { cur = { start: i, vals: [v] }; continue; }
      const ref = median(cur.vals.slice(Math.max(0, cur.vals.length - dev - 8), cur.vals.length - dev));
      if (Math.abs(v - ref) > D.split) {
        dev++;
        cur.vals.push(v);
        if (dev >= 3) {
          const moved = cur.vals.splice(cur.vals.length - dev);
          close(cur, i - dev + 1);
          cur = { start: i - dev + 1, vals: moved };
          dev = 0;
        }
      } else { dev = 0; cur.vals.push(v); }
    }
    if (cur) close(cur, n);

    // 2) 音量の谷で区切る(同じ高さの「ダ・ダ・ダ」)
    const minFrames = Math.max(2, Math.round(D.minDur / hop));
    const pieces = [];
    raw.forEach(c => {
      let s = c.start;
      const r = k => (tr.rms[k - 1] + tr.rms[k] + tr.rms[k + 1]) / 3;
      for (let k = c.start + minFrames; k < c.end - minFrames; k++) {
        const here = r(k);
        if (!(here <= r(k - 1) && here <= r(k + 1))) continue;
        let left = 0, right = 0;
        for (let q = s; q < k; q++) left = Math.max(left, tr.rms[q]);
        for (let q = k + 1; q < c.end; q++) right = Math.max(right, tr.rms[q]);
        if (here < D.dip * Math.min(left, right)) {
          pieces.push({ start: s, end: k, dip: s !== c.start });
          s = k + 1;
          k += minFrames;
        }
      }
      pieces.push({ start: s, end: c.end, dip: s !== c.start });
    });

    // 3) 音符にする(短すぎるものは捨てる、同じ高さで隙間のないものはつなぐ)
    const notes = [];
    pieces.forEach(p => {
      if (p.end - p.start < minFrames) return;
      const vals = [];
      let e = 0;
      for (let k = p.start; k < p.end; k++) { if (!isNaN(tr.midi[k])) vals.push(tr.midi[k] - offset); e += tr.rms[k]; }
      if (vals.length < minFrames * 0.6) return;
      const pitch = Math.max(24, Math.min(108, Math.round(median(vals))));
      const ratio = (e / (p.end - p.start)) / (tr.maxR || 1);
      const vel = Math.max(30, Math.min(120, Math.round(45 + 75 * Math.sqrt(ratio))));
      const start = tr.t0 + p.start * hop - hop / 2, end = tr.t0 + (p.end - 1) * hop + hop / 2;
      const prev = notes[notes.length - 1];
      if (prev && prev[2] === pitch && !p.dip && start - prev[1] <= hop * 1.6) { prev[1] = end; return; }
      notes.push([+start.toFixed(3), +end.toFixed(3), pitch, vel]);
    });
    return { notes, tuning: Math.round(offset * 100) };
  };

  /* ---------- キーを推定する(Krumhansl の調性プロファイル) ---------- */
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  P.TONIC = {
    major: ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'],
    minor: ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B']
  };
  function pearson(a, b) {
    const n = a.length;
    let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
    return da && db ? num / Math.sqrt(da * db) : 0;
  }
  P.estimateKey = function (notes) {
    const hist = new Array(12).fill(0);
    notes.forEach(nt => { hist[nt[2] % 12] += (nt[1] - nt[0]) * Math.sqrt(nt[3] / 100); });
    if (notes.length < 3 || !hist.some(v => v > 0)) return [];
    const res = [];
    for (let t = 0; t < 12; t++) {
      [['major', MAJ, 'メジャー'], ['minor', MIN, 'マイナー']].forEach(([mode, prof, jp]) => {
        const rot = hist.map((_, pc) => prof[(pc - t + 12) % 12]);
        res.push({ tonic: t, mode, name: P.TONIC[mode][t] + ' ' + jp, score: +pearson(hist, rot).toFixed(3) });
      });
    }
    res.sort((a, b) => b.score - a.score);
    return res.slice(0, 2);
  };

  // 音名(C4 = 60)
  const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  P.noteName = m => NAMES[m % 12] + (Math.floor(m / 12) - 1);

  H.pitch = P;
})(window.H);
