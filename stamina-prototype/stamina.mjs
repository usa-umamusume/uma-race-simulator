// スタミナ計算モジュール 試作 v0.2.0
// v0.2.0 (2026-12-21): ラストスパート速度と登り坂補正（SPEED-001）を実装。
// 終盤は最速スパート速度で走る前提で消費し、温存回避は
// 「総消費×持久力温存係数上限1.04×安全余裕1.05 を初期HP+有効回復が上回る」定義。
// 設計: ../stamina-module-design.md / 仕様: ../stamina-calculation-spec.md
// 知見: ../spec-knowledge-base.md（すべて暫定・要検証）
//
// 方針:
// - 画面・Discord・webhook から切り離した独立モジュール。ブラウザでも Node でも動く。
// - 未確定仕様は COEFFICIENTS と SCENARIO_PARAMETERS に集約し、検証で調整する。
// - 乱数は使わず、通常想定=期待値/中央、厳しめ想定=最悪寄り固定値の決定的計算にする。

export const MODULE_VERSION = "0.2.0-prototype";

// ---------------------------------------------------------------------------
// 係数表（暫定・要検証。出典は spec-knowledge-base.md の知見ID）
// ---------------------------------------------------------------------------
export const COEFFICIENTS = {
  // HP-001: 初期HPの脚質係数
  hpStyleFactor: { great_escape: 0.86, escape: 0.95, front: 0.89, late: 1.0, end: 0.995 },
  // STYLE-001: 速度脚質係数（序盤/中盤/終盤）
  speedStyleFactor: {
    great_escape: [1.063, 0.962, 0.95],
    escape: [1.0, 0.98, 0.962],
    front: [0.978, 0.991, 0.975],
    late: [0.938, 0.998, 0.994],
    end: [0.931, 1.0, 1.0],
  },
  // STYLE-001: 加速度脚質係数（序盤/中盤/終盤）
  accelStyleFactor: {
    great_escape: [1.17, 0.94, 0.956],
    escape: [1.0, 1.0, 0.996],
    front: [0.985, 1.0, 0.996],
    late: [0.975, 1.0, 1.0],
    end: [0.945, 1.0, 0.997],
  },
  // STATUS-001: やる気補正
  motivationFactor: { great: 1.04, good: 1.02, normal: 1.0, bad: 0.98, awful: 0.96 },
  // DEF-002: 賢さの脚質適性係数
  wisdomStyleAptitude: { S: 1.1, A: 1.0, B: 0.85, C: 0.75, D: 0.6, E: 0.4, F: 0.2, G: 0.1 },
  // ACC-001 / SPEED-001: 距離・バ場適性係数
  aptitudeFactor: { S: 1.05, A: 1.0, B: 0.9, C: 0.8, D: 0.6, E: 0.4, F: 0.2, G: 0.1 },
  // COURSE-002: バ場状態補正（スピード/パワー加算、HP消費倍率）
  trackCondition: {
    turf: {
      firm: { speed: 0, power: 0, hpRate: 1.0 },
      good: { speed: 0, power: -50, hpRate: 1.0 },
      soft: { speed: 0, power: -50, hpRate: 1.02 },
      heavy: { speed: -50, power: -50, hpRate: 1.02 },
    },
    dirt: {
      // ダートのパワーは 2026-12-23 本人確認で訂正（良-50・稍重-50・重-100・
      // 不良-100。旧値は良-100・稍重0・重0で、ウマ娘スクール側の情報の
      // 不備だったことを本人が確認済み。KB COURSE-002 参照）
      firm: { speed: 0, power: -50, hpRate: 1.0 },
      good: { speed: 0, power: -50, hpRate: 1.0 },
      soft: { speed: 0, power: -100, hpRate: 1.01 },
      heavy: { speed: -50, power: -100, hpRate: 1.02 },
    },
  },
  // HP-003: 状態係数
  stateFactor: { kakari: 1.6, downhill: 0.4 },
  // DISPUTE-001: 位置取り争いのHP消費倍率（掛かり同時発生時は別値）
  disputeFactor: { escape: 1.4, great_escape: 3.5 },
  disputeWithKakariFactor: { escape: 3.6, great_escape: 7.7 },
  // ACC-001: 減速度（序盤/中盤/終盤）
  deceleration: [1.2, 0.8, 1.0],
  // 未確定: 登り坂の速度補正（勾配1%あたりの減速 m/s）。検証で調整する。
  uphillSpeedPenaltyPerPercent: 0.0,
  // 持久力温存: 完走に必要なHPの1.035〜1.04倍を温存しようとする（乱数）。
  // 通常想定は上限寄り1.04倍に安全余裕5%を加える（参照サイトの公開仕様）。
  conservationFactorUpper: 1.04,
};

// 想定条件のパラメータ（2026-12-21 決定。数値が未確定のものは暫定値）
export const SCENARIO_PARAMETERS = {
  safetyMarginRatio: 0.05,
  // 回復発動位置: 温存判定（終盤開始=距離の2/3）の40%手前、と解釈した暫定位置。
  // 「判定前40%」の解釈自体が要検証（距離の40%地点の可能性もある）。
  recoveryPositionRatioOfFinalStart: 0.6,
  strict: {
    kakariDurationSec: 12,
    // 位置取り調整・リード確保「多め」の暫定表現: 目標速度×1.04 の時間を通常期待値の2倍見る。
    positionKeepTimeMultiplier: 2,
  },
  normal: {
    positionKeepTimeMultiplier: 1,
  },
  // 位置取り調整・リード確保の期待時間の暫定モデル（要検証）:
  // 区間11〜15（距離の10/24〜15/24）を走る時間に対し、2秒判定・発動2秒・
  // クールタイム1秒、条件成立80%（調整）/ 基礎判定率20%（リード確保）から
  // 発動時間の割合を近似する。1回あたりの影響は目標速度×1.04（POS-001）で表す。
  positionKeepSpeedFactor: 1.04,
  positionAdjustDutyCycle: 0.8 * (2 / 3),
  leadSecureDutyCycle: 0.2 * (2 / 3),
};

// ---------------------------------------------------------------------------
// 入力検証・補正ステータス
// ---------------------------------------------------------------------------
const STYLES = Object.keys(COEFFICIENTS.hpStyleFactor);
const APTITUDES = Object.keys(COEFFICIENTS.aptitudeFactor);

export function normalizeInput(input) {
  if (!input || typeof input !== "object") throw new TypeError("input が必要です");
  const out = {
    course: input.course,
    trackCondition: input.trackCondition ?? "firm",
    runningStyle: input.runningStyle ?? "late",
    stats: { speed: 0, stamina: 0, power: 0, guts: 0, wisdom: 0, ...(input.stats ?? {}) },
    additions: { speed: 0, stamina: 0, ...(input.additions ?? {}) },
    aptitudes: { distance: "A", style: "A", surface: "A", ...(input.aptitudes ?? {}) },
    motivation: input.motivation ?? "great",
  };
  if (!out.course || !(out.course.distance > 0)) throw new TypeError("course.distance が必要です");
  if (!STYLES.includes(out.runningStyle)) throw new TypeError(`runningStyle が不正です: ${out.runningStyle}`);
  for (const [k, v] of Object.entries(out.stats)) {
    if (!Number.isFinite(v) || v < 0) throw new TypeError(`stats.${k} が不正です: ${v}`);
  }
  for (const [k, v] of Object.entries(out.aptitudes)) {
    if (!APTITUDES.includes(v)) throw new TypeError(`aptitudes.${k} が不正です: ${v}`);
  }
  if (!(out.motivation in COEFFICIENTS.motivationFactor)) {
    throw new TypeError(`motivation が不正です: ${out.motivation}`);
  }
  return out;
}

// STATUS-001: 1200超え分は半減
export function effectiveStat(value) {
  return value > 1200 ? 1200 + (value - 1200) / 2 : value;
}

export function correctedStats(input) {
  const surface = input.course.surface === "dirt" ? "dirt" : "turf";
  const track = COEFFICIENTS.trackCondition[surface][input.trackCondition];
  if (!track) throw new TypeError(`trackCondition が不正です: ${input.trackCondition}`);
  const motivation = COEFFICIENTS.motivationFactor[input.motivation];
  const s = input.stats;
  return {
    // 初期HP式（STATUS-001）: スタミナ実効値×やる気 + 緑スキル加算
    staminaForHp: effectiveStat(s.stamina) * motivation + input.additions.stamina,
    speed: effectiveStat(s.speed) * motivation + input.additions.speed + track.speed,
    power: effectiveStat(s.power) * motivation + track.power,
    guts: effectiveStat(s.guts) * motivation,
    // POS-001: 補正賢さ = 賢さ実効値 × やる気 × 脚質適性係数（緑加算は入力なし）
    wisdom:
      effectiveStat(s.wisdom) * motivation * COEFFICIENTS.wisdomStyleAptitude[input.aptitudes.style],
    hpRate: track.hpRate,
  };
}

export function initialHp(input, corrected) {
  const factor = COEFFICIENTS.hpStyleFactor[input.runningStyle];
  return input.course.distance + 0.8 * factor * corrected.staminaForHp;
}

// ---------------------------------------------------------------------------
// レース進行シミュレーション（決定的・期待値ベース）
// ---------------------------------------------------------------------------
function phaseAt(distanceRatio) {
  // RACE-001 の解釈案: 序盤 0〜4/24、中盤 4/24〜16/24、終盤 16/24〜
  if (distanceRatio < 4 / 24) return 0;
  if (distanceRatio < 16 / 24) return 1;
  return 2;
}

function slopePercentAt(course, position) {
  for (const seg of course.slopeSegments ?? []) {
    if (position >= seg.start && position < seg.end) return seg.slopePercent;
  }
  return 0; // 坂区間がない範囲は平坦（2026-12-21 決定）
}

// KAKARI-001: 発生確率% = (6.5 / log10(0.1×補正賢さ+1))^2
export function kakariProbability(correctedWisdom) {
  const pct = (6.5 / Math.log10(0.1 * correctedWisdom + 1)) ** 2;
  return Math.min(pct, 100) / 100;
}

// 掛かり継続時間の期待値: 3秒ごとに55%で終了判定、12秒で強制終了
// （仕組みは SRC-009 で確認済み。ただしページ記載の終了分布
//  3秒55%／6秒24.75%／9秒13.61%／12秒6.64% は、この独立判定モデルから
//  計算した分布 55%／24.75%／11.14%／9.11% と一致しない。KB KAKARI-001 参照）
export function kakariExpectedDurationSec() {
  let expected = 0;
  let survival = 1;
  for (let t = 3; t <= 12; t += 3) {
    expected += survival * 3;
    survival *= 0.45;
  }
  return expected;
}

// SPEED-001: 賢さ乱数の上限% / 下限%。通常=中央、厳しめ=下限。
export function wisdomRandomRatio(correctedWisdom, mode) {
  if (correctedWisdom <= 0) return 0;
  const upperPercent = (correctedWisdom / 5500) * Math.log10(correctedWisdom * 0.1);
  const lowerPercent = upperPercent - 0.65;
  const percent = mode === "lower" ? lowerPercent : (upperPercent + lowerPercent) / 2;
  return percent / 100; // %→割合の換算は未確定（暫定）
}

/**
 * 1レース分をシミュレーションする。
 * @param input normalizeInput 済み入力
 * @param scenario "normal" | "strict"
 * @param recoveryPercent 初期HPに対する回復量合計%（温存判定前に1回で発動する想定）
 */
export function simulateRace(input, scenario, recoveryPercent = 0) {
  const corrected = correctedStats(input);
  const maxHp = initialHp(input, corrected);
  const distance = input.course.distance;
  const baseSpeed = 20 - (distance - 2000) / 1000; // DEF-001
  const dt = 1 / 15; // 1フレーム
  const finalStart = (distance * 16) / 24;
  const recoveryPosition = finalStart * SCENARIO_PARAMETERS.recoveryPositionRatioOfFinalStart;

  // --- 想定条件 ---
  const isStrict = scenario === "strict";
  // 掛かり: 通常=発生確率×期待継続時間を「期待消費」として区間2開始から配分、
  // 厳しめ=発生して12秒継続。いずれも消費倍率1.6を掛ける時間として表す。
  const kakariStartPosition = (distance * 1) / 24;
  const kakariDuration = isStrict
    ? SCENARIO_PARAMETERS.strict.kakariDurationSec
    : kakariProbability(corrected.wisdom) * kakariExpectedDurationSec();
  // 下り坂モード: 通常=終盤開始前の下り坂区間で突入確率（補正賢さ×0.04%）を
  // 期待値として消費×0.4を部分適用。厳しめ=恩恵なし。
  const downhillEntryProbability = isStrict
    ? 0
    : Math.min(corrected.wisdom * 0.04, 100) / 100;
  // 位置取り調整・リード確保: 区間11〜15（10/24〜15/24）で目標速度×1.04。
  // 期待発動割合を速度補正の重みとして近似する（暫定モデル）。
  // 位置取り調整・リード確保（2023-08-24バランス調整、参照: note しまほっけ /
  // ばらうる。解析まとめ）。速度上昇式と直接HP消費式が判明したため置き換えた。
  // 直接HP消費 = 20 × 作戦係数 × 距離係数（発動時に即時消費）。
  // 距離係数は0.3〜1.2で2601m以上が最大。帯ごとの値は未確認のため線形近似（暫定）。
  const distanceFactor = Math.min(1.2, Math.max(0.3, (distance / 2600) * 1.2));
  const adjustStyleFactor = { great_escape: 0.2, escape: 0.8, front: 1.0, late: 1.0, end: 1.0 }[input.runningStyle];
  const leadStyleFactor = { great_escape: 0.2, escape: 1.0, front: 1.0, late: 0.8, end: 0 }[input.runningStyle];
  const adjustHpFactor = { great_escape: 1.5, escape: 1.2, front: 1.0, late: 1.0, end: 1.0 }[input.runningStyle];
  const leadHpFactor = { great_escape: 1.2, escape: 1.0, front: 0.8, late: 0.8, end: 0 }[input.runningStyle];
  const adjustSpeedUp =
    ((Math.sqrt(Math.max(corrected.power, 0) / 1500) * 2.0 +
      (Math.max(corrected.guts, 0) / 3000) ** 0.2) *
      0.1 *
      adjustStyleFactor);
  const leadSpeedUp = Math.sqrt(Math.max(corrected.guts, 0) / 2000) * 0.3 * leadStyleFactor;
  // 区間11〜15の走行時間から、2秒発動+1秒クールタイムの周期で期待発動回数を近似。
  // 通常: 調整は条件成立80%、リード確保は基礎判定率20%（参照サイト公開仕様）。
  // 厳しめ: 発生回数を多めに見る（暫定で通常の2倍、上限は周期の最大回数）。
  const sectionDurationSec = ((distance * 5) / 24) / baseSpeed;
  const maxActivations = sectionDurationSec / 3;
  const activationMultiplier = isStrict ? SCENARIO_PARAMETERS.strict.positionKeepTimeMultiplier : 1;
  const adjustActivations = Math.min(maxActivations, maxActivations * 0.8 * activationMultiplier);
  const leadActivations = Math.min(maxActivations, maxActivations * 0.2 * activationMultiplier);
  const positionDirectHpCost =
    adjustActivations * 20 * adjustHpFactor * distanceFactor +
    leadActivations * 20 * leadHpFactor * distanceFactor;
  // 速度上昇は発動時間の割合で重み付けして区間全体へ配分する近似。
  const positionSpeedUp =
    (adjustSpeedUp * adjustActivations * 2 + leadSpeedUp * leadActivations * 2) /
    sectionDurationSec;
  // 位置取り争い: 厳しめ かつ 逃げ・大逃げで発生（序盤0〜1/6、継続時間は DISPUTE-001）
  const dispute =
    isStrict && (input.runningStyle === "escape" || input.runningStyle === "great_escape")
      ? {
          durationSec: Math.sqrt(700 * Math.max(corrected.guts, 0)) * 0.012,
          factor: COEFFICIENTS.disputeFactor[input.runningStyle],
          factorWithKakari: COEFFICIENTS.disputeWithKakariFactor[input.runningStyle],
        }
      : null;

  const wisdomRatio = wisdomRandomRatio(corrected.wisdom, isStrict ? "lower" : "center");
  const distanceAptitude = COEFFICIENTS.aptitudeFactor[input.aptitudes.distance];
  const surfaceAptitude = COEFFICIENTS.aptitudeFactor[input.aptitudes.surface];
  const minimumSpeed = 0.85 * baseSpeed + Math.sqrt(200 * Math.max(corrected.guts, 0)) * 0.001;

  let position = 0;
  let speed = 3; // 初速（ACC-001）
  let hp = maxHp;
  let minHp = hp;
  let time = 0;
  let kakariElapsed = null; // 掛かり区間に入ってからの経過秒
  let disputeElapsed = null;
  let recoveryApplied = false;
  let recoveryWasted = 0;
  let hpAtGoalMinus60 = null;
  let slopeUnknownSeen = false;

  while (position < distance) {
    const ratio = position / distance;
    const phase = phaseAt(ratio);

    // 目標速度（DEF-001 / SPEED-001）
    let targetSpeed =
      baseSpeed * COEFFICIENTS.speedStyleFactor[input.runningStyle][phase] +
      wisdomRatio * baseSpeed;
    if (phase === 2) {
      // 終盤基準目標速度にスピード項を加算（SPEED-001）
      const finalBaseTarget =
        targetSpeed +
        Math.sqrt(500 * Math.max(corrected.speed, 0)) * distanceAptitude * 0.002;
      // ラストスパート基準目標速度（SPEED-001, ウマ娘スクール「実際に走る速度」2022-05-14）
      // = (終盤開始時の基準目標速度 + 0.01×基準速度)×1.05
      //   + sqrt(500×補正スピード)×距離適性係数×0.002
      //   + (450×補正根性)^0.597×0.0001
      // 温存回避・走破の判定は「スパート速度で走り切れるか」を見るため、
      // 終盤はスパート速度を目標とする（候補速度を下げる温存挙動は再現しない）。
      targetSpeed =
        (finalBaseTarget + 0.01 * baseSpeed) * 1.05 +
        Math.sqrt(500 * Math.max(corrected.speed, 0)) * distanceAptitude * 0.002 +
        (450 * Math.max(corrected.guts, 0)) ** 0.597 * 0.0001;
      // スタミナ勝負（2101m以上、補正スタミナ1200超で発動。参照: note しまほっけ
      // 「京都3200チャンミのスタミナ勝負効果量」2025-03-23、2024-10-29調整後係数）
      // 効果量 = sqrt(補正スタミナ-1200)×0.0085×距離係数×パワー参照確率係数
      // パワー参照確率係数は未確定のため1.0固定（暫定）。発動はスパート速度到達後だが、
      // 終盤目標速度へ常時加算する近似とする。
      if (distance > 2100 && corrected.staminaForHp > 1200) {
        const staminaDistanceFactor =
          distance <= 2200 ? 0.5 : distance <= 2400 ? 1.0 : distance <= 2600 ? 1.5 : 1.8;
        targetSpeed +=
          Math.sqrt(corrected.staminaForHp - 1200) * 0.0085 * staminaDistanceFactor;
      }
    }
    if (ratio >= 10 / 24 && ratio < 15 / 24) targetSpeed += positionSpeedUp;

    const slope = slopePercentAt(input.course, position);
    if (slope === null) slopeUnknownSeen = true;
    const onDownhill = slope !== null && slope < 0 && position < finalStart;
    if (slope !== null && slope > 0) {
      // 登り坂補正（SPEED-001）: |100×tan(角度×0.017453)|×200/補正パワー
      // 勾配% = 100×tan(角度) のため、勾配%×200/補正パワー と等しい。
      targetSpeed -= (slope * 200) / Math.max(corrected.power, 1);
    }
    if (onDownhill && downhillEntryProbability > 0) {
      // DOWNHILL-001: 速度アップ = 0.3 + |勾配%|/10（期待値で重み付け）。
      // 2026-12-25 の本人決定でレースエンジン側（ゲーム実値
      // DownSlopeAddSpeedVal1=0.3 / Val2=10、勾配1.5%で 0.45 m/s）へ
      // 揃えた。従来は %→割合換算を挟む旧読み（0.3 + |tan(傾斜角)|/10
      // ≒ 0.3015 相当）だった（KB DOWNHILL-001 の差し替え記録参照）
      const up = 0.3 + Math.abs(slope) / 10;
      targetSpeed += up * downhillEntryProbability;
    }
    if (hp <= 0) targetSpeed = Math.min(targetSpeed, minimumSpeed);

    // 加減速（ACC-001）。スタートダッシュは序盤の速度制限まで近似する。
    if (speed < targetSpeed) {
      let accel =
        0.0006 *
        Math.sqrt(500 * Math.max(corrected.power, 0)) *
        COEFFICIENTS.accelStyleFactor[input.runningStyle][phase] *
        distanceAptitude *
        surfaceAptitude;
      if (position < distance / 24 && speed < baseSpeed * 0.85) accel += 24;
      speed = Math.min(targetSpeed, speed + accel * dt);
    } else {
      speed = Math.max(targetSpeed, speed - COEFFICIENTS.deceleration[phase] * dt);
    }

    // 状態係数
    if (kakariElapsed === null && position >= kakariStartPosition) kakariElapsed = 0;
    const inKakari = kakariElapsed !== null && kakariElapsed < kakariDuration;
    if (dispute && disputeElapsed === null && position >= 150) disputeElapsed = 0;
    const inDispute = dispute && disputeElapsed !== null && disputeElapsed < dispute.durationSec;

    let stateFactor = 1;
    if (inDispute && inKakari) stateFactor = dispute.factorWithKakari;
    else {
      if (inKakari) stateFactor *= COEFFICIENTS.stateFactor.kakari;
      if (inDispute) stateFactor *= dispute.factor;
    }
    if (onDownhill && downhillEntryProbability > 0) {
      // 消費×0.4 の期待値近似: 1 と 0.4 を突入確率で按分
      stateFactor *= 1 - downhillEntryProbability * (1 - COEFFICIENTS.stateFactor.downhill);
    }

    // HP消費（HP-002）。終盤は根性係数を追加。
    let hpPerSec =
      ((20.0 * stateFactor * (speed - baseSpeed + 12.0) ** 2) / 144.0) * corrected.hpRate;
    if (phase === 2) {
      hpPerSec *= 1 + 200 / Math.sqrt(600 * Math.max(corrected.guts, 1));
    }
    hp -= hpPerSec * dt;
    if (ratio >= 10 / 24 && ratio < 15 / 24) {
      hp -= (positionDirectHpCost / sectionDurationSec) * dt;
    }
    if (hp < minHp) minHp = hp;

    // 回復（最大HP超過分は無効）
    if (!recoveryApplied && position >= recoveryPosition) {
      const amount = (maxHp * recoveryPercent) / 100;
      const before = hp;
      hp = Math.min(maxHp, hp + amount);
      recoveryWasted = amount - (hp - before);
      recoveryApplied = true;
      if (hp < minHp) minHp = hp;
    }

    if (hpAtGoalMinus60 === null && position >= distance - 60) hpAtGoalMinus60 = hp;
    position += speed * dt;
    time += dt;
    if (kakariElapsed !== null) kakariElapsed += dt;
    if (disputeElapsed !== null) disputeElapsed += dt;
    if (time > 600) break; // 安全弁
  }

  return {
    scenario,
    initialHp: maxHp,
    remainingHp: hp,
    minHp,
    finishTimeSec: time,
    recoveryWastedHp: recoveryWasted,
    hpAtGoalMinus60,
    // 走破ライン: スパート判定の基準であるゴール60m手前までHPが持つこと（暫定定義）
    canFinish: (hpAtGoalMinus60 ?? hp) >= 0,
    // 温存回避: 残りHPが「総消費×(1.04×1.05-1)」以上あることと等価
    // （初期HP+有効回復 ≧ 総消費×1.04×1.05）。
    conservationAvoided:
      hp >=
        (maxHp + (maxHp * recoveryPercent) / 100 - recoveryWasted - hp) *
          (COEFFICIENTS.conservationFactorUpper *
            (1 + SCENARIO_PARAMETERS.safetyMarginRatio) -
            1) && minHp >= 0,
    warnings: slopeUnknownSeen
      ? []
      : [],
  };
}

// ---------------------------------------------------------------------------
// 必要回復量の探索
// ---------------------------------------------------------------------------
// 回復量を増やすと残りHPは単調に増える（最大HP超過で頭打ち）ため、
// 粗い刻みで単調性を確認してから二分探索で絞る（設計書 §7）。
export function requiredRecoveryPercent(input, scenario, criterion) {
  const satisfied = (pct) => {
    const r = simulateRace(input, scenario, pct);
    return criterion === "conservation" ? r.conservationAvoided : r.canFinish;
  };
  if (satisfied(0)) return 0;
  const MAX = 60; // 探索上限%。ここまでで満たせなければ null（要検討ケース）
  let lo = 0;
  let hi = null;
  for (let pct = 0.5; pct <= MAX; pct += 0.5) {
    if (satisfied(pct)) {
      hi = pct;
      break;
    }
    lo = pct;
  }
  if (hi === null) return null;
  for (let i = 0; i < 24 && hi - lo > 0.01; i++) {
    const mid = (lo + hi) / 2;
    if (satisfied(mid)) hi = mid;
    else lo = mid;
  }
  return Math.round(hi * 100) / 100;
}

// 代表的な効果量の組み合わせ（参考表示用）
const RECOVERY_UNITS = [9.5, 7.5, 5.5, 3.5, 1.5, 0.5, 0.35];
export function representativeCombinations(requiredPercent) {
  if (requiredPercent === null) return [];
  if (requiredPercent <= 0) return ["回復なしで足ります"];
  // 代表例: 5.5%を1〜2個、3.5%を0〜1個とし、残りを1.5%で埋める（2026-12-21 本人指定）
  const combos = [];
  for (const a of [0, 1, 2]) {
    for (const b of [0, 1]) {
      const base = 5.5 * a + 3.5 * b;
      const c = Math.max(0, Math.ceil((requiredPercent - base) / 1.5 - 1e-9));
      const total = base + 1.5 * c;
      if (c > 5 && requiredPercent <= 22) continue;
      const parts = [];
      if (a) parts.push(`5.5%×${a}`);
      if (b) parts.push(`3.5%×${b}`);
      if (c) parts.push(`1.5%×${c}`);
      combos.push({ total, count: a + b + c, label: `${parts.join(" + ")}（合計${total.toFixed(2)}%）` });
    }
  }
  combos.sort((x, y) => x.total - y.total || x.count - y.count);
  return [...new Set(combos.map((c) => c.label))].slice(0, 3);
}

// ---------------------------------------------------------------------------
// 入口: 通常・厳しめ両想定の結果（計算記録として保存できる形）
// ---------------------------------------------------------------------------
export function calculateStamina(rawInput) {
  const input = normalizeInput(rawInput);
  const scenarios = {};
  const warnings = new Set();
  for (const scenario of ["normal", "strict"]) {
    const base = simulateRace(input, scenario, 0);
    base.warnings.forEach((w) => warnings.add(w));
    const forConservation = requiredRecoveryPercent(input, scenario, "conservation");
    const forFinish = requiredRecoveryPercent(input, scenario, "finish");
    scenarios[scenario] = {
      requiredRecoveryForConservationAvoidancePercent: forConservation,
      requiredRecoveryForFinishPercent: forFinish,
      representativeRecoveryCombinations: representativeCombinations(forConservation),
      initialHp: Math.round(base.initialHp * 10) / 10,
      remainingHpAtFinishWithoutRecovery: Math.round(base.remainingHp * 10) / 10,
      canFinishWithoutRecovery: base.canFinish,
      conservationAvoidedWithoutRecovery: base.conservationAvoided,
    };
  }
  return {
    moduleVersion: MODULE_VERSION,
    masterDataVersion: input.course.version ?? "unknown",
    courseId: input.course.id ?? null,
    input: { ...input, course: undefined },
    scenarios,
    assumptions: [
      "被スタミナデバフなし（通常・厳しめ共通）",
      "回復は温存判定前40%の位置で一括発動し、最大HP超過分は無効（発動位置の解釈は暫定）",
      "通常想定: 掛かり・下り坂・位置取りは期待値、賢さ乱数は中央",
      "厳しめ想定: 掛かり12秒、下り坂恩恵なし、位置取り多め、賢さ乱数は下限、逃げ・大逃げは位置取り争いあり",
      "係数はすべて暫定・要検証（spec-knowledge-base.md 参照）",
    ],
    warnings: [...warnings],
  };
}
