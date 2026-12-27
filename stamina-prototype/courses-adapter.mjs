// courses.json（レース場db取り込み結果）を、スタミナ計算モジュールが受け取る
// コース形式へ変換するアダプタ。
//
// 元データの形式:
//   { venue, surface: "芝"|"ダート", distanceM, variant, shapeSegments,
//     slopeSegments: [{ startM, endM, gradientPercent }], finalCornerStartM,
//     finalStraightStartM, sourceRow,
//     factorStats?: ["スピード", ...]（U-tools「補正ステータス」。コース係数
//     COURSE-001 の参照ステータス。未取得のレコードにはフィールド自体が
//     無く、「補正なし（空配列）」とは区別する） }
// モジュール側の形式:
//   { id, distance, surface: "turf"|"dirt", shapeSegments,
//     slopeSegments: [{ start, end, slopePercent }], ... }
//
// 元データは書き換えない。形状区間の重なり・長さ0区間などは
// warnings として返し、計算側で握りつぶさない。

// 補正ステータス（日本語）→ ステータスキー
export const FACTOR_STAT_KEYS = {
  "スピード": "speed",
  "スタミナ": "stamina",
  "パワー": "power",
  "根性": "guts",
  "賢さ": "wisdom",
};

export function courseId(course) {
  const surface = course.surface === "ダート" ? "dirt" : "turf";
  const variant = course.variant ? `-${course.variant}` : "";
  return `${course.venue}-${surface}-${course.distanceM}${variant}-row${course.sourceRow}`;
}

export function validateCourseShape(course) {
  const warnings = [];
  const label = `${course.venue} ${course.surface}${course.distanceM}m（${course.sourceRow}行目）`;
  const segments = [...(course.shapeSegments ?? [])].sort((a, b) => a.startM - b.startM);

  let coveredUntil = 0;
  for (const seg of segments) {
    if (seg.endM <= seg.startM) {
      warnings.push(`${label}: ${seg.type}${seg.index ?? ""} が長さ0区間（${seg.startM}〜${seg.endM}m）`);
      continue;
    }
    if (seg.startM < coveredUntil) {
      warnings.push(
        `${label}: ${seg.type}${seg.index ?? ""}（${seg.startM}〜${seg.endM}m）が直前区間と ${coveredUntil - seg.startM}m 重なっている`,
      );
    } else if (seg.startM > coveredUntil) {
      warnings.push(`${label}: ${coveredUntil}〜${seg.startM}m が形状区間で覆われていない`);
    }
    coveredUntil = Math.max(coveredUntil, seg.endM);
  }
  if (coveredUntil !== course.distanceM) {
    warnings.push(`${label}: 形状区間の終端が ${coveredUntil}m で、距離 ${course.distanceM}m と一致しない`);
  }
  if (
    course.finalCornerStartM != null &&
    course.finalStraightStartM != null &&
    course.finalStraightStartM < course.finalCornerStartM
  ) {
    warnings.push(
      `${label}: 最終直線開始 ${course.finalStraightStartM}m が最終コーナー開始 ${course.finalCornerStartM}m より前にある`,
    );
  }
  const last = segments.filter((s) => s.endM > s.startM).at(-1);
  if (last && last.type !== "straight") {
    warnings.push(`${label}: 最後の形状区間が直線ではなく ${last.type}（${last.startM}〜${last.endM}m）`);
  }
  for (const slope of course.slopeSegments ?? []) {
    if (!(slope.startM >= 0 && slope.startM < slope.endM && slope.endM <= course.distanceM)) {
      warnings.push(`${label}: 勾配区間 ${slope.startM}〜${slope.endM}m がコース範囲外`);
    }
  }
  if (!("factorStats" in course)) {
    warnings.push(
      `${label}: 補正ステータス未取得（U-tools 再取得待ち）のため、コース係数なしとして扱う`,
    );
  }
  return warnings;
}

export function toModuleCourse(course) {
  return {
    id: courseId(course),
    version: "courses.json-2026-12-21",
    venue: course.venue,
    distance: course.distanceM,
    surface: course.surface === "ダート" ? "dirt" : "turf",
    variant: course.variant ?? null,
    shapeSegments: course.shapeSegments,
    slopeSegments: (course.slopeSegments ?? []).map((s) => ({
      start: s.startM,
      end: s.endM,
      slopePercent: s.gradientPercent,
    })),
    finalCornerStartM: course.finalCornerStartM,
    finalStraightStartM: course.finalStraightStartM,
    // 回り方向（"right" | "left" | "straight"）。2026-12-26 に本人が
    // レース場db の AZ 列へ追加した値を courses.json へ取り込み済み。
    // 未収録のレコードは null（呼び出し側で未指定として扱う）
    rotation: course.rotation ?? null,
    // コース係数の参照ステータス（ステータスキーの配列）。未取得は null
    factorStats: Array.isArray(course.factorStats)
      ? course.factorStats.map((s) => FACTOR_STAT_KEYS[s]).filter(Boolean)
      : null,
    sourceRow: course.sourceRow,
    dataWarnings: validateCourseShape(course),
  };
}

export function toModuleCourses(coursesJson) {
  return coursesJson.courses.map(toModuleCourse);
}
