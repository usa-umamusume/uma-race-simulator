// 反実仮想（オンデマンド計算）の差分計算と表示整形（純関数）。
//
// エンジンの runCounterfactual と同じ定義で、サイト側ではベースライン
// （通常実行の結果）を再計算せず、スキルを外した実行の集計だけを
// worker から受け取って差分を取る。
// 符号の約束（エンジンと同じ）:
// - winRateDeltaPt > 0: スキルがあることで勝率が上がった（pt）
// - avgRankDelta > 0: スキルがあることで平均着順が良くなった
// - timeSavedSec > 0: スキルがあることで速くなった
// - distanceBodies > 0: スキルが稼いだ距離（バ身）
// ノイズ床: |distanceBodies| < 0.1 は「ほぼ差なし」と読む
// （counterfactual-verification-report.md の検証結果による）。

export const BODY_LENGTH_M = 2.5; // 1バ身 = 2.5m（エンジンと同一）
export const CF_NEAR_ZERO_BODIES = 0.1;

// withAgg / withoutAgg: { winRate, avgRank, avgFinishTimeSec, avgGoalSpeed }
// （withAgg は通常実行の対象個体の集計、withoutAgg はスキルを外した実行の集計）
export function computeCfDiff(withAgg, withoutAgg) {
  const timeSavedSec =
    withAgg?.avgFinishTimeSec != null && withoutAgg?.avgFinishTimeSec != null
      ? withoutAgg.avgFinishTimeSec - withAgg.avgFinishTimeSec
      : null;
  const distanceBodies =
    timeSavedSec != null && withAgg?.avgGoalSpeed
      ? (timeSavedSec * withAgg.avgGoalSpeed) / BODY_LENGTH_M
      : null;
  return {
    winRateDeltaPt:
      withAgg?.winRate != null && withoutAgg?.winRate != null
        ? (withAgg.winRate - withoutAgg.winRate) * 100
        : null,
    avgRankDelta:
      withAgg?.avgRank != null && withoutAgg?.avgRank != null
        ? withoutAgg.avgRank - withAgg.avgRank
        : null,
    timeSavedSec,
    distanceBodies,
    nearZero: distanceBodies != null && Math.abs(distanceBodies) < CF_NEAR_ZERO_BODIES,
  };
}

const signed = (v, digits) => `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(digits)}`;

// 表示文: 主は勝率差・平均着順差・平均タイム差。バ身換算がノイズ床
// 未満のときは「ほぼ差なし」を主文にし、数値は後ろに併記する
export function formatCfDiff(diff) {
  const parts = [];
  if (diff.winRateDeltaPt != null) parts.push(`勝率 ${signed(diff.winRateDeltaPt, 1)}pt`);
  if (diff.avgRankDelta != null) parts.push(`着順 ${signed(diff.avgRankDelta, 2)}`);
  if (diff.timeSavedSec != null) {
    parts.push(
      diff.timeSavedSec >= 0
        ? `タイム ${diff.timeSavedSec.toFixed(2)}s短縮`
        : `タイム ${Math.abs(diff.timeSavedSec).toFixed(2)}s悪化`,
    );
  }
  const body = parts.join(" ・ ");
  if (diff.nearZero) return body ? `ほぼ差なし（${body}）` : "ほぼ差なし";
  return body;
}
