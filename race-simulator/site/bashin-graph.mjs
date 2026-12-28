// バ身収益グラフ（bashin-revenue-graph-spec-2026-12-28.md）の集計変換と
// Canvas 描画。エンジンが返す revenue（スキル別・10mビン × 着順区分の
// 積分量合計 m と区分ごとの試行数）を受け取り、移動窓（中心 ±25m、
// 10m刻み）への変換・累積化・描画を行う。外部ライブラリは使わない。

export const REV_CLASSES = [
  { key: "all", label: "全体", color: "#28A959" },
  { key: "rank1", label: "1着", color: "#B82720" },
  { key: "rank23", label: "2〜3着", color: "#E8862E" },
  { key: "rank4plus", label: "4着以下", color: "#2E6FB8" },
];

const BODY_M = 2.5; // 1バ身 = 2.5m

// スキル配列から「全スキル合計」の revenue を作る（counts は共通のはず
// だが、念のため最初に見つかったものを採用する）
export function totalRevenue(skills) {
  let counts = null;
  const sums = { all: [], rank1: [], rank23: [], rank4plus: [] };
  for (const s of skills ?? []) {
    const rev = s.revenue;
    if (!rev) continue;
    counts ??= rev.counts;
    for (const cls of Object.keys(sums)) {
      const src = rev.binSumsM[cls] ?? [];
      const dst = sums[cls];
      for (let i = 0; i < src.length; i++) dst[i] = (dst[i] ?? 0) + src[i];
    }
  }
  if (!counts) return null;
  const n = Math.max(...Object.values(sums).map((a) => a.length), 0);
  for (const cls of Object.keys(sums)) {
    while (sums[cls].length < n) sums[cls].push(0);
  }
  return { binWidthM: 10, counts, binSumsM: sums };
}

// 中心 c の窓 [c-25, c+25) にかかるビン寄与（m、試行合計）を、
// ビン境界との重なり幅で按分して合算する
function windowSumM(binSums, binWidthM, c) {
  const lo = c - 25;
  const hi = c + 25;
  let total = 0;
  for (let i = 0; i < binSums.length; i++) {
    const v = binSums[i];
    if (!v) continue;
    const bLo = i * binWidthM;
    const bHi = bLo + binWidthM;
    const overlap = Math.min(bHi, hi) - Math.max(bLo, lo);
    if (overlap > 0) total += v * (overlap / binWidthM);
  }
  return total;
}

// [0, x) までの累積（m、試行合計）。端のビンは重なり幅で按分する
function prefixSumM(binSums, binWidthM, x) {
  let total = 0;
  for (let i = 0; i < binSums.length; i++) {
    const v = binSums[i];
    if (!v) continue;
    const bLo = i * binWidthM;
    const bHi = bLo + binWidthM;
    if (bHi <= x) total += v;
    else if (bLo < x) total += v * ((x - bLo) / binWidthM);
  }
  return total;
}

// グラフの系列データを作る。
// mode: 'window'（バ身/50m）| 'cumulative'（累積バ身）
// 戻り値: { centers: number[], series: { all: (number|null)[], ... }, yMax }
export function buildSeries(revenue, distanceM, mode) {
  if (!revenue) return null;
  const binW = revenue.binWidthM ?? 10;
  const centers = [];
  for (let c = 0; c <= distanceM; c += 10) centers.push(c);
  if (centers[centers.length - 1] !== distanceM) centers.push(distanceM);
  const series = {};
  let max = 0;
  for (const { key } of REV_CLASSES) {
    const n = revenue.counts[key] ?? 0;
    const bins = revenue.binSumsM[key] ?? [];
    series[key] = centers.map((c) => {
      if (!n) return null;
      const m =
        mode === "cumulative"
          ? prefixSumM(bins, binW, c + 25)
          : windowSumM(bins, binW, c);
      const v = m / n / BODY_M;
      if (v > max) max = v;
      return v;
    });
  }
  // 縦軸の上限: 区間型は0.5刻み、累積型は10刻みで切り上げる（仕様 §5）
  const yMax =
    mode === "cumulative"
      ? Math.max(10, Math.ceil(max / 10) * 10)
      : Math.max(0.5, Math.ceil(max / 0.5) * 0.5);
  return { centers, series, yMax };
}

// カーソル中心 c における寄与スキル内訳（全体区分、窓内バ身の降順）
export function contributorsAt(skills, c, limit = 5) {
  const out = [];
  for (const s of skills ?? []) {
    if (!s.revenue) continue;
    const n = s.revenue.counts.all ?? 0;
    if (!n) continue;
    const m = windowSumM(s.revenue.binSumsM.all ?? [], s.revenue.binWidthM ?? 10, c);
    const bodies = m / n / BODY_M;
    if (bodies > 0.0001) out.push({ name: s.name, bodies });
  }
  out.sort((a, b) => b.bodies - a.bodies);
  return out.slice(0, limit);
}

// Canvas へ描画する。cursor は中心位置（m）または null。
export function drawGraph(canvas, data, { distanceM, cursor, mode }) {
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
  const padL = 34;
  const padR = 8;
  const padT = 8;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const x = (m) => padL + (m / distanceM) * plotW;
  const y = (v) => padT + plotH - (v / data.yMax) * plotH;

  ctx.clearRect(0, 0, W, H);
  ctx.font = "10px sans-serif";
  // 横グリッドと縦軸ラベル（4分割）
  ctx.strokeStyle = "#ddd";
  ctx.fillStyle = "#777";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const v = (data.yMax * i) / 4;
    const yy = y(v);
    ctx.beginPath();
    ctx.moveTo(padL, yy);
    ctx.lineTo(W - padR, yy);
    ctx.stroke();
    ctx.textAlign = "right";
    ctx.fillText(mode === "cumulative" ? v.toFixed(0) : v.toFixed(1), padL - 4, yy + 3);
  }
  // 横軸ラベル（200mごと。狭い場合は400mごと）
  const step = plotW / (distanceM / 200) < 34 ? 400 : 200;
  ctx.textAlign = "center";
  for (let m = 0; m <= distanceM; m += step) {
    ctx.fillText(`${m}`, x(m), H - 6);
  }
  ctx.fillText("m", W - padR, H - 6);

  // 系列（n=0 の区分は null のみで線を引かない）
  for (const { key, color } of REV_CLASSES) {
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
      const xx = x(data.centers[i]);
      const yy = y(v);
      if (!started) {
        ctx.moveTo(xx, yy);
        started = true;
      } else ctx.lineTo(xx, yy);
    });
    ctx.stroke();
  }
  // カーソル
  if (cursor != null) {
    ctx.strokeStyle = "#B82720";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x(cursor), padT);
    ctx.lineTo(x(cursor), padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
