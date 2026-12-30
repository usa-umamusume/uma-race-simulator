// vtグラフ（速度-時間グラフ）の集計変換と Canvas 描画。
// エンジンが返す vtGraph（0.25秒ビン × 着順区分の平均速度 m/s と
// 走行中試行数）と、スキル別 timeBins（0.25秒ビン × 積分量合計 m）を
// 受け取る。外部ライブラリは使わない。
// 旧 bashin-graph.mjs（バ身収益グラフ）の置き換え（2026-12-30）。

export const VT_CLASSES = [
  { key: "all", label: "全体", color: "#28A959" },
  { key: "rank1", label: "1着", color: "#B82720" },
  { key: "rank23", label: "2〜3着", color: "#E8862E" },
  { key: "rank4plus", label: "4着以下", color: "#2E6FB8" },
];

export const VT_BIN_SEC = 0.25;

// vtGraph がカバーする時間（秒）。ビン数 × ビン幅
export function vtDurationSec(vtGraph) {
  if (!vtGraph) return 0;
  const len = vtGraph.classes?.all?.avg?.length ?? 0;
  return len * (vtGraph.binWidthSec ?? VT_BIN_SEC);
}

// スライダーの最大開始位置（秒）: 1秒窓が収まる範囲で 0.5秒刻みに切り下げ
export function vtMaxWinStart(vtGraph) {
  const dur = vtDurationSec(vtGraph);
  return Math.max(0, Math.floor((dur - 1) / 0.5) * 0.5);
}

// 縦軸の下限（m/s）。本人の指定で 15 に固定する（第13弾）。
// 上限は現行どおりデータ最大値からの自動調整
export const VT_Y_MIN = 15;

// グラフの系列データを作る。
// 戻り値: { times: number[], series: { all: (number|null)[], ... },
//           yMin, yMax, durationSec }
// series の null は「その区分の走行中試行が無いビン」で線を引かない
export function buildVtSeries(vtGraph) {
  if (!vtGraph) return null;
  const binW = vtGraph.binWidthSec ?? VT_BIN_SEC;
  const len = vtGraph.classes?.all?.avg?.length ?? 0;
  const times = Array.from({ length: len }, (_, i) => i * binW);
  const series = {};
  let max = -Infinity;
  for (const { key } of VT_CLASSES) {
    const avg = vtGraph.classes?.[key]?.avg ?? [];
    series[key] = times.map((_, i) => {
      const v = avg[i] ?? null;
      if (v != null && v > max) max = v;
      return v;
    });
  }
  if (!Number.isFinite(max)) max = 30;
  // 下限は VT_Y_MIN に固定し、上限は整数 m/s 境界にそろえて
  // 最低 4 m/s の幅を確保する
  const yMin = VT_Y_MIN;
  const yMax = Math.max(Math.ceil(max + 0.5), yMin + 4);
  return { times, series, yMin, yMax, durationSec: len * binW };
}

// バ身換算の定数（1バ身 = 2.5m。エンジン側 BODY_LENGTH_M と同値）
export const BODY_LENGTH_M = 2.5;

// スキル名タップ時のフィルター表示用: そのスキルの時間ビン別貢献度
// を buildVtSeries と同じ形で返す。
// mode = "dist"（既定）: ビン別貢献度（試行平均 m）の分布
// mode = "cum": 累積（バ身）。時間経過で合計何バ身稼いだかを読む形で、
// 右端の値はスキル表の「貢献度」列（総貢献度・バ身）と一致する
// timeBins の無いスキルは全ビン 0（=積分貢献なし）として扱う。
// 縦軸は 0 起点で、最大値に合わせて 0.5 刻みで切り上げる
export function buildSkillTimeSeries(skill, trials, durationSec, mode = "dist") {
  const tb = skill?.timeBins ?? null;
  const binW = tb?.binWidthSec ?? VT_BIN_SEC;
  const len = Math.max(0, Math.round((durationSec ?? 0) / binW));
  const times = Array.from({ length: len }, (_, i) => i * binW);
  const per = times.map((_, i) => (tb && trials ? (tb.sumsM?.[i] ?? 0) / trials : 0));
  let vals = per;
  if (mode === "cum") {
    let acc = 0;
    vals = per.map((v) => (acc += v) / BODY_LENGTH_M);
  }
  let max = 0;
  for (const v of vals) if (v > max) max = v;
  const yMax = max > 0 ? Math.max(0.5, Math.ceil(max * 2) / 2) : 1;
  return { times, series: { all: vals }, yMin: 0, yMax, durationSec: len * binW };
}

// 差分バンド（A）: 2系列が両方そろっている連続区間を
// [開始, 終了] のインデックス範囲の配列で返す。帯として塗れるよう
// 2点以上ある区間だけを対象にする
export function diffBandSegments(seriesA, seriesB) {
  const segs = [];
  const n = Math.min(seriesA?.length ?? 0, seriesB?.length ?? 0);
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const ok = i < n && seriesA[i] != null && seriesB[i] != null;
    if (ok && start < 0) start = i;
    if (!ok && start >= 0) {
      if (i - 1 > start) segs.push([start, i - 1]);
      start = -1;
    }
  }
  return segs;
}

// 窓 [winStartSec, winStartSec + 1s) 内のスキル貢献度（試行平均 m）。
// timeBins を持たないスキル（積分型の対象外）は null を返す。
// 窓は 0.25秒ビン 4 個分（ビン幅が異なる場合は 1秒分に換算する）
export function windowContributionM(skill, trials, winStartSec) {
  const tb = skill?.timeBins;
  if (!tb || !trials) return null;
  const binW = tb.binWidthSec ?? VT_BIN_SEC;
  const first = Math.max(0, Math.round(winStartSec / binW));
  const binsPerWindow = Math.max(1, Math.round(1 / binW));
  let sum = 0;
  for (let i = first; i < first + binsPerWindow; i++) sum += tb.sumsM?.[i] ?? 0;
  return sum / trials;
}

// Canvas へ描画する。winStart（秒）を渡すと、その 1秒窓を薄く
// シェーディングして両端に線を引く
export function drawVtGraph(canvas, data, { winStart = null } = {}) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 340;
  const cssH = 190;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.height = `${cssH}px`;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const W = cssW;
  const H = cssH;
  const padL = 30;
  const padR = 8;
  const padT = 8;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const dur = Math.max(data.durationSec, 1);
  const x = (t) => padL + (t / dur) * plotW;
  const y = (v) => padT + plotH - ((v - data.yMin) / (data.yMax - data.yMin)) * plotH;

  ctx.clearRect(0, 0, W, H);
  ctx.font = "10px sans-serif";

  // 選択中の 1秒窓のシェーディング（グリッドより先に敷く）
  if (winStart != null) {
    ctx.fillStyle = "rgba(184, 39, 32, 0.07)";
    ctx.fillRect(x(winStart), padT, x(winStart + 1) - x(winStart), plotH);
  }

  // 横グリッドと縦軸ラベル（4分割）
  ctx.strokeStyle = "#ddd";
  ctx.fillStyle = "#777";
  ctx.lineWidth = 1;
  const yStep = (data.yMax - data.yMin) / 4;
  const yDec = data.yMax - data.yMin >= 5 ? 0 : 1;
  for (let i = 0; i <= 4; i++) {
    const v = data.yMin + yStep * i;
    const yy = y(v);
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(W - padR, yy);
    ctx.stroke();
    ctx.textAlign = "right";
    ctx.fillText(v.toFixed(yDec), padL - 4, yy + 3);
  }
  // 横軸ラベル（秒）。ラベルが 12 個程度に収まる刻みを選ぶ
  const step = [5, 10, 15, 20, 30, 60].find((s) => dur / s <= 12) ?? 60;
  ctx.textAlign = "center";
  for (let t = 0; t <= dur; t += step) {
    ctx.fillText(`${t}`, x(t), H - 6);
  }
  ctx.fillText("s", W - padR, H - 6);

  // 系列（走行中試行が無いビンは null で線を切る）。
  // 縦軸下限（15 m/s）未満の値はプロット領域外へはみ出さないよう
  // プロット矩形でクリップする
  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, plotW, plotH);
  ctx.clip();
  // 差分バンド（テスト版A）: 1着と4着以下の線の間を薄く塗り、
  // 差が開く区間（=負け区間）が一目で分かるようにする。両系列が
  // ある通常表示のときだけ、線の下に常時表示する（切替なし）。
  // 色は赤と青の中間の紫系を薄く敷く
  const r1 = data.series.rank1;
  const r4 = data.series.rank4plus;
  if (r1 && r4) {
    ctx.fillStyle = "rgba(115, 75, 108, 0.14)";
    for (const [a, b] of diffBandSegments(r1, r4)) {
      ctx.beginPath();
      for (let i = a; i <= b; i++) {
        const xx = x(data.times[i]);
        const yy = y(r1[i]);
        if (i === a) ctx.moveTo(xx, yy);
        else ctx.lineTo(xx, yy);
      }
      for (let i = b; i >= a; i--) ctx.lineTo(x(data.times[i]), y(r4[i]));
      ctx.closePath();
      ctx.fill();
    }
  }
  for (const { key, color } of VT_CLASSES) {
    const pts = data.series[key];
    if (!pts || pts.every((v) => v == null)) continue;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let started = false;
    pts.forEach((v, i) => {
      if (v == null) {
        started = false;
        return;
      }
      const xx = x(data.times[i]);
      const yy = y(v);
      if (!started) {
        ctx.moveTo(xx, yy);
        started = true;
      } else ctx.lineTo(xx, yy);
    });
    ctx.stroke();
  }
  ctx.restore();
  // 窓の両端線
  if (winStart != null) {
    ctx.strokeStyle = "#B82720";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const t of [winStart, winStart + 1]) {
      ctx.beginPath();
      ctx.moveTo(x(t), padT);
      ctx.lineTo(x(t), padT + plotH);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
}
