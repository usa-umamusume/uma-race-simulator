// ウマ娘レースシミュレーター v2（検証と表示）
// 設計: ../emulator-spec-decision-sheet.md（段階案 v1）/ ../race-simulator-and-skill-db-design.md
// 式の流用元: ../stamina-prototype/stamina.mjs（目標速度・加減速・HP消費・坂補正・掛かり確率）
// 仕様出典: ../spec-knowledge-base.md（STATUS-002 / RACE-001 / RACE-002 / SPEED-001 /
//   LANE-001 / LANE-002 / POS-001 / POP-001 / CHASE-001 / DISPUTE-001 / START-001 /
//   KAKARI-001 / DOWNHILL-001）
//
// v1 で v0 から拡張したもの:
// - event / accumulated 条件の有効化（条件を満たした瞬間に即時発動する種別として
//   毎フレーム評価する）。'after' ブロックは第2段階以降として、前段発動後に有効化する
// - レーン: 連続値（最内ラチからの距離、単位はウマ幅 ≒ m。LANE-002 の定義に沿う）。
//   追い越し対象（LANE-001）、ブロック（前方同レーンで速度キャップ＋追い抜き不可）、
//   競り合い（蓄積）、追い比べ（CHASE-001）、位置取り争い（DISPUTE-001）
// - ポジションキープ実判定（POS-001、0〜10/24・2秒判定。開始は v32 で
//   セクション1＝0m へ解釈訂正）と、
//   位置取り調整／リード確保の実判定（10/24〜15/24、スタミナモジュールの式を抽選化）
// - 特殊状態の抽選化: 出遅れ（START-001）、掛かり（KAKARI-001）、下り坂モード
//   （DOWNHILL-001）。分布が未検証のものは V1_PARAMS に集約し README に明記する
// - デバフ・相手への hpDrain 等の対象選択（前方／後方／脚質指定／最大N人 等）
// - クールダウンと再発動（基準秒数 × 距離/1000）。発動／不発は1回目・2回目で
//   共通（賢さ抽選はレース開始時に1回だけ。決定シート項目7）
// - 枠番の内枠（1〜3番）／外枠（チャンミ7〜9番・LoH7〜12番）指定と競合時の
//   ランダム割当（決定シート項目15）
// - Adventure of 564 の強制発動（forceRareSkill）。集計では「強制発動」として区別する
// - 人気推定（POP-001: 偏差値ベースの人気値3種＋スキル補正。最終人気の
//   決定式は未解明のため順位付けは近似。static: popularity /
//   sameStyleAsFavorite を評価できるようにした。前提は README に明記）
// - コースの回り方向はコースDB（courses.json の rotation、2026-12-26 に
//   全138コース分を取り込み）から setup.direction へ渡す。COURSE_DIRECTION
//   は DB に無い場合のフォールバック用メタとして残置
//
// v3（残件対応）で v2 から拡張したもの:
// - forceActivate の実装: コネクト／“METI”レゾナンスが発動したタイミングで、
//   他の個体が持つ未発動のシンパシーを強制発動させる（2026-12-23 本人の仕様
//   提示。対象名の解決方法などの解釈は README に明記）
// - kakariRate（掛かり率を変えるスキル効果）の適用: パッシブとして、掛かり
//   確率へパーセントポイントで加減算する
// - vision（視界加算）の適用: 視界 = 初期値20m + パッシブ加算 + 発動中の
//   vision 効果。追い越し対象判定・visibleCount 条件・対象選択の視界制限に使う
// - 掛かり統計の集計: 個体ごとに発生試行数・回数・継続秒数の分布を出す
// - チームラベル（A・B・C等、最大3人）とチーム対象効果の同チーム適用。
//   ラベル無しは受けない・与えない。ただしチーム設定が一切無いレースでは
//   従来の「自分のみ」近似にフォールバックする（解釈は README）
// - 脚質の抽選指定（styleWeights）: モブ用に、試行ごとに脚質を抽選する。
//   乱数は専用ストリームで試行シードから再現可能
//
// v4（不具合修正）で v3 から変更したもの:
// - コネクト（カテゴリ「パッシブ」・賢さ判定なし）が forceActivate 効果を
//   含むためにパッシブ扱いから外れ、発動位置抽選の通常経路に入っていた
//   不具合を修正。パッシブ経路の効果集合へ forceActivate を追加し、
//   forceActivate を含むパッシブはレース開始時（セットアップ時点）に
//   強制発動を適用する。開始時の発動は第1フレームの frameFired に流し、
//   “METI”レゾナンス（event 条件）の連鎖も開始時発動に反応する
// - パッシブ判定の一般化: 開始時抽選の activationChance（modifier）と
//   常時成立の always（check）もパッシブ条件として許容した
//   （ラッキーセブン系・勝負師系・always 系パッシブが開始時適用になる）。
//   監査結果と残件の所見は README に明記
//
// v5（脚質変更の実装）で v4 から変更したもの:
// - styleChange 効果に意味論を与えた（2026-12-23 本人決定）。スキル
//   「大逃げ」（DB上 styleChange はこの1件のみ）はパッシブで、静的条件は
//   作戦=逃げ。レース開始時の脚質決定で、styleChange を持つブロックの
//   静的条件を満たす個体は有効脚質を変更先脚質（スキル名と同名の脚質。
//   現行DBでは「大逃げ」）として扱う。有効脚質は脚質条件・ポジション
//   キープ・脚質係数など脚質を参照する全箇所に効く。解釈は README に明記
//
// v38（2026-12-27）で v37 から変更したもの:
// - RACE-005（umasim ベースの中盤温存）を仮定義から正式定義へ格上げし、
//   既定で有効にした（無効化は config.staminaKeepModel === "off" のみ）。
//   出典の衝突（RACE-002 の終盤概念との併存）は「推定での仕様」として
//   本人が確定し、RACE-002 は旧定義として経緯を残す。runTrials の
//   staminaStats に新定義の突入率・必要回復量（%）を追加した
// - チーム内干渉なし: 相手対象の効果（デバフ・ドレイン等）は同じ
//   チームのメンバーを対象にしない（selectTargets）。チーム対象効果は
//   従来どおり同チームのみ、シンパシー強制発動（コネクト等）は従来
//   どおりチーム関係なし
//
// v2 で v1 から拡張したもの（測定定義: contribution-metric-spec.md）:
// - 貢献度（獲得距離）の積分型: 発動中の速度上乗せ成分を時間積分してスキル別に
//   蓄積する。加速度・即時速度上昇は「上乗せ速度オフセット」として帰属させる
//   （computeMove 内の帰属計算は物理計算に影響しない読み取り専用）。
//   回復・デバフ等は積分型の対象外として分類し、数値の代わりに理由を出す
// - 貢献度の反実仮想型（runCounterfactual）: 同一シードで対象スキルだけを
//   抜いて回し直し、タイム差・距離換算・勝率/着順変化・相手への影響を出す。
//   乱数はスキル別ストリーム分離のため、対象スキル以外の乱数は一致する
// - 結果表示の整備: 着順回数、1着を取れなかったレースでの勝者割合、
//   スキルごとの発動内訳・発動率（賢さ不発除外あり/なし）・獲得距離
//   （最大/最小/平均）。スキル一覧の初期ソートは獲得距離の期待値順

import {
  COEFFICIENTS,
  correctedStats,
  initialHp,
  kakariProbability,
} from "../stamina-prototype/stamina.mjs";

export const SIM_VERSION = "0.40.0-v39";
export const BODY_LENGTH_M = 2.5; // 1バ身 = 2.5m（2026-12-23 本人決定で統一。contribution-metric-spec.md）
export const INTEGRAL_BIN_M = 10; // バ身収益グラフ用: 積分型の蓄積を振り分ける区間幅（m）。仕様は bashin-revenue-graph-spec-2026-12-28.md
export const VT_BIN_SEC = 0.25; // vtグラフ用: 速度の平均化と積分型の時間振り分けに使う時間ビン幅（秒）。観測専用
export const DT = 1 / 15; // 1フレーム = 1/15秒（2026-12-22 本人確認）

export const STYLE_KEYS = {
  "大逃げ": "great_escape",
  "逃げ": "escape",
  "先行": "front",
  "差し": "late",
  "追込": "end",
};
export const MOTIVATION_KEYS = {
  "絶好調": "great",
  "好調": "good",
  "普通": "normal",
  "不調": "bad",
  "絶不調": "awful",
};
// バ場状態（stamina モジュールのキー → スキル条件の表記）
const TRACK_CONDITION_JP = { firm: "良", good: "稍重", soft: "重", heavy: "不良" };
const CENTRAL_TRACKS = ["札幌", "函館", "福島", "新潟", "東京", "中山", "中京", "京都", "阪神", "小倉"];
// 海外レース場（A-5 で「海外のレース場」を展開した先と同一の3場）
const OVERSEAS_TRACKS = ["ロンシャン", "サンタアニタパーク", "デルマー"];
const MOOD_ORDER = { "絶不調": 0, "不調": 1, "普通": 2, "好調": 3, "絶好調": 4 };
const PHASE_INDEX = { early: 0, mid: 1, late: 2 };

// コースの回り方向メタ（旧来の本人確認済み分）。2026-12-26 に本人が
// レース場db へ全138コース分の回り方向を追加し、courses.json の rotation
// として取り込んだため、通常はそちらが正。COURSE_DIRECTION はコースDBに
// rotation が無い場合のフォールバックとして残す
export const COURSE_DIRECTION = {
  "東京": "left",
};

// ---------------------------------------------------------------------------
// v1 の未検証パラメータ集約（出典は spec-knowledge-base.md。すべて暫定・要検証）
// ---------------------------------------------------------------------------
export const V1_PARAMS = {
  // LANE-002: 1コース幅 = 18m、1ウマ幅 = 1/18コース幅（= 1m）。レーンは
  // 最内ラチからの距離をウマ幅単位の連続値で持つ
  courseWidthLanes: 18,
  visionMeters: 20, // LANE-001: 追い越し対象の視界の初期値（v3 で加算スキルを適用）
  // ブロック系の矩形（2026-12-23 本人決定: ウマ娘スクールに具体記述がないため、
  // おんJウマ娘wiki「レース仕様」(2023-04-12) の値を正として採用。
  // onj-wiki-diff-2023.md 参照。前ブロックは台形で、先端側の横幅も
  // 3者照合で確定した（おんJウマ娘wiki の図と SRC-026 の記述が一致）ため、
  // v15（2026-12-24 本人決定）から矩形近似を廃止して台形で実装する:
  // 前後距離 d における横幅の半値 = (1.0 − 0.6 × d ÷ 2) × 0.75 ウマ幅
  // （d=0 で 0.75、d=2m で 0.3 ウマ幅））
  frontBlockGapMeters: 2, // 前ブロック: 前方2mまで
  frontBlockLaneWidth: 0.75, // 前ブロック: 自位置（d=0）での横幅は左右各0.75ウマ幅
  frontBlockTaper: 0.6, // 前ブロック台形: 先端へ向けての狭まり率（d=2m で係数 1.0 − 0.6 = 0.4）
  sideBlockGapMeters: 1.05, // 横ブロック（競り合い）: 前後各1.05m
  sideBlockLaneWidth: 2, // 横ブロック: 左右各2ウマ幅
  justBehindGapMeters: 2.5, // すぐ後ろ: 後方2.5mまで（定義のみ。対応する条件評価は現行エンジンに無く未使用）
  justBehindLaneWidth: 1, // すぐ後ろ: 左右各1ウマ幅
  nearbyGapMeters: 3, // 近くのウマ娘: 前後各3m
  nearbyLaneWidth: 3, // 近くのウマ娘: 左右各3ウマ幅
  // 持続時間系 nearby 条件（nearbyAheadDuration 等）専用の範囲
  // （v34 でゲーム方式へ差し替え。ゲーム側 Infront/BehindHorseNear
  // Distance=2.5m、LaneDistance=0.0556コース幅≒1.0ウマ幅。
  // nearbyCount の矩形（3m・3ウマ幅）とは分離する。KB LANE-001）
  nearDurationGapMeters: 2.5,
  nearDurationLaneWidth: 1.0,
  // 囲まれた（wiki）: 前方3m・左右各1.5ウマ幅／後方3m・左右各1.5ウマ幅／
  // 外側3ウマ幅・前後各1.5m のいずれか。ただしスキルDBの surrounded は
  // 「2人以上からの包囲」(minCount=2 の人数条件) で意味が異なるため、
  // surrounded の評価には使わず定義のみ置く（記録は KB LANE-001）
  surroundedFrontGapMeters: 3,
  surroundedFrontLaneWidth: 1.5,
  surroundedBackGapMeters: 3,
  surroundedBackLaneWidth: 1.5,
  surroundedOuterLaneWidth: 3,
  surroundedOuterGapMeters: 1.5,
  proximityMeters: 3, // 追い比べ・位置取り争いの前後距離（CHASE-001 / DISPUTE-001。本人決定の近接基準3m）
  proximityLanes: 4.5, // 横方向: コース幅の1/4（CHASE-001。追い比べ・位置取り争い専用で、nearby 系とは分離）
  // POS-001: ポジションキープ（2026-12-23 に SRC-013 本文と照合し、
  // 順位帯近似から距離ベースの移行条件へ置き換えた）
  // 判定開始はセクション1＝0m から（v32 で解釈訂正。ゲーム側
  // PositionKeepStartSection=1 は1始まりのセクション番号であり、
  // セクション1は 0m から始まる。v31 までは区間の下限を 1/24 と
  // 読み、開始が距離/24（2400mで100m）ずれていた。案2 要因D1、
  // results/oracle-followup-factors-da-2026-12-25.md）
  positionKeepZone: [0, 10 / 24],
  positionKeepIntervalSec: 2,
  escapeSpeedUpFactor: 1.04, // スピードアップモード（逃げ系）
  overtakeFactor: 1.05, // 追い抜きモード（逃げ系）
  paceUpExFactor: 2.0, // ペースアップEXモード（全脚質）
  paceUpFactor: 1.04, // ペースアップモード（先行・差し・追込）
  paceDownFactor: [0.915, 0.945], // ペースダウンモード 序盤／中盤
  // スピードアップモードの発生・終了の距離閾値 [m]（SRC-013）
  speedUpGapMeters: 4.5,
  soloEscapeSpeedUpGapMeters: 12.5, // 単逃げ（逃げ系が1人だけ）の場合
  greatEscapeSpeedUpGapMeters: 17.5, // 大逃げの場合
  // 追い抜きモードの終了距離 [m]（SRC-013）
  overtakeEndGapMeters: 10,
  greatEscapeOvertakeEndGapMeters: 27.5, // 大逃げの場合
  // ペースアップ／ペースダウンの上限・下限 [m]（SRC-013）。
  // 係数 = 0.0008 × (距離 - 1000) + 1。上限は全脚質で係数を掛け、
  // 下限は先行のみ係数なし（3.0 固定）、差し・追込は係数を掛ける
  positionKeepUpperCoef: { "先行": 5.0, "差し": 7.0, "追込": 8.0 },
  positionKeepLower: { "先行": 3.0, "差し": 6.5, "追込": 7.5 },
  positionKeepLowerUsesCoef: { "先行": false, "差し": true, "追込": true },
  // 位置取り調整／リード確保（スタミナモジュールの期待値モデルを抽選化）
  positionAdjustZone: [10 / 24, 15 / 24],
  positionAdjustCycleSec: 3, // 2秒発動 + 1秒クールタイム
  positionAdjustActiveSec: 2,
  positionAdjustConditionRate: 0.8,
  leadSecureRate: 0.2,
  // リード確保の調整（2026年日本版、v35）: 作戦「逃げ」（大逃げ取得者を
  // 除く）がリード確保を発動し、近くに同じく逃げ（大逃げ取得者を除く）
  // がいない場合の速度上昇量の倍率。umasim 作者モデル
  // （secureLeadNigeBoost の逃げ=4.0。KB POS-003）
  leadSecureSoloEscapeBoost: 4.0,
  // RACE-005（umasim ベースの中盤温存。2026-12-27 に仮定義から正式
  // 定義へ格上げし、v38 から既定で有効）:
  // 判定区間はセクション11〜15（距離比 [10/24, 15/24)。自前の位置取り
  // 調整の区間と一致）。係数は U(1.035, 1.04) の一様乱数、成立確率は
  // 90%。解除はセクション16到達（距離比 15/24）または回復時の再判定。
  // 無効化は config.staminaKeepModel === "off" の場合のみ（検証用）
  staminaKeepCoefMin: 1.035,
  staminaKeepCoefMax: 1.04,
  staminaKeepRate: 0.9,
  staminaKeepZoneStartRatio: 10 / 24, // セクション11の開始
  staminaKeepReleaseRatio: 15 / 24, // セクション16の開始
  // 全開スパート（2026年日本版、v35。umasim 作者モデル。KB SKILL-014）:
  // 発動の判定値（表示スピード×やる気＋緑スキル、1200超半減なし）が
  // この値を「超えた」場合に資格を持つ
  fullSpurtSpeedThreshold: 2000,
  // 伸び加速度 = この係数 × 基本加速式 / (距離km)^1.5 ＋ 伸びスキルの加算
  fullSpurtAccelCoef: 0.068,
  // DISPUTE-001: 位置取り争い（v27 で kachi のグループモデルへ移行。
  // チェックリスト #7〜#9、dispute-group-model-2026-12-24.md）。
  // 逃げグループと大逃げグループは分離し、各グループはレース中1回だけ。
  // パラメータはゲーム側 race_paramdefine.json の CompeteTop 実値
  disputeStartDistance: 150, // 開始判定はレース内の誰かがこの距離を通過してから [m]
  disputeGapMeters: 3.75, // 開始条件: グループ先頭との前後距離（厳密に未満）[m]
  disputeLaneGapLanes: 0.165 * 18, // 開始条件: 横距離（厳密に未満）[ウマ幅]。ゲーム側 0.165 コース幅 × 18
  disputeExitGapMeters: 5.0, // 早期離脱: グループメンバー全員との前後距離がこれを超えたら離脱 [m]
  disputeExitLaneGapLanes: 0.416 * 18, // 早期離脱の横距離 [ウマ幅]。ゲーム側 0.416 コース幅 × 18
  disputeCheckEndSection: 6, // 開始条件: メンバーの誰かがこのセクション以下にいること
  disputeEndSection: 9, // 終了条件: メンバーの誰かがこのセクション到達でグループ全員終了
  disputeCooldownSec: 2, // 旧ペアモデルの名残（v27 以降は未使用。グループは再開始しない）
  // CHASE-001: 追い比べ
  chaseSustainSec: 2,
  chaseEndGapMeters: 5,
  chaseStartHpRatio: 0.15,
  chaseEndHpRatio: 0.05,
  chaseMaxSpeedDiff: 0.6,
  // SPEED-001 / DEF-001（v27、kachi 差分 #17）: 目標速度の床 [m/s]
  // （ゲーム側 TargetSpeedMin = 13.0 の実値）
  targetSpeedMin: 13.0,
  // POS-001（v27、kachi 差分 #3）: ペースメーカー切替のカウント閾値
  // （ゲーム側 PacemakerChangeTopHorseNotMostForwardStyleCount = 2.0 の実値）
  pacemakerChangeCount: 2,
  // ポジションキープ／ペースメーカー再選定の対象セクション上限
  // （ゲーム側 PositionKeepEndSection。1始まりのセクション番号）
  positionKeepEndSection: 10,
  // CHARGE-001: 足を貯める／脚色十分（v27 で新規実装、kachi 差分 #13〜#15。
  // ゲーム側 race_paramdefine.json の ConservePower 実値）
  chargeIncreasePaceDown: 6.7, // 蓄積量/秒: ペースダウン中（IncreaseCoef Mode=1）
  chargeIncreaseNone: 4.2, // 蓄積量/秒: ポジションキープモードなし（同 Mode=2）
  chargeStyleCoef: { "逃げ": 1.0, "大逃げ": 1.0, "先行": 0.75, "差し": 1.0, "追込": 0.7 }, // 脚質係数（大逃げはゲーム側に独立行が無いため逃げと同値とした）
  chargeDecreaseDispute: { power: 0.95, activity: 0.98 }, // 位置取り争い開始時の減少（Mode=3）
  chargeDecreaseKakari: { power: 0.8, activity: 0.8 }, // 掛かり開始時の減少（Mode=4）
  chargeCooldownSec: 1.5, // ブロック時のクールダウン [秒]（ブロックのたびに再スタート）
  chargeReleaseDurationCoef: 1450, // 解放の持続 = 蓄積 × √距離 × 距離種別係数 / この値
  chargeReleaseThresholdSec: 0.2, // 解放の持続がこの値未満なら不発 [秒]
  // 距離種別（ゲーム側 DistanceType: 1=〜1400m, 2=〜1800m, 3=〜2400m, 4=それ以上）
  chargeActivityTimeCoef: [0.45, 1.0, 0.875, 0.8], // 解放の持続の距離種別係数（種別1〜4）
  chargeAccelStyleDistCoef: {
    // 解放の加速度の脚質×距離種別係数（種別1〜4の順）
    "逃げ": [1.0, 1.0, 1.0, 1.0],
    "大逃げ": [1.0, 1.0, 1.0, 1.0], // 大逃げは逃げと同値とした
    "先行": [0.7, 0.8, 0.9, 0.9],
    "差し": [0.75, 0.7, 0.875, 1.0],
    "追込": [0.7, 0.75, 0.86, 0.9],
  },
  // START-001: 出遅れ（遅延は 0〜0.1秒の一様分布とする。分布形状は未確定）
  lateStartMaxSec: 0.1,
  lateStartThresholdSec: 0.08,
  concentrationFactor: 0.4, // コンセントレーション所持時の遅延倍率
  focusFactor: 0.9, // 集中力所持時の遅延倍率
  // KAKARI-001: 掛かり
  kakariZone: [1 / 24, 9 / 24], // 発生位置（24分割の第2〜第9区間。2026-12-23 に SRC-009 と照合し、区間を通し番号で数える解釈へ修正。旧値は [2/24, 10/24]）
  kakariEndCheckIntervalSec: 3,
  kakariEndProbability: 0.55,
  kakariMaxSec: 12, // 強制終了（SRC-009 で確認済み。ページ記載の終了分布とは不整合あり、KB に記録）
  kakariHpFactor: 1.6,
  // DOWNHILL-001: 下り坂モード（2026-12-23 に SRC-010・SRC-023 と照合。
  // 突入確率・終了確率・HP係数は一致。速度加算の式は当初 SRC-010 の式
  // （単位規約で読んで |勾配%| / 1000）に合わせていたが、v28（2026-12-25
  // 本人決定、案2候補1の要因F）でゲーム側パラメータ実値
  // （DownSlopeAddSpeedVal1=0.3、Val2=10）へ差し替えた:
  // 速度加算 = 0.3 + |勾配%| / 10（勾配1.5%で 0.45 m/s）。
  // 詳細は KB DOWNHILL-001）
  downhillCheckIntervalSec: 1,
  downhillExitProbability: 0.2,
  downhillHpFactor: 0.4,
  downhillEntryPerWisdom: 0.0004, // 突入確率 = 補正賢さ × 0.04%
  downhillSpeedBase: 0.3, // 速度加算の基礎値（DownSlopeAddSpeedVal1）
  downhillSlopeDivisor: 10, // 速度加算の勾配項の除数（DownSlopeAddSpeedVal2）
  // ACC-001: スタートダッシュ（v28、2026-12-25 本人決定。案2候補1の
  // 要因B。ゲーム側パラメータ実値: StartSpeed=3、StartAccelAdd=24、
  // 速度上限 = 基準速度 × 0.85。上限到達でダッシュ終了し、次フレーム
  // から最低速度（DEF-001）が床になる）
  startDashSpeed: 3, // 初速 [m/s]
  startDashAccelAdd: 24, // ダッシュ中の加速度加算 [m/s^2]
  startDashSpeedRate: 0.85, // ダッシュの速度上限 = 基準速度 × この率
  // LANE-001/002: レーン移動（2026-12-23 に SRC-017・SRC-024 と照合し、
  // 同日に本人がブラウザで開いた SRC-018 本文を直接読み取って再確認。
  // 項目4の照合結果は unverified-params-references.md）
  // レーン移動目標速度 = 0.02 × (0.3 + 0.001 × 補正パワー)
  //   × スタート補正 × 順位補正 [コース幅/秒]
  // 1コース幅 = 18ウマ幅（=18m）なのでウマ幅/秒へは ×18 する。
  // 補正パワー1000で 0.026コース幅/秒 = 0.468ウマ幅/秒（旧固定値1.0は過大だった）
  // 順位補正 = 1.0 + 0.01 × 順位（終盤に発生、SRC-018）
  // スタート補正 = 1.0 + 0.05 × (現在レーン距離 / 最大レーン距離)
  //   （スタートから最初のコーナーまで発生、SRC-018）。最大レーン距離は
  //   コースにより1.1〜1.5コース幅だがコースDBに無いため、範囲の上限
  //   1.5コース幅を既定値とし、course.maxLaneDistanceCourse で上書き可能に
  //   した（既定値の選択は解釈。要確認として記録）
  // 実際のレーン移動速度は clamp(現在速度 + スキル補正, 0, 0.6)
  //   [コース幅/秒] の上限を受ける（SRC-018）。スキル補正（lateralSpeed
  //   効果値）は現在速度へ直接加算され、基礎式と同スケール（コース幅/秒）
  //   として扱う現行解釈は、この clamp の記述と整合するため解決とした
  //   （SRC-024 の「0.025 m/s」表記は単位の食い違いとして記録）。
  //   SRC-018 の内側移動補正（= -(1.0 + 現在レーン距離)、負が内側）を
  //   速度へ掛ける読みは、符号・大きさの解釈が一意に定まらないため
  //   未適用のまま要確認に残す
  laneSpeedCoef: 0.02,
  laneSpeedBase: 0.3,
  laneSpeedPerPower: 0.001,
  laneAccelCoursePerSec2: 0.03, // レーン移動加速度 [コース幅/秒^2]（=0.54ウマ幅/秒^2）
  laneSpeedMaxCoursePerSec: 0.6, // 実際のレーン移動速度の上限 [コース幅/秒]（SRC-018）
  laneStartCorrectionPerRatio: 0.05, // スタート補正の係数（SRC-018）
  laneMaxDistanceCourseDefault: 1.5, // 最大レーン距離の既定値 [コース幅]（SRC-018 は1.1〜1.5）
  laneRankCorrectionPerRank: 0.01, // 順位補正の係数（SRC-018）
  // 内側移動補正（目標速度版、SPEED-001。2026-12-23 の3者照合で SRC-016・
  // おんJウマ娘wiki・SRC-026 の式と発生条件が一致し、同日に本人が実装を
  // 決定。v12 で実装）: 序盤・コーナー区間・レーン距離 0.12コース幅以上・
  // 内側が空いているフレームで、目標速度へ
  //   random(0, 0.1) + 脚質補正 [m/s]
  // を加算する。random はレース前に個体ごとに1回だけ抽選し固定する。
  // 脚質補正は KB の表（逃げ0.02／先行0.01／差し0.01／追込0.03）による。
  // 大逃げは KB に個別値がないため逃げと同値（0.02）とする。
  // 上記の方向係数（-(1.0 + 現在レーン距離)、未適用）とは別物
  innerLaneRandomMax: 0.1, // 内側移動補正の random(0, この値) [m/s]
  innerLaneMinLaneCourse: 0.12, // 発生条件: レーン距離の下限 [コース幅]
  innerLaneStyleBonus: { great_escape: 0.02, escape: 0.02, front: 0.01, late: 0.01, end: 0.03 }, // 脚質補正 [m/s]
  laneRetargetDistanceLanes: 0.5, // 目標レーン再設定トリガー: 目標との距離 [ウマ幅]（SRC-018）
  overtakeModeHoldSec: 1.5, // 追い越し対象を全て失ってもモードを続行する秒数（SRC-018）
  paceDownTargetLaneCourse: 0.18, // ペースダウンモード時の目標レーン [コース幅]（SRC-018）
  normalModeLaneStepCourse: 0.05, // 通常モードの目標レーン増減 [コース幅]（SRC-018）
  midBlockLateralThresholdLanes: 1.75, // 中盤の内ブロック時の横距離の閾値 [ウマ幅]（SRC-018）
  midBlockTargetOffsetLanes: 2, // 中盤の内ブロック時の目標 = ブロック者レーン + この値 [ウマ幅]（SRC-018）
  // 追い越しモードの候補スコアのフェーズ係数:
  // スコア = abs((目標レーン - 現在レーン距離) × フェーズ係数 × スキル係数)。
  // スキル係数は現状作用するスキルなしのため 1
  // v27（kachi 差分 #18、2026-12-24 本人決定）: 序盤の ×100 はゲーム側では
  // 内向きに付く（SRC-018 由来の従来記録は向きが逆だった）。係数はゲームの
  // calc_lane_gap_coef_by_phase の実値: 序盤 内×100／外×1.0、中盤 両方向
  // ×1.0、終盤 内×1.0／外×1.15（差分表の「Late In ×1.15」は不正確で、
  // 1.15 は外向き。チェックリスト #18〜#20 検証結果に記録）
  overtakePhaseFactors: {
    early: { in: 100.0, out: 1.0 },
    mid: { in: 1.0, out: 1.0 },
    late: { in: 1.0, out: 1.15 },
  },
  overtakeGroupGapMeters: 3, // 馬群の連鎖判定: 前後 [m]（SRC-018）
  overtakeGroupLateralLanes: 2, // 馬群の連鎖判定: 左右 [ウマ幅]（SRC-018）
  overtakeCandidateOffsetLanes: 1, // 候補 = 馬群の端のウマのレーン ∓ この値 [ウマ幅]（SRC-018）
  // 追い越しモードの候補追加条件（視界条件、SRC-018「目標レーン候補の
  // 選定手順」後段。2026-12-23 に v7 で実装）。原文の「距離」はスタート
  // からの距離（縦方向）と読む（本文はレーンと混記されているが、転記
  // 資料が「ここの距離はスタートからの距離」と注記し、umamusu.wiki の
  // 条件式とも一致する。解釈の記録は KB LANE-002）
  overtakeCandidateVisionBandLanes: 0.8, // 候補レーン ± この値 [ウマ幅] に視界内のウマがいたら候補に追加しない
  overtakePackCorridorExtraMeters: 0.5, // 馬群候補の回廊上限 = 端のウマの距離 + この値 [m]
  overtakeIndependentCorridorExtraMeters: 3, // 対象無関係候補の回廊上限 = 最も近い追い越し対象の距離 + この値 [m]（v27 で kachi 差分 #19 に合わせて記録を差し替え。対象集合の中では「最も後ろの対象」と「最も近い対象」は同一であり、v9 以来の実装（対象集合内の最小距離）自体はゲーム側 min_target_dist + 3.0 と一致していた。KB LANE-002）
  // レーン移動スキル発動中にレーン移動した次のフレームの目標速度アップ
  // = sqrt(0.0002 × 補正パワー) [m/s]（SRC-024。SRC-018 の引用と計算例で確認。
  // 対応表: パワー1000→0.447 で一致）
  laneMoveTargetSpeedCoef: 0.0002,
  overtakeMinGapMeters: 1, // LANE-001: 追い越し対象の距離範囲 1〜20m
  overtakeMaxGapMeters: 20,
  overtakeCatchUpSec: 15, // 現在の速度差で15秒以内に追いつけること
};

// 加速度（ACC-001）の適性率（v28、2026-12-25 本人決定。案2候補1の要因C）。
// ゲーム側マスター（race_proper_distance_rate / race_proper_ground_rate）
// の実値: 距離適性は**パワー側率**で、速度側率（COEFFICIENTS
// .aptitudeFactor: S1.05〜G0.1）とは別表（S〜D が 1.0 で頭打ち）。
// バ場適性も速度側と D/E/F が異なる。従来のレースエンジンは速度側率を
// 流用しバ場適性なしだったため、ゲーム式へ揃えるにあたり専用表を持つ
export const ACCEL_DISTANCE_APTITUDE_POWER = {
  S: 1.0, A: 1.0, B: 1.0, C: 1.0, D: 1.0, E: 0.6, F: 0.5, G: 0.4,
};
export const ACCEL_GROUND_APTITUDE = {
  S: 1.05, A: 1.0, B: 0.9, C: 0.8, D: 0.7, E: 0.5, F: 0.3, G: 0.1,
};
// 加速度の係数（ゲーム側 accelPowCoef / accelPowCoefUpSlope）
export const ACCEL_COEF = 0.0006;
export const ACCEL_COEF_UPHILL = 0.0004;

// ブロック系矩形の判定ヘルパー（wiki 2023 採用値、V1_PARAMS 参照）。
// gap は相手 - 自分 の前後距離 [m]（前方 +, 後方 -）、lat は横距離の
// 絶対値 [ウマ幅]
// 前ブロックは台形（v15、2026-12-24 本人決定）: 前後距離 gap における
// 横幅の半値 [ウマ幅] = (1.0 − 0.6 × gap ÷ 2) × 0.75。gap=0 で 0.75、
// gap=2m で 0.3。式はおんJウマ娘wiki の図と SRC-026 の記述が一致して
// 確定済み（KB LANE-001）。範囲外の gap は端の値に丸める
export function frontBlockHalfWidth(gap) {
  const d = Math.min(Math.max(gap, 0), V1_PARAMS.frontBlockGapMeters);
  return (1.0 - (V1_PARAMS.frontBlockTaper * d) / V1_PARAMS.frontBlockGapMeters) * V1_PARAMS.frontBlockLaneWidth;
}
export function inFrontBlock(gap, lat) {
  return gap > 0 && gap <= V1_PARAMS.frontBlockGapMeters && lat <= frontBlockHalfWidth(gap);
}
export function inSideBlock(gap, lat) {
  return Math.abs(gap) <= V1_PARAMS.sideBlockGapMeters && lat <= V1_PARAMS.sideBlockLaneWidth;
}
// 横移動の実行ゲート（v33、案2 要因D2）: 移動方向側（dirSign: +1=外、
// -1=内）の横ブロック範囲内に相手が1頭でもいれば true を返し、呼び出し
// 側はそのフレームのその向きへの移動を一切行わない。ゲーム側 move_lane
// が is_enable_in/out_move を見る構造そのもので、自前は従来この実行
// 段階の拒否を持たず、目標選択時のレーンスペース判定だけだったため、
// 密集時に隣のウマがいても内寄せが通って前ブロック台形へ入り込み、
// 序盤のブロック量が kachi の約2〜5倍になっていた。判定の意味論は
// kachi の check_side_block に合わせる: 同レーン（横距離0）の相手は
// 対象外、前後（1.05m）・横（2ウマ幅）とも境界は含まない（<）。
// 判定はフレーム開始時点のスナップショットで行う（同期型モデル）
export function laneMoveSideBlocked(r, runners, dirSign) {
  for (const o of runners) {
    if (o.index === r.index || o.finished) continue;
    const laneDiff = (o.lane - r.lane) * dirSign;
    if (laneDiff <= 0 || laneDiff >= V1_PARAMS.sideBlockLaneWidth) continue;
    if (Math.abs(o.position - r.position) >= V1_PARAMS.sideBlockGapMeters) continue;
    return true;
  }
  return false;
}
export function inJustBehind(gap, lat) {
  return gap < 0 && -gap <= V1_PARAMS.justBehindGapMeters && lat <= V1_PARAMS.justBehindLaneWidth;
}
export function inNearby(gap, lat) {
  return Math.abs(gap) <= V1_PARAMS.nearbyGapMeters && lat <= V1_PARAMS.nearbyLaneWidth;
}
// 囲まれた（wiki）: 前/後/外の3矩形のいずれかに他個体がいるか。
// laneDiff は相手 - 自分 のレーン差 [ウマ幅]（外側 +）
// ※スキルDBの surrounded 条件（2人以上からの包囲）とは別概念で、
//   surrounded の評価には使わない（V1_PARAMS のコメント参照）
export function inSurroundedArea(gap, laneDiff) {
  const front =
    gap > 0 && gap <= V1_PARAMS.surroundedFrontGapMeters && Math.abs(laneDiff) <= V1_PARAMS.surroundedFrontLaneWidth;
  const back =
    gap < 0 && -gap <= V1_PARAMS.surroundedBackGapMeters && Math.abs(laneDiff) <= V1_PARAMS.surroundedBackLaneWidth;
  const outer =
    laneDiff > 0 && laneDiff <= V1_PARAMS.surroundedOuterLaneWidth && Math.abs(gap) <= V1_PARAMS.surroundedOuterGapMeters;
  return front || back || outer;
}

// スタート補正（SRC-018）: 1.0 + 0.05 × (現在レーン距離 / 最大レーン距離)。
// レーン距離はコース幅単位で渡す。スタートから最初のコーナーまで発生する
export function laneStartCorrection(currentLaneCourse, maxLaneDistanceCourse) {
  const max = Math.max(maxLaneDistanceCourse ?? V1_PARAMS.laneMaxDistanceCourseDefault, 1e-9);
  return 1 + V1_PARAMS.laneStartCorrectionPerRatio * (Math.max(currentLaneCourse, 0) / max);
}

// レーン移動目標速度 [ウマ幅/秒]（LANE-002、SRC-018）。
// lateralAddCoursePerSec は lateralSpeed スキル効果の合計で、現在速度への
// 直接加算分（コース幅/秒）。corrections.rankFactor は順位補正（終盤のみ、
// 呼び出し側で 1 + 0.01 × 順位）、corrections.startFactor はスタート補正
// （スタートから最初のコーナーまで、呼び出し側で laneStartCorrection）。
// 補正は基礎項にのみ掛かり、スキル加算分には掛からない。
// 合計は実際のレーン移動速度の上限 clamp(…, 0, 0.6) [コース幅/秒] を受ける
export function laneTargetSpeedLanesPerSec(correctedPower, lateralAddCoursePerSec = 0, corrections = {}) {
  const rankFactor = corrections.rankFactor ?? 1;
  const startFactor = corrections.startFactor ?? 1;
  const coursePerSec =
    V1_PARAMS.laneSpeedCoef *
      (V1_PARAMS.laneSpeedBase + V1_PARAMS.laneSpeedPerPower * Math.max(correctedPower, 0)) *
      rankFactor *
      startFactor +
    lateralAddCoursePerSec;
  const clamped = Math.min(
    Math.max(coursePerSec, 0),
    V1_PARAMS.laneSpeedMaxCoursePerSec,
  );
  return clamped * V1_PARAMS.courseWidthLanes;
}

// 目標レーンの決定（LANE-002、SRC-018 本文で直接確認した規則）。
// 単位はすべてウマ幅（paceDownTargetLaneCourse / normalModeLaneStepCourse は
// コース幅単位のパラメータを内部で換算する）。
// s: {
//   currentLane, prevTarget, prevMode, hpOut, straightCourse, skillTargetLane,
//   paceDown, phaseIdx (0=序盤/1=中盤/2=終盤), forceNormal,
//   overtakeActive, overtakeCandidates: [{ lane, side: "in"|"out" }],
//   laneSpaceIn, laneSpaceOut （レーンスペース [ウマ幅]。省略時は無限大
//   = 破棄条件が効かない）,
//   innerBlocked, innerBlockerLane, outerBlocked,
//   afterFinalCorner, finalCornerLane, blockedTowardTarget
// }
// 再設定トリガー（SRC-018）: 目標レーンとの距離が0.5ウマ幅以下、または
// 目標レーン側でブロックされているとき。通常モード／追い越しモード／
// スキル効果への移行も強制変更トリガーになる。それ以外のフレームでは
// 前回の目標レーンを保持する。戻り値 { target, mode }
export function decideLaneTarget(s) {
  const W = V1_PARAMS.courseWidthLanes;
  const clampLane = (x) => Math.min(Math.max(x, 0), W - 1);
  if (s.straightCourse) return { target: s.currentLane, mode: "normal" };
  if (s.hpOut) return { target: s.currentLane, mode: "normal" };
  if (s.skillTargetLane != null) {
    return { target: clampLane(s.skillTargetLane), mode: "skill" };
  }
  const mode = s.overtakeActive && !s.forceNormal ? "overtake" : "normal";
  const modeChanged = s.prevMode != null && s.prevMode !== mode;
  const needRetarget =
    s.prevTarget == null ||
    Math.abs(s.prevTarget - s.currentLane) <= V1_PARAMS.laneRetargetDistanceLanes ||
    !!s.blockedTowardTarget ||
    modeChanged;
  if (!needRetarget) return { target: s.prevTarget, mode };
  if (mode === "overtake") {
    const cands = s.overtakeCandidates ?? [];
    if (cands.length) {
      const phaseName = s.phaseIdx <= 0 ? "early" : s.phaseIdx === 1 ? "mid" : "late";
      const factors = V1_PARAMS.overtakePhaseFactors[phaseName];
      const spaceIn = s.laneSpaceIn ?? Infinity;
      const spaceOut = s.laneSpaceOut ?? Infinity;
      // 決定方法1（SRC-018）: 移動側がブロックされている候補と、
      // レーンスペースが移動距離より小さい候補を破棄する。「移動側が
      // ブロックされている」は、横ブロック範囲内の最近接ウマとの横距離
      // （= レーンスペース）が移動距離未満であることとして、レーンス
      // ペース判定へ一元化した（解釈の記録は KB LANE-002）
      const kept = cands.filter((c) => {
        const dist = Math.abs(c.lane - s.currentLane);
        const space = c.side === "out" ? spaceOut : spaceIn;
        return space >= dist;
      });
      if (!kept.length) {
        // 候補が全て破棄されたら現在レーンを候補として受け入れる
        // （umamusu.wiki「Lane Overtake Mode」の記述に従う）
        return { target: s.currentLane, mode };
      }
      let best = null;
      for (const c of kept) {
        const score = Math.abs((c.lane - s.currentLane) * (factors[c.side] ?? 1));
        if (!best || score < best.score || (score === best.score && c.lane < best.lane)) {
          best = { lane: c.lane, score };
        }
      }
      // 決定方法3（SRC-018）: 有力候補が最終コーナー以降レーンより
      // 内側で、その方向がブロックされておらず、レーンスペースが
      // 最終コーナー以降レーンまでの移動距離より大きければ、最終
      // コーナー以降レーンを目標レーンにする。方向は最終コーナー
      // 以降レーンが現在レーンのどちら側かで決める（通常は外側）
      if (s.finalCornerLane != null && best.lane < s.finalCornerLane) {
        const outward = s.finalCornerLane >= s.currentLane;
        const space = outward ? spaceOut : spaceIn;
        const blockedSide = outward ? s.outerBlocked : s.innerBlocked;
        const dist = Math.abs(s.finalCornerLane - s.currentLane);
        if (!blockedSide && space > dist) {
          return { target: clampLane(s.finalCornerLane), mode };
        }
      }
      return { target: clampLane(best.lane), mode };
    }
    // 対象を全て失った後の継続中など、候補が無ければ前回の目標を保持する
    return { target: s.prevTarget ?? s.currentLane, mode };
  }
  // 通常モード（SRC-018）
  if (s.paceDown) {
    return { target: clampLane(V1_PARAMS.paceDownTargetLaneCourse * W), mode };
  }
  const step = V1_PARAMS.normalModeLaneStepCourse * W;
  if ((s.phaseIdx === 0 || s.phaseIdx === 1) && !s.innerBlocked) {
    return { target: clampLane(s.currentLane - step), mode };
  }
  if (
    s.phaseIdx === 1 &&
    s.innerBlocked &&
    s.innerBlockerLane != null &&
    s.currentLane - s.innerBlockerLane < V1_PARAMS.midBlockLateralThresholdLanes
  ) {
    return {
      target: clampLane(
        Math.min(s.currentLane + step, s.innerBlockerLane + V1_PARAMS.midBlockTargetOffsetLanes),
      ),
      mode,
    };
  }
  if (
    s.afterFinalCorner &&
    !s.outerBlocked &&
    s.finalCornerLane != null &&
    s.finalCornerLane > s.currentLane
  ) {
    return { target: clampLane(Math.min(s.currentLane + step, s.finalCornerLane)), mode };
  }
  return { target: s.currentLane, mode };
}

// レーンスペース [ウマ幅]（SRC-018 決定方法1の定義）: 移動側で最も近くに
// いる、前後距離が近いウマ娘との横距離の絶対値。該当するウマ娘がいない
// 場合は、レーン距離の最大値（外側）／最小値（内側）から現在レーン距離を
// 引いた値の絶対値。「前後距離が近い」の具体的な範囲は原文に無いため、
// 横ブロックの前後条件（前後各1.05m）を採用した（転記資料の「開き」の
// 定義、umamusu.wiki の Side Blocking とも整合。KB LANE-002 に記録）。
// 横ブロックの範囲内に同レーンのウマがいる場合は、その横距離（0）が
// 両側の開きを制限するものとして扱う
export function laneSpaceLanes(r, runners, side) {
  const maxLane = V1_PARAMS.courseWidthLanes - 1;
  let best = null;
  for (const o of runners) {
    if (o.index === r.index || o.finished) continue;
    if (Math.abs(o.position - r.position) > V1_PARAMS.sideBlockGapMeters) continue;
    const d = side === "out" ? o.lane - r.lane : r.lane - o.lane;
    if (d < 0) continue;
    if (best == null || d < best) best = d;
  }
  if (best != null) return best;
  return side === "out" ? maxLane - r.lane : r.lane;
}

// 追い越しモードの候補（SRC-018「目標レーン候補の選定手順」）。
// 馬群候補: 対象の馬群（対象から前後3m・左右2ウマ幅以内の連鎖で広げた
// 集団）の両端から、内候補 = 最内メンバーのレーン - 1、外候補 = 最外
// メンバーのレーン + 1 [ウマ幅]。自分は馬群に含めない。
// - 最小（最大）レーン距離を超える候補は候補にならない（v7 で実装。
//   従来は端値へ clamp して残していた）。レーン距離の範囲はエンジンの
//   レーン域 [0, コース幅-1] で判定する
// - 馬群候補は、視界条件（自身の距離〜端のウマの距離 + 0.5m の回廊内に、
//   候補レーン ± 0.8ウマ幅の視界内のウマがいない）を満たした場合に
//   追加する（v7 で実装）
// - 対象と無関係の追加候補（v7 で実装）: 序中盤で内側が空いていて現在
//   レーン距離 > 1ウマ幅なら 現在 - 1ウマ幅、それ以外は現在レーン。
//   視界条件（自身の距離〜最も近い追い越し対象の距離 + 3m の回廊内に、
//   候補レーン ± 0.8ウマ幅の視界内のウマがいない）を満たした場合に
//   追加する。回廊上限は v9 で「自身以外最後尾のウマ娘 + 3m」（SRC-018
//   原文と SRC-026 の一致）と記録してきたが、v27 の kachi 差分照合
//   （#19）で、ゲーム側の実体は「追い越し対象のうち最も近い対象の
//   距離 + 3.0」（min_target_dist）であることが判明した。対象集合の
//   中では最後尾の対象 = 最も近い対象であり、v9 以来の実装（対象集合
//   内の最小距離 + 3m）はゲーム側と一致していたため、v27 では記録の
//   差し替えのみを行い挙動は変えていない（KB LANE-002 に記録）
// - 視界条件で候補を塞ぐウマは、原文の「追い越し対象ウマ娘」ではなく
//   転記資料・umamusu.wiki に合わせて「視界内の全てのウマ」と読む。
//   「視界内」は自エンジンの視界定義（前方、現在視界以内）で判定し、
//   横方向の視界錐は従来どおり未実装の範囲とする
// opts: { visionMeters, phaseIdx, innerBlocked }
export function overtakeLaneCandidates(r, runners, opts = {}) {
  if (!r.overtakeTargets || r.overtakeTargets.size === 0) return [];
  const vision = opts.visionMeters ?? V1_PARAMS.visionMeters;
  const phaseIdx = opts.phaseIdx ?? 1;
  const group = new Set(r.overtakeTargets);
  group.delete(r.index);
  let grew = true;
  while (grew) {
    grew = false;
    for (const o of runners) {
      if (o.index === r.index || o.finished || group.has(o.index)) continue;
      for (const gi of group) {
        const g = runners[gi];
        if (!g) continue;
        if (
          Math.abs(o.position - g.position) <= V1_PARAMS.overtakeGroupGapMeters &&
          Math.abs(o.lane - g.lane) <= V1_PARAMS.overtakeGroupLateralLanes
        ) {
          group.add(o.index);
          grew = true;
          break;
        }
      }
    }
  }
  // 馬群の両端のウマ（同レーンに複数いれば最も前にいるウマを端とする）
  let innerUma = null;
  let outerUma = null;
  for (const gi of group) {
    const o = runners[gi];
    if (!o || o.finished) continue;
    if (
      innerUma == null ||
      o.lane < innerUma.lane ||
      (o.lane === innerUma.lane && o.position > innerUma.position)
    ) {
      innerUma = o;
    }
    if (
      outerUma == null ||
      o.lane > outerUma.lane ||
      (o.lane === outerUma.lane && o.position > outerUma.position)
    ) {
      outerUma = o;
    }
  }
  if (!innerUma || !outerUma) return [];
  const off = V1_PARAMS.overtakeCandidateOffsetLanes;
  const maxLane = V1_PARAMS.courseWidthLanes - 1;
  const band = V1_PARAMS.overtakeCandidateVisionBandLanes;
  // 回廊 [自身の距離, 上限の距離] 内に、候補レーン ± band [ウマ幅] の
  // 視界内のウマがいなければ候補を追加できる
  const corridorClear = (candidateLane, boundPosition) => {
    for (const o of runners) {
      if (o.index === r.index || o.finished) continue;
      if (o.position < r.position) continue;
      if (o.position - r.position > vision) continue;
      if (o.position > boundPosition) continue;
      if (Math.abs(o.lane - candidateLane) <= band) return false;
    }
    return true;
  };
  const cands = [];
  const inLane = innerUma.lane - off;
  if (
    inLane >= 0 &&
    corridorClear(inLane, innerUma.position + V1_PARAMS.overtakePackCorridorExtraMeters)
  ) {
    cands.push({ lane: inLane, side: "in" });
  }
  const outLane = outerUma.lane + off;
  if (
    outLane <= maxLane &&
    corridorClear(outLane, outerUma.position + V1_PARAMS.overtakePackCorridorExtraMeters)
  ) {
    cands.push({ lane: outLane, side: "out" });
  }
  // 対象と無関係の追加候補
  let independent;
  if ((phaseIdx === 0 || phaseIdx === 1) && !opts.innerBlocked && r.lane > off) {
    independent = { lane: r.lane - off, side: "in" };
  } else {
    independent = { lane: r.lane, side: "in" };
  }
  // 回廊上限の基準は「最も近い追い越し対象」の距離（v27、kachi 差分 #19。
  // ゲーム側 search_overtake の min_target_dist + 3.0）。対象は全て前方に
  // いるため、対象集合内の最小距離 = 最も近い対象であり、v9 以来の
  // 「自身以外で最も後ろの対象」という記録と実体は同一だった（KB LANE-002）
  let nearestTarget = null;
  for (const ti of r.overtakeTargets) {
    const t = runners[ti];
    if (t && (nearestTarget == null || t.position < nearestTarget)) {
      nearestTarget = t.position;
    }
  }
  const independentBound =
    (nearestTarget ?? r.position) + V1_PARAMS.overtakeIndependentCorridorExtraMeters;
  if (
    !cands.some((c) => c.lane === independent.lane) &&
    corridorClear(independent.lane, independentBound)
  ) {
    cands.push(independent);
  }
  return cands;
}

// レーン移動スキル発動中に移動した次のフレームの目標速度アップ [m/s]（SRC-024）
export function laneMoveTargetSpeedBonus(correctedPower) {
  return Math.sqrt(V1_PARAMS.laneMoveTargetSpeedCoef * Math.max(correctedPower, 0));
}

// ---------------------------------------------------------------------------
// 乱数: 用途・試行・個体・スキルごとに分離した決定的ストリーム
// ---------------------------------------------------------------------------
function hashString(str) {
  // FNV-1a 32bit
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ストリームは (seed, trial, purpose, runnerIndex, skillKey) で一意に決まる。
// 1つのスキルを無効化しても他のストリームの乱数列は一切ずれない（差分測定への備え）。
export function makeStream(seed, trial, purpose, runnerIndex = -1, skillKey = "") {
  const h = hashString(`${seed}|${trial}|${purpose}|${runnerIndex}|${skillKey}`);
  return mulberry32(h);
}

// ---------------------------------------------------------------------------
// スキル発動率（STATUS-002）: 賢さの表示値のみを参照し、やる気等の補正を受けない
// 発動率 = max(100 - 9000 / 賢さ, 20) %（2026-12-21 本人訂正）
// ---------------------------------------------------------------------------
export function skillActivationRate(displayWisdom) {
  if (!(displayWisdom > 0)) return 0.2;
  return Math.max(100 - 9000 / displayWisdom, 20) / 100;
}

// 賢さ乱数（SPEED-001）: 区間（距離の1/24）ごとに変化。
// 上限% = (補正賢さ/5500) × log10(補正賢さ×0.1)、下限 = 上限 - 0.65%。
// 範囲内の分布は一様分布・重みづけなし（2026-12-23 本人確認で確定）。
export function wisdomRandomBounds(correctedWisdom) {
  if (correctedWisdom <= 0) return [0, 0];
  const upper = (correctedWisdom / 5500) * Math.log10(correctedWisdom * 0.1);
  return [(upper - 0.65) / 100, upper / 100];
}

// ---------------------------------------------------------------------------
// コース形状ヘルパー
// ---------------------------------------------------------------------------
export function phaseAtRatio(ratio) {
  // RACE-001 の解釈案（スタミナモジュールと同一）: 序盤 0〜4/24、中盤 4/24〜16/24、終盤 16/24〜
  if (ratio < 4 / 24) return 0;
  if (ratio < 16 / 24) return 1;
  return 2;
}

function phaseInterval(course, phaseName) {
  const d = course.distance;
  if (phaseName === "early") return [0, (d * 4) / 24];
  if (phaseName === "mid") return [(d * 4) / 24, (d * 16) / 24];
  if (phaseName === "secondHalf") return [d / 2, d];
  return [(d * 16) / 24, d]; // late / lastSpurt
}

function slopePercentAt(course, position) {
  for (const seg of course.slopeSegments ?? []) {
    if (position >= seg.start && position < seg.end) return seg.slopePercent;
  }
  return 0;
}

function shapeSegmentAt(course, position) {
  for (const seg of course.shapeSegments ?? []) {
    if (position >= seg.startM && position < seg.endM) return seg;
  }
  return null;
}

function cornerSegments(course) {
  return (course.shapeSegments ?? []).filter((s) => s.type === "corner");
}

function finalCornerSegment(course) {
  const cs = cornerSegments(course);
  return cs.length ? cs[cs.length - 1] : null;
}

function backStraightSegment(course) {
  // 向正面: 最終コーナーの直前にある直線（近似）
  const segs = [...(course.shapeSegments ?? [])].sort((a, b) => a.startM - b.startM);
  const fc = finalCornerSegment(course);
  if (!fc) return null;
  const before = segs.filter((s) => s.endM <= fc.startM && s.type === "straight");
  return before.length ? before[before.length - 1] : null;
}

// 区間種別 → 位置区間の集合
function segmentIntervals(course, segment) {
  const d = course.distance;
  const fc = finalCornerSegment(course);
  switch (segment) {
    case "corner":
    case "anyCorner":
      return cornerSegments(course).map((s) => [s.startM, s.endM]);
    case "straight":
      return (course.shapeSegments ?? [])
        .filter((s) => s.type === "straight")
        .map((s) => [s.startM, s.endM]);
    case "finalCorner":
      return fc ? [[fc.startM, fc.endM]] : [];
    case "finalStraight":
      return course.finalStraightStartM != null ? [[course.finalStraightStartM, d]] : [];
    case "afterFinalCorner":
      return fc ? [[fc.startM, d]] : [];
    case "finalCornerSecondHalf":
      return fc ? [[(fc.startM + fc.endM) / 2, fc.endM]] : [];
    case "cornerNotFinal":
      return cornerSegments(course)
        .filter((s) => s !== fc)
        .map((s) => [s.startM, s.endM]);
    case "backStraight": {
      const bs = backStraightSegment(course);
      return bs ? [[bs.startM, bs.endM]] : [];
    }
    case "notCorner": {
      const out = [];
      let cur = 0;
      for (const s of cornerSegments(course)) {
        if (s.startM > cur) out.push([cur, s.startM]);
        cur = Math.max(cur, s.endM);
      }
      if (cur < d) out.push([cur, d]);
      return out;
    }
    case "uphill":
      return (course.slopeSegments ?? []).filter((s) => s.slopePercent > 0).map((s) => [s.start, s.end]);
    case "downhill":
      return (course.slopeSegments ?? []).filter((s) => s.slopePercent < 0).map((s) => [s.start, s.end]);
    case "fullSpurt":
      // v35: 全開スパートは区間ではなく状態として扱う（SKILL-014）。
      // 「中」は evalCheck の状態判定、「どこか」は prepareSkillStages
      // で抽選保留化され発動時に窓が置き換わるため、この区間は
      // どちらの経路でも実質使われない（〜v34 は終盤区間全体への
      // 読み替えとして使っていた）
      return [[(d * 16) / 24, d]];
    default:
      return null; // 未対応の区間種別
  }
}

function isInSegment(course, position, segment) {
  const intervals = segmentIntervals(course, segment);
  if (intervals === null) return false;
  return intervals.some(([a, b]) => position >= a && position < b);
}

// コーナー番号指定から対象コーナーの区間 [startM, endM] を返す（v26、
// 監査C-4）。cornerIndex は先頭から1始まり、cornerFromFinal は最終
// コーナーからの相対位置（0=最終、-1=1つ手前）。対象コーナーがコースに
// 無い場合は null
function cornerIntervalAt(course, nc) {
  const cs = cornerSegments(course);
  let idx = null;
  if (nc.cornerIndex != null) idx = nc.cornerIndex - 1;
  else if (nc.cornerFromFinal != null) idx = cs.length - 1 + nc.cornerFromFinal;
  if (idx == null || idx < 0 || idx >= cs.length) return null;
  const seg = cs[idx];
  return [seg.startM, seg.endM];
}

// trackSegment 条件の位置判定。コーナー番号指定（cornerIndex /
// cornerFromFinal）がある場合はそのコーナーの中だけを対象にする
// （v26、監査C-4。〜v25 は番号を見ず「いずれかのコーナー内」で
// 判定していた）。番号指定が無い場合は従来どおり区間種別で判定する
function isInTrackSegment(course, position, nc) {
  if (nc.cornerIndex != null || nc.cornerFromFinal != null) {
    const iv = cornerIntervalAt(course, nc);
    return iv != null && position >= iv[0] && position < iv[1];
  }
  return isInSegment(course, position, nc.segment);
}

// 区間集合どうしの積集合
function intersectIntervals(a, b) {
  const out = [];
  for (const [a0, a1] of a) {
    for (const [b0, b1] of b) {
      const lo = Math.max(a0, b0);
      const hi = Math.min(a1, b1);
      if (hi > lo) out.push([lo, hi]);
    }
  }
  return out.sort((x, y) => x[0] - y[0]);
}

function positionInIntervals(intervals, position) {
  return (intervals ?? []).some(([a, b]) => position >= a && position < b);
}

// ---------------------------------------------------------------------------
// 条件評価
// ctx: { course, setup, runnerCount, runnersStatic, unevaluated, runtimeRunners,
//        raceActivatedNames:Set, raceTotalActivations, frameFired: [] }
// state: フレーム時点の自個体スナップショット（後述 makeState）
// ---------------------------------------------------------------------------
export function distanceCategory(distance) {
  if (distance <= 1400) return "短距離";
  if (distance <= 1800) return "マイル";
  if (distance <= 2500) return "中距離";
  return "長距離";
}

function rangeCheck(value, nc) {
  if (nc.exact !== undefined && value !== nc.exact) return false;
  if (nc.min !== undefined && value < nc.min) return false;
  if (nc.max !== undefined && value > nc.max) return false;
  if (nc.minExclusive !== undefined && value <= nc.minExclusive) return false;
  if (nc.maxExclusive !== undefined && value >= nc.maxExclusive) return false;
  return true;
}

// gap 系条件（gapToLeader / gapToNeighbor）の単位換算:
// 正規化データの min/max 等は、原表記が「バ身」のものはバ身数、「m」のものは
// m の数値がそのまま入っており単位が混在している（スキルDB全件で
// gapToLeader 62件中7件、gapToNeighbor 56件全件がバ身表記。2026-12-23 実測）。
// 原表記（raw のラベル／値に「バ身」を含む）ものは 1バ身 = 2.5m（2026-12-23
// 本人決定）で m 換算してから照合する。m 表記のものは換算しない。
export function gapRangeInMeters(nc) {
  const raw = nc.raw ?? {};
  const isBodies =
    String(raw.label ?? "").includes("バ身") || String(raw.value ?? "").includes("バ身");
  if (!isBodies) return nc;
  const scaled = { ...nc };
  for (const k of ["exact", "min", "max", "minExclusive", "maxExclusive"]) {
    if (scaled[k] !== undefined) scaled[k] = scaled[k] * BODY_LENGTH_M;
  }
  return scaled;
}

// 脚質条件の照合: 大逃げは逃げ作戦の一種として、逃げ条件を満たすものとして扱う
export function styleMatches(runnerStyleJp, requiredStyle) {
  if (runnerStyleJp === requiredStyle) return true;
  return requiredStyle === "逃げ" && runnerStyleJp === "大逃げ";
}

// ---------------------------------------------------------------------------
// 人気推定（POP-001: note t-snow「レースでの人気が決まる仕組み」。
// 2023-05-18 公開・2024-01-14 更新。2026-12-23 に本文を直接取得して照合）
// ---------------------------------------------------------------------------
// 記事で解明されている範囲（ここまでは式どおりに実装する）:
// - 人気値は3つ（左・中・右の印に対応）。φ(x) は出走メンバー内での偏差値
//   左 = φ(スピード補正値 × φ(根性)^0.5)
//   中 = φ(スタミナ補正値 × φ(根性)^0.8 × φ(賢さ)^0.6)
//   右 = φ(パワー補正値 × φ(賢さ)^0.5)
// - 補正値（根性・賢さには補正を掛けない）:
//   スピード補正値 = (スピード + スキル補正) × 距離適性係数 × やる気係数
//   スタミナ補正値 = (スタミナ + スキル補正) × やる気係数
//   パワー補正値 = (パワー + スキル補正) × 距離適性係数 × バ場適性係数
//     × やる気係数
// - スキル補正: 対応ステータスへの加算で、白20・金60・進化60が目安。
//   固有・緑スキル以外は発動率 (1 - 90/賢さ) で按分する。条件が合わず
//   発動しないスキルは除外する。根性・賢さへの補正は人気に反映されない
// - 印は人気値ごとに上位5人へ ◎○▲△△ の順に付く
// 最終人気の決定式は記事でも未解明（印ボーナス・70overボーナス・55の壁
// などの要素が知られているのみ）のため、順位付けは popularityAxisScore の
// 近似とする。旧方式（ステータス合計順）は廃止した。

// 偏差値: 平均50・標準偏差10。標準偏差は母標準偏差（÷N）を用いる
// （記事は偏差値の算出方法を明示していないため、一般的な偏差値の定義に
// よる近似）。全員同値なら全員50
export function deviationValues(values) {
  const n = values.length;
  if (!n) return [];
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  if (sd === 0) return values.map(() => 50);
  return values.map((v) => 50 + (10 * (v - mean)) / sd);
}

const POPULARITY_UNIQUE_KINDS = new Set([
  "mainUnique",
  "inheritedUnique",
  "inheritedEvolvedUnique",
]);

// スキル補正値の目安（記事: 白20・金60・進化60。固有は記事の計算例で60。
// 継承固有は「白より若干小さい」とされるが数値が無いため白と同じ20とする
// 近似。継承進化固有は進化扱いで60とする近似）
export function popularitySkillValue(def) {
  if (def.kind === "mainUnique" || def.kind === "inheritedEvolvedUnique") return 60;
  return goldSkillFlag(def) ? 60 : 20;
}

// 効果タイプ → 人気補正の対応ステータス（記事の傾向による推定）:
// 速度スキル → スピード、回復 → スタミナ、加速・視野・レーン移動 →
// パワー。速度と加速の両方を持つ複合は両方へ加える。status 効果は
// stat が speed/stamina/power の場合のみそのステータスへ（根性・賢さへの
// 補正は人気に反映されない）。相手対象の効果（デバフ等）は記事でも
// 補正が小さいとされる範囲で、対応ステータスの推定対象外とする（近似）
export function popularitySkillStats(def) {
  const stats = new Set();
  for (const b of def.blocks ?? []) {
    for (const e of b.effects ?? []) {
      if (isOpponentEffect(e)) continue;
      switch (e.type) {
        case "targetSpeed":
        case "currentSpeed":
          stats.add("speed");
          break;
        case "recovery":
          stats.add("stamina");
          break;
        case "acceleration":
        case "vision":
        case "lateralSpeed":
          stats.add("power");
          break;
        case "stretch":
          stats.add(e.unit === "m/s" ? "speed" : "power");
          break;
        case "status":
          if (e.stat === "speed" || e.stat === "stamina" || e.stat === "power") {
            stats.add(e.stat);
          }
          break;
        default:
          break;
      }
    }
  }
  return stats;
}

// 人気推定では評価できない／人気自体に依存する静的条件は「合致する」と
// して扱い、推定から落とさない（ゲート条件は人気計算時点で未割当のため
// 同じく合致扱い）
const POPULARITY_STATIC_PASS_TYPES = new Set([
  "popularity",
  "sameStyleAsFavorite",
  "gate",
]);

function popularitySkillCounts(def, runner, ctx) {
  const blocks = def.blocks ?? [];
  if (!blocks.length) return true;
  return blocks.some((b) =>
    (b.normalizedConditions ?? [])
      .filter((c) => c.role === "static")
      .every((c) => {
        if (POPULARITY_STATIC_PASS_TYPES.has(c.type)) return true;
        const before = ctx.unevaluated.size;
        const ok = evalStatic(c, runner, ctx);
        if (ctx.unevaluated.size > before) {
          // 評価できない条件は合致扱いにし、記録も戻す
          for (const k of [...ctx.unevaluated].slice(before)) ctx.unevaluated.delete(k);
          return true;
        }
        return ok;
      }),
  );
}

const POPULARITY_MOTIVATION_FACTOR = {
  great: 1.04,
  good: 1.02,
  normal: 1.0,
  bad: 0.98,
  awful: 0.96,
};

// 人気値3種・印・最終スコアの算出（POP-001）。
// ctx（任意）: { course, setup, runnersStatic } を渡すと、静的条件が
// 合わないスキルをスキル補正から除外する（記事の仕様）。ctx が無い場合は
// 全スキルを補正対象とする（単体テスト・簡易呼び出し用）
// 戻り値: [{ left, mid, right, marks, score }]（marks は印の数 0〜3）
// スキル補正合計値（ステータス別）。発動率 = 1 - 90/賢さ（記事）を
// 固有・緑スキル以外へ適用する。ctx と runner（構築済み個体）を渡すと
// 静的条件が合わないスキルを除外する
export function popularitySkillBonuses(raw, runner = null, ctx = null) {
  const wisdom = raw.stats?.wisdom ?? 0;
  const activationRate =
    wisdom > 0 ? Math.min(Math.max(1 - 90 / wisdom, 0), 1) : 0;
  const bonus = { speed: 0, stamina: 0, power: 0 };
  for (const def of raw.skills ?? []) {
    if (ctx && runner && !popularitySkillCounts(def, runner, ctx)) continue;
    // 固有系と緑スキル相当（パッシブ）は発動率を掛けない
    const rate =
      POPULARITY_UNIQUE_KINDS.has(def.kind) || isPassiveSkill(def)
        ? 1
        : activationRate;
    const v = popularitySkillValue(def) * rate;
    if (v === 0) continue;
    for (const stat of popularitySkillStats(def)) bonus[stat] += v;
  }
  return bonus;
}

export function popularityScores(rawRunners, ctx = null) {
  const n = rawRunners.length;
  const corrected = rawRunners.map((raw, i) => {
    const s = raw.stats ?? {};
    const wisdom = s.wisdom ?? 0;
    const bonus = popularitySkillBonuses(raw, ctx?.runnersStatic?.[i] ?? null, ctx);
    const motKey = MOTIVATION_KEYS[raw.motivation] ?? "great";
    const mot = POPULARITY_MOTIVATION_FACTOR[motKey] ?? 1;
    const distApt = COEFFICIENTS.aptitudeFactor[raw.aptitudes?.distance] ?? 1;
    const surfApt = COEFFICIENTS.aptitudeFactor[raw.aptitudes?.surface] ?? 1;
    return {
      speed: ((s.speed ?? 0) + bonus.speed) * distApt * mot,
      stamina: ((s.stamina ?? 0) + bonus.stamina) * mot,
      power: ((s.power ?? 0) + bonus.power) * distApt * surfApt * mot,
      guts: s.guts ?? 0,
      wisdom,
    };
  });
  const phiGuts = deviationValues(corrected.map((c) => c.guts));
  const phiWisdom = deviationValues(corrected.map((c) => c.wisdom));
  const pow = (phi, e) => Math.pow(Math.max(phi, 0), e);
  const left = deviationValues(
    corrected.map((c, i) => c.speed * pow(phiGuts[i], 0.5)),
  );
  const mid = deviationValues(
    corrected.map((c, i) => c.stamina * pow(phiGuts[i], 0.8) * pow(phiWisdom[i], 0.6)),
  );
  const right = deviationValues(
    corrected.map((c, i) => c.power * pow(phiWisdom[i], 0.5)),
  );
  // 印: 人気値ごとに上位5人（同値は index の小さい方を上位とする）
  const marks = new Array(n).fill(0);
  const axisMarks = [left, mid, right].map((axis) => {
    const order = axis
      .map((v, i) => ({ v, i }))
      .sort((a, b) => b.v - a.v || a.i - b.i);
    const set = new Set(order.slice(0, 5).map((o) => o.i));
    return set;
  });
  for (let i = 0; i < n; i++) {
    marks[i] = axisMarks.filter((set) => set.has(i)).length;
  }
  return corrected.map((_, i) => {
    const values = [left[i], mid[i], right[i]];
    const score = values.reduce(
      (sum, v, axis) => sum + popularityAxisScore(v, axisMarks[axis].has(i)),
      0,
    );
    return { left: left[i], mid: mid[i], right: right[i], marks: marks[i], score };
  });
}

// 最終人気への変換（1人気値分）の近似。記事で知られている要素のうち
// 数値化できる範囲だけを入れる:
// - 印ボーナス: 対応する人気値に大体+4。ただし「54の壁」により、
//   人気値が54以上の場合はほぼ加算されず、54未満でも加算後の値は
//   54付近が上限になる
// - 「55の壁」: 55を超えると伸びが大きく低下する（傾き0.05で近似）
// - 70overボーナス: 70を超えると大きなボーナス（+25で近似。記事は
//   「相当大きい」とするのみで大きさは未解明）
export function popularityAxisScore(v, hasMark) {
  const boosted = hasMark ? (v < 54 ? Math.min(v + 4, 54) : v) : v;
  if (boosted <= 55) return boosted;
  if (boosted < 70) return 55 + (boosted - 55) * 0.05;
  return 55 + 15 * 0.05 + 25;
}

// 人気順の推定（POP-001）。最終スコアの降順、同点は index の小さい方を
// 上位とする。ctx は popularityScores と同じ
export function computePopularity(rawRunners, ctx = null) {
  const scores = popularityScores(rawRunners, ctx);
  const order = scores
    .map((s, i) => ({ i, score: s.score }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const popularity = new Array(rawRunners.length);
  order.forEach((t, rankIdx) => {
    popularity[t.i] = rankIdx + 1;
  });
  return popularity;
}

// 枠番の割当（決定シート項目15）: 内枠指定は1〜3番、外枠指定は
// チャンミ（9人）7〜9番・LoH（12人）7〜12番のプールからランダムに割り、
// 競合はプール内でランダム。プールを超えた指定は残りの空き番号から割り当てる。
export function assignGates(runners, seed, trial) {
  const n = runners.length;
  const innerPool = [1, 2, 3].filter((g) => g <= n);
  const outerStart = n <= 9 ? Math.max(1, n - 2) : 7;
  const outerPool = [];
  for (let g = outerStart; g <= n; g++) outerPool.push(g);
  const used = new Set();
  const take = (pool, count, keyOf) => {
    const out = [];
    const candidates = pool.filter((g) => !used.has(g));
    const keyed = candidates
      .map((g) => ({ g, k: keyOf(g) }))
      .sort((a, b) => a.k - b.k || a.g - b.g);
    for (const { g } of keyed) {
      if (out.length >= count) break;
      used.add(g);
      out.push(g);
    }
    return out;
  };
  const groups = { inner: [], outer: [], random: [] };
  runners.forEach((r, i) => {
    const pref = r.gatePreference ?? "random";
    groups[pref === "inner" || pref === "outer" ? pref : "random"].push(i);
  });
  const assignTo = (indices, gates) => {
    const keyed = indices
      .map((i) => ({ i, k: makeStream(seed, trial, "gate", i)() }))
      .sort((a, b) => a.k - b.k || a.i - b.i);
    keyed.forEach(({ i }, j) => {
      runners[i].gate = gates[j];
    });
  };
  // 内枠 → 外枠 → ランダムの順に割り、不足分は残り番号で補う
  const leftovers = () => {
    const rest = [];
    for (let g = 1; g <= n; g++) if (!used.has(g)) rest.push(g);
    return rest;
  };
  for (const name of ["inner", "outer"]) {
    const idx = groups[name];
    if (!idx.length) continue;
    const pool = name === "inner" ? innerPool : outerPool;
    let gates = take(pool, idx.length, (g) => makeStream(seed, trial, "gatePool", g)());
    if (gates.length < idx.length) {
      gates = gates.concat(take(leftovers(), idx.length - gates.length, (g) => g));
    }
    assignTo(idx, gates);
  }
  if (groups.random.length) {
    assignTo(groups.random, take(leftovers(), groups.random.length, (g) => g));
  }
  return runners.map((r) => r.gate);
}

// 静的条件（実行前に分かるもの）。評価できない種類は false を返し、
// その種類名を ctx.unevaluated に記録する（握りつぶさない）。
export function evalStatic(nc, runner, ctx) {
  const { course, setup } = ctx;
  switch (nc.type) {
    case "raceDistance": {
      const d = course.distance;
      if (nc.categories) return nc.categories.includes(distanceCategory(d));
      if (nc.excludeCategories) return !nc.excludeCategories.includes(distanceCategory(d));
      if (nc.meters) return rangeCheck(d, nc.meters);
      if (nc.excludeMeters) {
        // excludeMeters は数値配列（例: [2200]、「○○m以外」分岐）が標準形式。
        // 範囲オブジェクト形式も後方互換として扱う（v22）
        return Array.isArray(nc.excludeMeters)
          ? !nc.excludeMeters.includes(d)
          : !rangeCheck(d, nc.excludeMeters);
      }
      return true;
    }
    case "runningStyle":
      return (nc.styles ?? []).some((s) => styleMatches(runner.styleJp, s));
    case "surface":
      return (nc.surfaces ?? []).includes(course.surface);
    case "track": {
      const hit = (nc.trackNames ?? []).includes(course.venue);
      return nc.exclude ? !hit : hit;
    }
    case "region":
      // 国内／海外の区分（ロッツオブラヴ♡ の条件分岐で使用。原文照合で
      // 構造が確定したため v25 で評価対応）。海外は OVERSEAS_TRACKS の
      // 3場、国内はその補集合
      if (nc.region === "overseas") return OVERSEAS_TRACKS.includes(course.venue);
      if (nc.region === "domestic") return !OVERSEAS_TRACKS.includes(course.venue);
      return false;
    case "anyOf":
      // 静的条件の OR（例: ミリオンカードの「2200mより短い または
      // 2400mより長い」）。子条件は静的条件として再帰評価する（v22）
      return (nc.children ?? []).some((c) => evalStatic(c, runner, ctx));
    case "allOf":
      // 静的条件の AND（例: 場名＋距離の複合、表面＋バ場状態の複合）（v22）
      return (nc.children ?? []).every((c) => evalStatic(c, runner, ctx));
    case "branchCondition":
      // 条件分岐（転記要約の展開形）は子条件が全て静的なら静的評価できる。
      // All-in!! の人気条件無視の分岐判定（runRace のセットアップ走査）で使う（v23）
      if (nc.logic !== "anyOf")
        return (nc.children ?? []).every((c) => evalStatic(c, runner, ctx));
      return (nc.children ?? []).some((c) => evalStatic(c, runner, ctx));
    case "stat": {
      const key = { "スピード": "speed", "スタミナ": "stamina", "パワー": "power", "根性": "guts", "賢さ": "wisdom" }[nc.stat];
      if (!key) return false;
      return rangeCheck(runner.stats[key], nc);
    }
    case "mood": {
      const mine = MOOD_ORDER[runner.motivationJp];
      if (mine === undefined) return false;
      const v = String(nc.value ?? "");
      if (v.endsWith("以上")) {
        const base = MOOD_ORDER[v.slice(0, -2)];
        return base !== undefined && mine >= base;
      }
      return runner.motivationJp === v;
    }
    case "trackCondition": {
      const jp = TRACK_CONDITION_JP[setup.trackCondition] ?? "良";
      const hit = (nc.conditions ?? []).includes(jp) || nc.value === jp;
      return nc.exclude ? !hit : hit;
    }
    case "season":
      return setup.season != null && (nc.seasons ?? []).includes(setup.season);
    case "weather":
      return setup.weather != null && (nc.weathers ?? []).includes(setup.weather);
    case "direction":
      return setup.direction != null && setup.direction === nc.direction;
    case "distanceNature": {
      const isCore = course.distance % 400 === 0;
      if (nc.nature === "core") return isCore;
      if (nc.nature === "nonCore") return !isCore;
      return false;
    }
    case "cornerCount":
      return rangeCheck(cornerSegments(course).length, nc);
    case "gate":
      return runner.gate != null && rangeCheck(runner.gate, nc);
    case "opponentStyleCount": {
      const n = ctx.runnersStatic.filter((r, i) => i !== runner.index && r.styleJp === nc.style).length;
      return rangeCheck(n, nc);
    }
    case "sameStyleCount": {
      const n = ctx.runnersStatic.filter((r, i) => i !== runner.index && r.styleJp === runner.styleJp).length;
      return rangeCheck(n, nc);
    }
    case "sameStyleShare": {
      const n = ctx.runnersStatic.filter((r) => r.styleJp === runner.styleJp).length;
      return rangeCheck((n / ctx.runnerCount) * 100, nc);
    }
    case "sameSkillHolders": {
      const n = ctx.runnersStatic.filter((r) => r.skillNames.has(runner.currentSkillName)).length;
      return rangeCheck(n, nc);
    }
    case "namedSkillHolderExists":
      return ctx.runnersStatic.some((r) => r.skillNames.has(nc.skillName));
    case "inheritedSkillCount":
      return rangeCheck(runner.inheritedCount, nc);
    case "smallTrack":
      // 対象レース場の列挙文字列に場名が含まれるかで近似する
      return typeof nc.value === "string" && nc.value.includes(course.venue);
    case "trackSet":
      // 「国内10場」は Cascading Might（120171）のページで中央10場と
      // 同一の10場リスト（札幌・函館・新潟・福島・中山・東京・中京・
      // 京都・阪神・小倉）が明示されているため、同じ集合として扱う（v22）
      if (nc.value === "中央10場" || nc.value === "国内10場")
        return CENTRAL_TRACKS.includes(course.venue);
      return typeof nc.value === "string" && nc.value.includes(course.venue);
    case "raceGrade": {
      // v26（監査C-3、2026-12-24 本人決定）: G1かどうかは実行前設定
      // setup.isG1（run.mjs の --g1。既定は false=非G1）で指定する。
      // isG1 が boolean で与えられた場合、grade "g1" の成否はそれで
      // 決まる。それ以外の grade（localGraded 等）と、isG1 未指定時は
      // 従来どおり setup.grade との一致で判定する
      if (nc.grade === "g1" && typeof setup.isG1 === "boolean") return setup.isG1;
      return setup.grade != null && setup.grade === nc.grade;
    }
    case "not":
      // 否定の子条件（静的版。私だけの世界等の branchCondition 子条件）
      return !evalStatic(nc.child, runner, ctx);
    case "timeOfDay":
      return setup.timeOfDay != null && setup.timeOfDay === nc.value;
    case "popularity":
      // v1: 近似推定した人気で評価する（computePopularity 参照）
      // v23: All-in!! の「人気条件無視」が適用されている個体は、自身の
      // 人気が影響する条件を無視して常時成立とする（SKILL-007 参照）
      if (runner.ignorePopularity) return true;
      return runner.popularity != null && rangeCheck(runner.popularity, nc);
    case "sameStyleAsFavorite": {
      const favorite = ctx.runnersStatic.find((r) => r.popularity === 1);
      return favorite != null && styleMatches(runner.styleJp, favorite.styleJp);
    }
    default:
      ctx.unevaluated.add(`static:${nc.type}`);
      return false;
  }
}

// 動的条件（発動時点のレース状態で検証する）
// state: { position, time, rank, leaderPos, lastPos, positions[], lanes[],
//          hpRatio, inSpurt, spurtFastest, activeEffectCount, runner,
//          blocked, events, stageIndex, skillKey, currentBlock }
export function evalCheck(nc, state, ctx) {
  const { course } = ctx;
  const pos = state.position;
  const d = course.distance;
  switch (nc.type) {
    case "always":
      return true;
    case "rank": {
      const rangesList = nc.rangesList ?? (nc.ranges ? [nc.ranges] : []);
      if (!rangesList.length) return true;
      return rangesList.some((ranges) => rankInRanges(ranges, state.rank, ctx.runnerCount));
    }
    case "rankExact":
      // ちょうど指定順位のときだけ成立する（v37、最終チェック A-1）。
      // DB では 112402111 風上に立て #0 の branchCondition 子条件
      // （「または1位」分岐）にのみ存在し、〜v36 は評価実装がなく
      // default で未評価＋false になり分岐が到達不能だった
      return state.rank === nc.rank;
    case "phase": {
      if (nc.phase === "lastSpurt") return state.inSpurt;
      if (nc.phase === "secondHalf") return pos >= d / 2;
      const cur = phaseAtRatio(pos / d);
      const target = PHASE_INDEX[nc.phase];
      if (target === undefined) return false;
      if (nc.modifier === "onward") return cur >= target;
      if (nc.modifier === "before") return cur <= target;
      return cur === target;
    }
    case "trackSegment":
      // 「全開スパート中」は区間ではなく状態（発動フラグ）で判定する
      // （v35、SKILL-014。umasim の is_run_at_full_speed と同義）
      if (nc.segment === "fullSpurt") return state.runner?.fullSpurtActive === true;
      // コーナー番号指定がある場合はそのコーナーだけを対象にする（v26）
      return isInTrackSegment(course, pos, nc);
    case "progress": {
      const f = pos / d;
      if (nc.fractionMin !== undefined && f < nc.fractionMin) return false;
      if (nc.fractionMax !== undefined && f > nc.fractionMax) return false;
      return true;
    }
    case "remainingDistance": {
      const rem = d - pos;
      if (nc.metersExact !== undefined) {
        // 地点トリガー（trigger: "point"。残り距離の単一値指定に対する
        // 2026-12-24 本人決定）: 残り距離が指定値になる地点を通過する
        // 瞬間に判定する。発動位置は blockWindow がその地点ちょうど
        // （幅ゼロの区間）に置き、window 種別ステージの試行は通過した
        // フレームの1回限りであるため、ここでは「地点へ到達したか」
        // だけを見る。フレームの踏み越し量に左右される
        // |rem - exact| < 1 の近似は使わない。通過後に他の条件を
        // 満たしても、試行は済んでいるため発動しない
        if (nc.trigger === "point") return rem <= nc.metersExact;
        return Math.abs(rem - nc.metersExact) < 1;
      }
      if (nc.metersMin !== undefined && rem < nc.metersMin) return false;
      if (nc.metersMax !== undefined && rem > nc.metersMax) return false;
      return true;
    }
    case "slope": {
      const s = slopePercentAt(course, pos);
      const kind = s > 0 ? "up" : s < 0 ? "down" : "flat";
      // DB の正規化規約では平坦は 'none' と記録される（条件正規化設計）。
      // エンジン内部の 'flat' と同一視する（v18。〜v17 は 'none' を含む
      // 坂条件が平坦区間で一切成立しなかった）
      return (nc.slopes ?? []).some((x) => (x === "none" ? "flat" : x) === kind);
    }
    case "gapToLeader":
      return rangeCheck(state.leaderPos - pos, gapRangeInMeters(nc));
    case "gapToNeighbor": {
      const gnc = gapRangeInMeters(nc);
      const others = state.positions.filter((_, i) => i !== state.runner.index);
      if (nc.direction === "behind") {
        const behind = others.filter((p) => p < pos);
        if (!behind.length) return gnc.min !== undefined ? false : true;
        return rangeCheck(pos - Math.max(...behind), gnc);
      }
      const ahead = others.filter((p) => p > pos);
      if (!ahead.length) return gnc.min !== undefined ? false : true;
      return rangeCheck(Math.min(...ahead) - pos, gnc);
    }
    case "packPosition": {
      const span = state.leaderPos - state.lastPos;
      const frac = span > 1e-9 ? (state.leaderPos - pos) / span : 0;
      if (nc.fractionMin !== undefined && frac < nc.fractionMin) return false;
      if (nc.fractionMax !== undefined && frac > nc.fractionMax) return false;
      return true;
    }
    case "lastSpurt":
      return state.inSpurt && (!nc.fastest || state.spurtFastest);
    case "remainingHp":
      return rangeCheck(state.hpRatio * 100, nc);
    case "notKakari":
      return !state.runner.kakariActive;
    case "lateStart":
      // occurred が真なら「出遅れした」こと自体が条件。真偽の向きは
      // 正規化データの occurred フラグに従う（v0 と同じ解釈）
      return state.runner.lateStartOccurred === !!nc.occurred;
    case "noSkillEffectActive":
      return state.activeEffectCount === 0;
    case "skillEffectActive":
      return state.activeEffectCount > 0;
    case "runnersAhead": {
      const n = state.positions.filter((p, i) => i !== state.runner.index && p > pos).length;
      return rangeCheck(n, nc);
    }
    case "nearbyCount":
    case "surrounded": {
      // 「近くのウマ娘」の矩形（前後各3m・左右各3ウマ幅。2026-12-23 本人決定で
      // おんJウマ娘wiki 2023 を採用し、旧 proximityLanes=4.5 から変更）内の
      // 他個体数。surrounded は DB 上「2人以上からの包囲」(minCount) の
      // 人数条件であり、wiki の方向別「囲まれた」とは意味が異なるため、
      // 方向別矩形（inSurroundedArea）では評価せず人数方式を維持する
      const n = state.positions.filter(
        (p, i) =>
          i !== state.runner.index &&
          Math.abs(p - pos) <= (nc.proximityMeters ?? V1_PARAMS.nearbyGapMeters) &&
          Math.abs((state.lanes[i] ?? 0) - state.runner.lane) <= V1_PARAMS.nearbyLaneWidth,
      ).length;
      return rangeCheck(n, nc.minCount !== undefined ? { min: nc.minCount } : nc);
    }
    case "visibleCount": {
      // 視界は前方（v3: 個体ごとの現在視界。前方その範囲以内の他個体数）
      const vis = currentVision(state.runner, state.time);
      const n = state.positions.filter((p, i) => i !== state.runner.index && p > pos && p - pos <= vis).length;
      return rangeCheck(n, nc);
    }
    case "blockedAhead":
      return state.blocked;
    case "lanePosition": {
      // 内ラチ: 最内から 2ウマ幅以内（2026-12-24 本人決定でこの数値
      // 換算を確定。監査C-2、KB SKILL-009）
      if (nc.value === "内ラチ") return state.runner.lane <= 2;
      ctx.unevaluated.add(`check:lanePosition:${nc.value}`);
      return false;
    }
    case "neighborInside": {
      // すぐ内側にウマ娘がいる: 前後3m以内かつ内側 1.5ウマ幅以内
      return state.positions.some(
        (p, i) =>
          i !== state.runner.index &&
          Math.abs(p - pos) < 3 &&
          state.runner.lane - (state.lanes[i] ?? 0) > 0 &&
          state.runner.lane - (state.lanes[i] ?? 0) <= 1.5,
      );
    }
    case "runnerAheadKakari":
    case "runnerBehindKakari": {
      const others = ctx.runtimeRunners ?? [];
      return others.some((r) => {
        if (r.index === state.runner.index || !r.kakariActive) return false;
        return nc.type === "runnerAheadKakari" ? r.position > pos : r.position < pos;
      });
    }
    case "styleKakariCount": {
      const others = ctx.runtimeRunners ?? [];
      const n = others.filter(
        (r) => r.index !== state.runner.index && r.kakariActive && styleMatches(r.styleJp, nc.style ?? ""),
      ).length;
      return rangeCheck(n, nc);
    }
    case "branchCondition":
    case "anyOf": {
      const children = nc.children ?? [];
      if (nc.type === "branchCondition" && nc.logic !== "anyOf") {
        return children.every((c) => evalCondition(c, state, ctx));
      }
      return children.some((c) => evalCondition(c, state, ctx));
    }
    case "allOf":
      return (nc.children ?? []).every((c) => evalCondition(c, state, ctx));
    case "not":
      return !evalCondition(nc.child, state, ctx);
    default:
      ctx.unevaluated.add(`check:${nc.type}`);
      return false;
  }
}

function rankInRanges(ranges, rank, runnerCount) {
  const entries = Object.values(ranges ?? {});
  if (!entries.length) return true;
  let e = entries.find((x) => x.runners === runnerCount) ?? entries[0];
  let min = e.min;
  let max = e.max;
  if (e.runners !== runnerCount) {
    min = Math.max(1, Math.round((e.min * runnerCount) / e.runners));
    max = Math.min(runnerCount, Math.round((e.max * runnerCount) / e.runners));
  }
  return rank >= min && rank <= max;
}

// event 条件（このフレームに起きた出来事、または継続中の状態）
export function evalEvent(nc, state, ctx) {
  const ev = state.events ?? {};
  switch (nc.type) {
    case "rankUp":
      return !!ev.rankUp;
    case "rankDown":
      return !!ev.rankDown;
    case "overtaking":
      // 追い越し状態（継続状態として評価する）
      return state.runner.overtakeTargets.size > 0;
    case "overtakingStart":
      return !!ev.overtakingStart;
    case "lastSpurtStart":
      return !!ev.lastSpurtStart && (!nc.fastest || state.spurtFastest);
    case "laneChange": {
      const need = nc.lanes?.[0] ?? 1;
      return Math.abs(state.runner.lane - state.runner.initialLane) >= need;
    }
    case "anySkillActivation":
      // 自身の他スキルがこのフレームに発動した
      return (ctx.frameFired ?? []).some(
        (f) => f.runnerIndex === state.runner.index && f.key !== state.skillKey,
      );
    case "namedSkillActivated": {
      const fired = ctx.frameFired ?? [];
      if (nc.subject === "any") return fired.some((f) => f.name === nc.skillName);
      return fired.some((f) => f.runnerIndex === state.runner.index && f.name === nc.skillName);
    }
    case "anyOf":
      return (nc.children ?? []).some((c) => evalCondition(c, state, ctx));
    case "allOf":
      return (nc.children ?? []).every((c) => evalCondition(c, state, ctx));
    default:
      ctx.unevaluated.add(`event:${nc.type}`);
      return false;
  }
}

// accumulated の scope（early/mid/late/race/secondHalf/afterFinalCorner）を
// フェーズ別カウンタへ対応付ける。
// secondHalf は v34（残差 #4）で距離比1/2基準の専用カウンタへ差し替えた
// （ゲーム側 later_half = activate_skill_count_by_distance[1]、
// 発動位置が距離の後半（1/2以降）かどうかで数える。従来はフェーズ
// 合算 byPhase[1]+byPhase[2] ＝距離比1/6以降で、境界1/2 がフェーズ1の
// 内部にあるため再現できていなかった）。secondHalfCount を渡さない
// 呼び出し（追い越し回数）は従来のフェーズ合算のままにする
function scopedCount(byPhaseIndex, afterFinalCorner, total, scope, secondHalfCount = null) {
  switch (scope) {
    case "early":
      return byPhaseIndex[0];
    case "mid":
      return byPhaseIndex[1];
    case "late":
      return byPhaseIndex[2];
    case "secondHalf":
      return secondHalfCount ?? byPhaseIndex[1] + byPhaseIndex[2];
    case "afterFinalCorner":
      return afterFinalCorner;
    default:
      return total; // "race" または scope なし
  }
}

// accumulated 条件（レース中の蓄積量・履歴で検証する）
export function evalAccumulated(nc, state, ctx) {
  const t = state.runner.trackers;
  switch (nc.type) {
    case "skillActivationCount": {
      const n = scopedCount(
        t.activationsByPhaseIndex,
        t.activationsAfterFinalCorner,
        t.totalActivations,
        nc.scope,
        t.activationsSecondHalf ?? 0,
      );
      return rangeCheck(n, hasRange(nc) ? nc : { min: 1 });
    }
    case "otherSkillActivated": {
      // 第2段階以降では、前段の発動そのものがこの条件を満たすものとして扱う
      // （DB の「他の効果を発動済」は後段条件として前段発動を指す解釈。README 参照）
      if (state.stageIndex >= 1) return true;
      const own = t.activationsBySkill.get(state.skillKey) ?? 0;
      return t.totalActivations - own > 0;
    }
    case "namedSkillActivated": {
      if (nc.subject === "any") return ctx.raceActivatedNames.has(nc.skillName);
      return t.activatedSkillNames.has(nc.skillName);
    }
    case "recoveryActivationCount":
      return rangeCheck(t.recoveryActivations, hasRange(nc) ? nc : { min: 1 });
    case "teamSkillActivationCount": {
      // v3: チームラベルがある個体は、同チーム（自身を含む）の発動数合計で
      // 数える（リンケージヒーローの DB 注記「同チーム3人の発動カウンタ」に
      // 合わせる）。ラベルが無い場合は従来どおり全出走者の発動数合計で近似する
      let n;
      if (state.runner.team != null) {
        n = (ctx.runtimeRunners ?? [])
          .filter((r) => r.team === state.runner.team)
          .reduce((s, r) => s + (r.trackers?.totalActivations ?? 0), 0);
      } else {
        n = ctx.raceTotalActivations;
      }
      return rangeCheck(n, hasRange(nc) ? nc : { min: 1 });
    }
    case "passiveSkillActivationCount":
      return rangeCheck(state.runner.passiveAppliedCount, hasRange(nc) ? nc : { min: 1 });
    case "duelDuration":
      return t.duelEpisodeSec >= (nc.secondsMin ?? 0);
    case "duelCount":
      // 追い比べの発生回数（CHASE-001 のエピソード数）
      return rangeCheck(t.chaseEpisodes, hasRange(nc) ? nc : { min: 1 });
    case "overtakeCount": {
      const n = scopedCount(
        t.overtakesByPhaseIndex,
        t.overtakesAfterFinalCorner,
        t.overtakeCount,
        nc.scope,
      );
      return rangeCheck(n, hasRange(nc) ? nc : { min: 1 });
    }
    case "overtakeTargetDuration":
      // 受動: 「追い越し対象になっている時間」。ゲームデータの条件名
      // overtake_target_time に対応し、U-tools 個別ページの表示ラベルも
      // 「追い越し対象になっている時間」（受動）。以前は能動側
      // （自分が対象を持っている時間）で評価していた誤りを
      // 2026-12-23 の原典確認で訂正した
      return t.overtakenTargetSec >= (nc.secondsMin ?? 0);
    case "overtakingDurationNoRankChange":
      return t.overtakingNoRankChangeSec >= (nc.secondsMin ?? 0);
    case "blockedAheadDuration":
      return t.blockedSec >= (nc.secondsMin ?? 0);
    case "nearbyAheadDuration":
      return t.nearbyAheadSec >= (nc.secondsMin ?? 0);
    case "nearbyBehindDuration":
      return t.nearbyBehindSec >= (nc.secondsMin ?? 0);
    case "nearbyDuration":
      return t.nearbySec >= (nc.secondsMin ?? 0);
    case "rankMaintained": {
      // 前半の順位履歴から、同一ブロック内の rank 条件の範囲外／内にいた
      // 時間割合を数える。rank 条件が同一ブロックに無い場合は評価できない
      const rankCond = (state.currentBlock?.normalizedConditions ?? []).find(
        (c) => c.role === "check" && c.type === "rank",
      );
      if (!rankCond) {
        ctx.unevaluated.add("accumulated:rankMaintained:noRankSibling");
        return false;
      }
      const hist = t.rankHistoryFirstHalf;
      if (!hist.length) return true;
      const rangesList = rankCond.rangesList ?? (rankCond.ranges ? [rankCond.ranges] : []);
      const inside = hist.filter((rank) =>
        rangesList.some((ranges) => rankInRanges(ranges, rank, ctx.runnerCount)),
      ).length;
      const fracInside = inside / hist.length;
      const frac = nc.mode === "outside" ? 1 - fracInside : fracInside;
      return rangeCheck(frac * 100, nc);
    }
    case "previousStageFired":
      return state.stageIndex >= 1;
    case "anyOf":
      return (nc.children ?? []).some((c) => evalCondition(c, state, ctx));
    case "allOf":
      return (nc.children ?? []).every((c) => evalCondition(c, state, ctx));
    default:
      ctx.unevaluated.add(`accumulated:${nc.type}`);
      return false;
  }
}

function hasRange(nc) {
  return nc.min !== undefined || nc.max !== undefined || nc.exact !== undefined;
}

// 役割で振り分ける統一評価
export function evalCondition(nc, state, ctx) {
  if (!nc) return false;
  switch (nc.role) {
    case "static":
      return evalStatic(nc, state.runner, ctx);
    case "event":
      return evalEvent(nc, state, ctx);
    case "accumulated":
      return evalAccumulated(nc, state, ctx);
    case "modifier":
      return true; // modifier は判定条件ではない
    default:
      return evalCheck(nc, state, ctx);
  }
}

// ---------------------------------------------------------------------------
// 発動位置の決定
// ---------------------------------------------------------------------------
// ブロックの window 条件から位置区間を求める。位置系の check 条件は、
// window 条件の有無にかかわらず抽選窓の制約として畳み込む（v36、
// SKILL-016）。〜v35 は window が無い場合にだけ暗黙の区間として導いて
// いたため、window と位置系 check が同居するブロック（例: 端緒＝
// 中盤のどこか＋コーナーではない）では、抽選点が位置条件を満たさない
// だけで試行が消費され、発動率が大きく落ちていた。コーナー系・直線系
// スキルは segmentWindow が窓そのものなのでこの問題が起きず（標準ラン
// で条件不発0・発動率（賢さ不発除外）100%）、位置条件は窓の一部として
// 扱うのが実態に合うという本人の判断（2026-12-26）で一律に畳み込む。
// 畳み込み対象は phase（lastSpurt を除く）/ trackSegment / progress /
// remainingDistance / slope / lastSpurt の各 check。ただし window が
// ある場合に限り、状態依存の次の2つは畳み込まない（位置では表せない
// ため、従来どおり抽選点・通過フレームでその場判定する）:
// - trackSegment の segment=fullSpurt（「全開スパート中」は状態判定）
// - lastSpurt（スパート状態。fastest 指定は位置で表せない）
// window が無い場合は従来どおり全て畳み込む（暗黙区間導出）。
function blockWindow(block, course) {
  const conds = block.normalizedConditions ?? [];
  const windows = conds.filter((c) => c.role === "window");
  let intervals = [[0, course.distance]];
  let timeGate = 0;
  let earliest = false;

  const applyWindow = (nc) => {
    switch (nc.type) {
      case "phaseWindow": {
        const [ps, pe] = phaseInterval(course, nc.phase);
        const f = nc.fraction ?? [0, 1];
        let a = ps + f[0] * (pe - ps);
        let b = ps + f[1] * (pe - ps);
        if (nc.modifier === "onward") b = pe;
        if (nc.modifier === "before") a = ps;
        intervals = intersectIntervals(intervals, [[a, b]]);
        break;
      }
      case "segmentWindow": {
        const iv = segmentIntervals(course, nc.segment);
        if (iv === null) {
          intervals = [];
          break;
        }
        let target = iv;
        if (nc.cornerIndex != null || nc.cornerFromFinal != null) {
          const civ = cornerIntervalAt(course, nc);
          target = civ ? [civ] : [];
        }
        if (nc.phase) {
          const [ps, pe] = phaseInterval(course, nc.phase);
          target = intersectIntervals(target, [[ps, pe]]);
        }
        intervals = intersectIntervals(intervals, target);
        break;
      }
      case "trackSegment": {
        const iv = segmentIntervals(course, nc.segment);
        if (iv === null) {
          intervals = [];
          break;
        }
        let target = iv;
        if (nc.cornerIndex != null || nc.cornerFromFinal != null) {
          const civ = cornerIntervalAt(course, nc);
          target = civ ? [civ] : [];
        }
        intervals = intersectIntervals(intervals, target);
        if (nc.trigger === "segmentEntry" || nc.sampling === "earliest") earliest = true;
        break;
      }
      case "progressWindow":
      case "progress": {
        const a = (nc.fractionMin ?? 0) * course.distance;
        const b = (nc.fractionMax ?? 1) * course.distance;
        intervals = intersectIntervals(intervals, [[a, b]]);
        break;
      }
      case "remainingDistance": {
        const a = course.distance - (nc.metersMax ?? course.distance);
        const b = course.distance - (nc.metersMin ?? 0);
        intervals = intersectIntervals(intervals, [[a, b]]);
        break;
      }
      case "distanceFromStart":
        intervals = intersectIntervals(intervals, [[nc.metersMin ?? 0, nc.metersMax ?? course.distance]]);
        break;
      case "phaseCornerWindow": {
        const [ps, pe] = phaseInterval(course, nc.phase);
        intervals = intersectIntervals(
          intervals,
          intersectIntervals(segmentIntervals(course, "anyCorner") ?? [], [[ps, pe]]),
        );
        break;
      }
      case "phaseStraightWindow": {
        const [ps, pe] = phaseInterval(course, nc.phase);
        intervals = intersectIntervals(
          intervals,
          intersectIntervals(segmentIntervals(course, "straight") ?? [], [[ps, pe]]),
        );
        break;
      }
      case "earliestTime":
      case "elapsedTime":
        timeGate = Math.max(timeGate, nc.secondsMin ?? 0);
        break;
      default:
        break;
    }
  };

  if (windows.length) {
    windows.forEach(applyWindow);
  }
  {
    // 位置系 check 条件の畳み込み（window が無い場合は暗黙区間の導出）
    let pointTrigger = null;
    for (const nc of conds) {
      if (nc.role !== "check") continue;
      // window がある場合、状態依存の条件は畳み込まない（ヘッダー参照）
      if (windows.length && nc.type === "lastSpurt") continue;
      if (windows.length && nc.type === "trackSegment" && nc.segment === "fullSpurt") continue;
      if (nc.type === "phase" && nc.phase !== "lastSpurt") {
        const [ps, pe] = phaseInterval(course, nc.phase);
        if (nc.modifier === "onward") intervals = intersectIntervals(intervals, [[ps, course.distance]]);
        else if (nc.modifier === "before") intervals = intersectIntervals(intervals, [[0, pe]]);
        else intervals = intersectIntervals(intervals, [[ps, pe]]);
      } else if (nc.type === "trackSegment") {
        const iv = segmentIntervals(course, nc.segment);
        if (iv === null) intervals = [];
        else if (nc.cornerIndex != null || nc.cornerFromFinal != null) {
          // コーナー番号指定つき check はそのコーナーの区間だけに絞る（v26）
          const civ = cornerIntervalAt(course, nc);
          intervals = intersectIntervals(intervals, civ ? [civ] : []);
        } else intervals = intersectIntervals(intervals, iv);
      } else if (nc.type === "progress") {
        intervals = intersectIntervals(intervals, [
          [(nc.fractionMin ?? 0) * course.distance, (nc.fractionMax ?? 1) * course.distance],
        ]);
      } else if (nc.type === "remainingDistance") {
        if (nc.trigger === "point" && nc.metersExact !== undefined) {
          // 地点トリガー（2026-12-24 本人決定）: 区間の積集合ではなく
          // 「地点」として扱う。地点ちょうどの幅ゼロ区間は
          // intersectIntervals で落ちてしまうため、他の条件で絞った
          // 区間が地点を含む場合にだけ [[地点, 地点]] を残し（下記
          // ループ後の処理）、発動位置 = その地点、試行は通過フレームの
          // 1回限りになる（意味論は evalCheck の remainingDistance 参照）
          pointTrigger = course.distance - nc.metersExact;
        } else {
          const a = course.distance - (nc.metersMax ?? nc.metersExact ?? course.distance);
          const b = course.distance - (nc.metersMin ?? nc.metersExact ?? 0);
          intervals = intersectIntervals(intervals, [[a, b]]);
        }
      } else if (nc.type === "slope") {
        let iv = [];
        for (const s of nc.slopes ?? []) {
          if (s === "up") iv = iv.concat(segmentIntervals(course, "uphill") ?? []);
          if (s === "down") iv = iv.concat(segmentIntervals(course, "downhill") ?? []);
          if (s === "flat" || s === "none") {
            const slopes = (course.slopeSegments ?? []).map((x) => [x.start, x.end]);
            let flat = [[0, course.distance]];
            for (const sp of slopes) {
              flat = flat.flatMap(([a, b]) => {
                const out = [];
                if (sp[0] > a) out.push([a, Math.min(sp[0], b)]);
                if (sp[1] < b) out.push([Math.max(sp[1], a), b]);
                return out.filter(([x, y]) => y > x);
              });
            }
            iv = iv.concat(flat);
          }
        }
        intervals = intersectIntervals(intervals, iv);
      } else if (nc.type === "lastSpurt") {
        intervals = intersectIntervals(intervals, [[(course.distance * 16) / 24, course.distance]]);
      }
    }
    if (pointTrigger !== null) {
      intervals = intervals.some(([a, b]) => a <= pointTrigger && pointTrigger <= b)
        ? [[pointTrigger, pointTrigger]]
        : [];
    }
  }
  return { intervals, timeGate, earliest };
}

// 発動位置の抽選（SKILL-001）: スクール式の2段階抽選（2026-12-23 本人決定）。
// 対象区間が複数ある場合は、まず区間を等確率で抽選し、選ばれた区間内の
// ランダムな位置を発動位置とする。区間の単位は blockWindow が返す
// intervals の各要素（コーナー対象なら各コーナー区間、フェーズ対象なら
// 該当フェーズ区間、直線・坂対象なら各該当区間）。
// 旧実装（〜v10）は対象区間全体から長さ加重の一様抽選だった。
// 区間が1つだけの場合は従来と同一の結果・乱数消費（1回）になる。
// SRC-026 の「全て10m区間」という記述は抽選構造ではなく実装粒度の
// 話として記録に留め、ここには反映しない（KB SKILL-001 参照）。
export function samplePosition(intervals, earliest, stream) {
  const usable = intervals.filter(([a, b]) => b > a);
  if (!usable.length) return intervals.length ? intervals[0][0] : null;
  if (earliest) return usable[0][0];
  if (usable.length === 1) {
    const [a, b] = usable[0];
    return a + stream() * (b - a);
  }
  const idx = Math.min(usable.length - 1, Math.floor(stream() * usable.length));
  const [a, b] = usable[idx];
  return a + stream() * (b - a);
}

// ---------------------------------------------------------------------------
// ステージ分割（v1）
// relation の並びをステージに分ける規則:
// - 先頭ブロックは常に第1ステージを開始する
// - relation が 'after' / 'after-or' のブロックは（先頭でなければ）新しい
//   ステージを開始する
// - 'or' / 'single' のブロックは現在のステージの選択肢として加わる
// 実データのパターン（ooa / aa / aaa / aao 等）と整合する（README 参照）。
// ---------------------------------------------------------------------------
export function stageGroups(blocks) {
  const groups = [];
  (blocks ?? []).forEach((block, i) => {
    const startsNew =
      i > 0 && (block.relation === "after" || block.relation === "after-or");
    if (startsNew || groups.length === 0) groups.push([]);
    groups[groups.length - 1].push(block);
  });
  return groups;
}

// ---------------------------------------------------------------------------
// ブロック内ステージ（2段構え／予約型条件、v17）
// ---------------------------------------------------------------------------
// DB の記録方式では、1ブロックの中に「＋」で始まる後段条件が混在する
// ことがある（条件正規化設計: 「＋の前の条件を満たしたうえで、続く
// フェーズで＋の条件を満たした場合に発動する」、2026-12-22 本人確認）。
// 後段条件の印は次の2通り:
// - 条件の `stage: 2` プロパティ（「＋」ラベル以降の条件に付く）
// - `stageSeparator`（modifier）条件が置かれた位置（前が第1段、後が第2段）
// 〜v16 のエンジンはこの印を読まず、ブロック内の全 window 条件を積集合
// していたため、第1段と第2段の窓が重ならないスキル（例: 不凋なる
// Cattleya の「走行距離50~51%」×「残り距離399~401m」）は準備段階で
// 一律に条件不発になっていた。v17 からは段ごとに分けて段階的に評価する:
// 第1段の窓・条件を満たせば「予約」状態になり、第2段の窓で第2段の条件を
// 評価して発動する。第2段に順位帯等の check がある場合は、それが発動
// 可否（分岐選択）になる（Cattleya 分岐A/B の構造）。
// stage の印を持たないブロックは従来どおり（splitBlockStages が null）。
export function splitBlockStages(block) {
  const conds = block.normalizedConditions ?? [];
  if (conds.some((c) => c.stage != null && c.stage >= 2)) {
    return {
      s1: conds.filter((c) => !(c.stage != null && c.stage >= 2)),
      s2: conds.filter((c) => c.stage != null && c.stage >= 2),
    };
  }
  const sep = conds.findIndex((c) => c.type === "stageSeparator");
  if (sep >= 0 && sep < conds.length - 1) {
    return { s1: conds.slice(0, sep), s2: conds.slice(sep + 1) };
  }
  return null;
}

// 段ごとの評価計画。w1 は第1段の窓（blockWindow の暗黙区間導出を含む）、
// w2 は第2段に window 条件がある場合のみの窓（無い場合は null で、
// 予約成立後に毎フレーム第2段の check を評価するフレームゲートになる）。
// trivialReserve は、第1段に窓も判定条件も無い（static / modifier のみ）
// 場合で、予約はレース開始時点で成立しているものとして扱う。
function stagedPlan(block, course) {
  const split = splitBlockStages(block);
  if (!split || !split.s2.length) return null;
  const s1Block = { normalizedConditions: split.s1 };
  const s2Block = { normalizedConditions: split.s2 };
  const w1 = blockWindow(s1Block, course);
  const w2 = split.s2.some((c) => c.role === "window") ? blockWindow(s2Block, course) : null;
  const s1Gate = split.s1.filter(
    (c) => c.role === "window" || c.role === "check" || c.role === "event" || c.role === "accumulated",
  );
  return { s1Block, s2Block, w1, w2, trivialReserve: s1Gate.length === 0 };
}

function stageIsReactive(blocks) {
  return blocks.some((b) =>
    (b.normalizedConditions ?? []).some((c) => c.role === "event" || c.role === "accumulated"),
  );
}

// 瞬時イベントのみで構成されるステージは、イベントが起きたフレームだけ
// 評価すればよい（高速化）。継続状態（追い越し状態）や蓄積を含む場合は毎フレーム。
const INSTANT_EVENT_TYPES = new Set([
  "rankUp",
  "rankDown",
  "overtakingStart",
  "lastSpurtStart",
  "laneChange",
  "anySkillActivation",
  "namedSkillActivated",
]);
function stageReactiveKind(blocks) {
  let hasReactive = false;
  let needsEveryFrame = false;
  for (const b of blocks) {
    for (const c of b.normalizedConditions ?? []) {
      if (c.role === "accumulated") {
        hasReactive = true;
        needsEveryFrame = true;
      } else if (c.role === "event") {
        hasReactive = true;
        if (!INSTANT_EVENT_TYPES.has(c.type)) needsEveryFrame = true;
      }
    }
  }
  if (!hasReactive) return "window";
  return needsEveryFrame ? "reactiveAlways" : "reactiveInstant";
}

// ---------------------------------------------------------------------------
// 継続チェック型ブロック（v30、案2 機構差候補4・案1、2026-12-25 本人決定）
// ---------------------------------------------------------------------------
// ゲーム側では、賢さ判定（activate_lot）は開始前に一度だけ行われ、
// 条件は毎フレーム評価して初めて成立したフレームで発動する。これに対し
// 自前の window 種別は、発動位置を窓から1点だけ抽選し、そのフレームで
// 1回だけ check を評価する。そのため「成立している区間が短い瞬時条件」
// （例: スタート直後の密集が解けるまでの nearbyCount）は、抽選点が
// 成立区間に当たる確率（ウマ好みで実測 約8〜11%）まで発動率が落ちて
// いた（ウマ好み: 自前 14〜25 vs kachi 301〜316 /400試行）。
// そこで、位置系の窓条件を持たず check 条件のみで発動が決まる
// ブロックのステージには、発動位置を抽選しない継続チェック型の評価
// 経路（stage kind: "continuous"）を新設する。通過したブロックは
// timeGate 以降の毎フレームに check を評価し、初めて成立した
// フレームで発動する（評価は attemptContinuousStage）。発動位置
// ストリームは消費しないため、他スキルの抽選は一切ずれない。
//
// 該当ブロックの判定基準（isContinuousCheckBlock）:
//   1. ブロック内ステージ（2段構え）の分割がない
//   2. event / accumulated 役割の条件を含まない（reactive 経路の担当）
//   3. window 役割の条件は earliestTime / elapsedTime（時間ゲート）のみ
//   4. check 役割の条件に、blockWindow が暗黙の位置区間の導出に使う
//      タイプ（phase / trackSegment / progress / remainingDistance /
//      slope / lastSpurt）を含まない
//   5. check 役割の条件を1つ以上含む
//   6. check 条件に nearbyCount を含む（ウマ好み型の署名）
// 1〜5 が「位置系の窓条件を持たず check のみで決まる」という構造定義
// だが、それだけでは DB 全体の50ブロックが該当し、その中にはゲーム側
// の発動モデルが位置抽選である序盤系（DB 正規化でフェーズ窓が落ちて
// いる always 系）や分岐選択ブロック（branchCondition 系）など、候補4
// で未検討の系統が混ざる。そのため現時点の適用範囲は 6 でウマ好み型
// （nearbyCount + earliestTime 型）に限定する。該当は5スキル・
// 7エントリ（ウマ好み、ウママニア、限界ウママニア、被験体観察×2、
// 敬愛ッ！ウママニア×2）。他系統への拡大は系統ごとの検討を経てから
// 行う（KB SKILL-011、調査レポート oracle-candidate4-near-count）。
const CONTINUOUS_NARROWING_CHECK_TYPES = new Set([
  "phase",
  "trackSegment",
  "progress",
  "remainingDistance",
  "slope",
  "lastSpurt",
]);
const CONTINUOUS_TIME_WINDOW_TYPES = new Set(["earliestTime", "elapsedTime"]);
export function isContinuousCheckBlock(block) {
  if (splitBlockStages(block)) return false;
  const conds = block.normalizedConditions ?? [];
  let hasCheck = false;
  let hasNearbyCount = false;
  for (const c of conds) {
    if (c.role === "event" || c.role === "accumulated") return false;
    if (c.role === "window" && !CONTINUOUS_TIME_WINDOW_TYPES.has(c.type)) return false;
    if (c.role === "check") {
      if (CONTINUOUS_NARROWING_CHECK_TYPES.has(c.type)) return false;
      hasCheck = true;
      if (c.type === "nearbyCount") hasNearbyCount = true;
    }
  }
  return hasCheck && hasNearbyCount;
}

// ---------------------------------------------------------------------------
// スキルの準備（試行ごと）
// ---------------------------------------------------------------------------
// v4 一般化: パッシブ経路で扱える効果には forceActivate（コネクト等。開始時に
// 強制発動を適用する）も含める。条件は static のほか、開始時抽選の
// activationChance（modifier、timing: raceStart）と常時成立の always（check）
// も開始時適用と両立するため許容する。それ以外の role（event / accumulated /
// window / check の always 以外）を含むスキルは従来どおり通常経路で処理する
const PASSIVE_EFFECT_TYPES = new Set([
  "status",
  "allStatus",
  "vision",
  "kakariRate",
  "forceActivate",
  // v5: styleChange（大逃げ）は脚質決定で意味論を持つ（resolveStyleChange）。
  // パッシブ経路ではステータス加算等は無く、適用可否の判定だけに使う
  "styleChange",
]);

function isPassiveCondition(c) {
  if (c.role === "static") return true;
  if (c.role === "modifier" && c.type === "activationChance") return true;
  if (c.role === "check" && c.type === "always") return true;
  return false;
}

export function isPassiveSkill(skill) {
  return (skill.blocks ?? []).every(
    (b) =>
      (b.durationSec == null) &&
      (b.effects ?? []).every((e) => PASSIVE_EFFECT_TYPES.has(e.type)) &&
      (b.normalizedConditions ?? []).every(isPassiveCondition),
  );
}

// スキルをステージ単位に準備する。
// 戻り値: { outcome: 'ready'|'wisdomFail'|'conditionFail'|'disabled', stages?: [...] }
// outcome が 'ready' 以外の場合、その時点でスキル全体の結果が確定する
// （ただし 564 の強制発動で覆ることがある）。
const KNOWN_ROLES = new Set(["window", "check", "static", "event", "accumulated", "modifier"]);

export function prepareSkillStages(skill, runner, ctx, streams) {
  const groups = stageGroups(skill.blocks ?? []);
  if (!groups.length) return { outcome: "disabled", reason: "noBlocks" };
  // unsupported 条件・未知の役割の条件を含むブロックは、そのブロックだけを
  // 候補から外す（v22）。以前はスキル全体を無効化していたため、評価可能な
  // 通常分岐（国内分岐など）まで巻き添えで発動しなくなっていた
  // （Watch Us Flourish 本体の「海外のレース場」が該当）。
  // 全ブロックが対象外になった場合のみ、従来どおりスキル全体を無効とする。
  const unusable = new Set();
  for (const b of skill.blocks ?? []) {
    for (const c of b.normalizedConditions ?? []) {
      if (
        c.type === "unsupported" ||
        (typeof c.role === "string" && !KNOWN_ROLES.has(c.role))
      ) {
        unusable.add(b);
        break;
      }
    }
  }
  if (unusable.size > 0 && unusable.size === (skill.blocks ?? []).length) {
    return { outcome: "disabled", reason: "unsupported" };
  }

  // modifier: activationChance（他条件発動率）はレース開始時に1回だけ引く。
  // 共有フラグ付きのものもスキル単位のストリームで引く（近似）
  for (const b of skill.blocks ?? []) {
    if (unusable.has(b)) continue;
    for (const c of b.normalizedConditions ?? []) {
      if (c.role === "modifier" && c.type === "activationChance") {
        const roll = streams.activationChance ? streams.activationChance() : 0;
        if (roll >= (c.probability ?? 1)) {
          return { outcome: "conditionFail", reason: "activationChance" };
        }
      }
    }
  }

  // ステージごとに静的条件でブロック候補を絞る
  const stages = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi];
    const staticPassing = group.filter(
      (b) =>
        !unusable.has(b) &&
        (b.normalizedConditions ?? [])
          .filter((c) => c.role === "static")
          .every((c) => evalStatic(c, runner, ctx)),
    );
    if (gi === 0 && !staticPassing.length) {
      return { outcome: "conditionFail", reason: "static" };
    }
    let kind = staticPassing.length ? stageReactiveKind(staticPassing) : "dead";
    // v17: ブロック内ステージ（2段構え）の計画。段付きブロックについては
    // blockWindows に第1段の窓（w1）を入れる（従来の全条件の積集合ではない）
    const plans = staticPassing.map((b) => stagedPlan(b, ctx.course));
    const blockWindows = staticPassing.map((b, i) =>
      plans[i] ? plans[i].w1 : blockWindow(b, ctx.course),
    );
    // v30: 継続チェック型への振り替え（isContinuousCheckBlock 参照）。
    // window 種別に分類されたステージのうち、全ブロックが継続チェック
    // 対象で、段付きでなく、窓が空でない場合は、発動位置を抽選しない
    // 継続チェック型にする（stage.position は引かず、timeGate は
    // ブロックごとに attemptContinuousStage が blockWindows から読む）
    if (
      kind === "window" &&
      staticPassing.length &&
      staticPassing.every(
        (b, i) =>
          !plans[i] && blockWindows[i].intervals.length > 0 && isContinuousCheckBlock(b),
      )
    ) {
      kind = "continuous";
    }
    // v35: 「全開スパート中」（trackSegment / check / fullSpurt）だけが
    // 位置ゲートのブロックは、区間ではなく状態（全開発動フラグ）で
    // 評価するため継続チェック型へ振り替える（isFullSpurtStateBlock。
    // 該当は育成進化の2件: エクラドレの剣閃・聖なるサーベラージュ）
    if (
      kind === "window" &&
      staticPassing.length &&
      !plans.some(Boolean) &&
      staticPassing.every(isFullSpurtStateBlock)
    ) {
      kind = "continuous";
    }
    // v35: 「全開スパートのどこか」（segmentWindow / fullSpurt）を窓に
    // 持つステージは、発動位置の抽選を全開スパート発動時まで保留する
    // （onFullSpurtActivated。〜v34 は終盤区間全体 [16/24, ゴール] を
    // 窓とする読み替えだった）。保留中は窓区間を到達不能な番兵値に
    // して、window / reactive どちらの経路でも発動しないようにする。
    // 発動時に [発動位置, ゴール] へ置き換わる
    const fullSpurtDeferred =
      staticPassing.length > 0 &&
      !plans.some(Boolean) &&
      staticPassing.some(blockHasFullSpurtWindow);
    if (fullSpurtDeferred) {
      for (const w of blockWindows) w.intervals = [[Infinity, Infinity]];
    }
    const stage = {
      index: gi,
      blocks: staticPassing,
      kind,
      armed: gi === 0,
      fired: false,
      fireCount: 0,
      nextEligibleTime: 0,
      position: null,
      timeGate: 0,
      blockWindows,
      // 2段構え用のランタイム状態（段なしブロックだけのステージでは未使用）
      plans,
      reserved: new Set(),
      pending: [],
      reservePos: staticPassing.map(() => null),
      mainTried: false,
      // 全開スパートのどこか（v35）: 抽選保留フラグと抽選済み位置
      fullSpurtDeferred,
      fullSpurtDrawnPos: null,
    };
    if (kind === "window" && staticPassing.length && !fullSpurtDeferred) {
      const w = stage.blockWindows[0];
      if (!w.intervals.length) {
        if (gi === 0) return { outcome: "conditionFail", reason: "noWindow" };
        stage.kind = "dead";
      } else {
        stage.position = samplePosition(w.intervals, w.earliest, streams.position);
        stage.timeGate = w.timeGate;
        if (stage.position === null) {
          if (gi === 0) return { outcome: "conditionFail", reason: "noWindow" };
          stage.kind = "dead";
        } else {
          // 段付きブロックの予約位置を引く（block 0 は stage.position と共用）
          plans.forEach((plan, i) => {
            if (!plan) return;
            if (plan.trivialReserve) {
              stage.reserved.add(i);
              let firePos = null;
              if (plan.w2) {
                firePos = plan.w2.intervals.length
                  ? samplePosition(plan.w2.intervals, plan.w2.earliest, streams.position)
                  : null;
                if (firePos == null) return;
              }
              stage.pending.push({ bi: i, firePos });
            } else if (i === 0) {
              stage.reservePos[i] = stage.position;
            } else {
              stage.reservePos[i] = plan.w1.intervals.length
                ? samplePosition(plan.w1.intervals, plan.w1.earliest, streams.position)
                : null;
            }
          });
        }
      }
    } else if (staticPassing.length) {
      // reactive 系: 第1段に窓も判定条件も無いブロックは予約成立済みとする
      plans.forEach((plan, i) => {
        if (plan && plan.trivialReserve) stage.reserved.add(i);
      });
    }
    stages.push(stage);
  }

  // 賢さ抽選（賢さ判定なしのスキルは常に通過）。全ステージ・再発動で共通
  if (skill.wisdomCheck) {
    const rate = skillActivationRate(runner.stats.wisdom);
    if (streams.wisdom() >= rate) return { outcome: "wisdomFail" };
  }
  return { outcome: "ready", stages };
}

// v0 互換の薄いラッパ（第1ステージの情報だけを返す）
export function prepareSkill(skill, runner, ctx, streams) {
  const prep = prepareSkillStages(skill, runner, ctx, streams);
  if (prep.outcome !== "ready") return { outcome: prep.outcome, reason: prep.reason };
  const s0 = prep.stages[0];
  if (s0.kind === "window") {
    return {
      outcome: "scheduled",
      position: s0.position,
      timeGate: s0.timeGate,
      blocks: s0.blocks,
      stages: prep.stages,
    };
  }
  return { outcome: "reactive", blocks: s0.blocks, stages: prep.stages };
}

// パッシブスキル（緑スキル等）: 静的条件を満たせばレース全体にステータス加算。
// 複数ブロックは OR 分岐（距離カテゴリ別など）のため、最初に静的条件を満たした
// ブロックの効果を適用する。
export function applyPassiveSkill(skill, runner, ctx) {
  const blocks = skill.blocks ?? [];
  const block = blocks.find((b) =>
    (b.normalizedConditions ?? [])
      .filter((c) => c.role === "static")
      .every((c) => evalStatic(c, runner, ctx)),
  );
  if (!block) return { applied: false };
  // v4: activationChance（modifier）は開始時抽選。ストリーム仕様は
  // prepareSkillStages と同一にし、通常経路と同じ乱数列を使う。
  // 解釈差: 通常経路は全ブロック分を走査して抽選するが、パッシブ経路では
  // 選択したブロックに含まれる activationChance のみを抽選する（ブロック
  // 単位の確率が DB の意味に近いため。README 参照）
  for (const c of block.normalizedConditions ?? []) {
    if (c.role === "modifier" && c.type === "activationChance") {
      const stream = makeStream(
        ctx.seed ?? 1,
        ctx.trial ?? 0,
        "activationChance",
        runner.index,
        skill.key,
      );
      if (stream() >= (c.probability ?? 1)) return { applied: false };
    }
  }
  const additions = { speed: 0, stamina: 0, power: 0, guts: 0, wisdom: 0 };
  let vision = 0;
  let kakariRate = 0;
  let hasForceActivate = false;
  for (const e of block.effects ?? []) {
    if (e.type === "status" && e.stat in additions) additions[e.stat] += e.value;
    if (e.type === "allStatus") {
      for (const k of Object.keys(additions)) additions[k] += e.value;
    }
    // v3: パッシブの視界加算・掛かり率も集計して返す（適用は runRace 側）
    if (e.type === "vision") vision += e.value;
    if (e.type === "kakariRate") kakariRate += e.value;
    // v4: forceActivate はステータス集計では扱わず、runRace の開始時フックで
    // 適用する（対象側のスキルエントリが揃ってからでないと強制発動できない）
    if (e.type === "forceActivate") hasForceActivate = true;
  }
  return { applied: true, additions, vision, kakariRate, hasForceActivate };
}

// ---------------------------------------------------------------------------
// 特殊状態の抽選（v1）
// ---------------------------------------------------------------------------
// 出遅れ（START-001）: 遅延時間は 0〜0.1秒。分布形状は SRC-009 に明記が
// ないため一様分布の仮定を維持する。
// コンセントレーション所持で ×0.4、集中力所持で ×0.9（両方あれば両方適用）。
// 出遅れ判定は補正後の遅延が 0.08秒を超えるかどうかで行う。SRC-009 の本文は
// 「抽選されたものが0.08秒を上回っていた場合」と書く一方、例2では補正後の
// 0.081秒に（出遅れ）と注記しており、判定対象はページ内でも一意に定まらない。
// 現行は例2の注記に整合する補正後判定を維持する（要確認。KB START-001 参照）。
// ゲート難の ×1.5 は SRC-009 に記載がなく、DB の startTimeMultiplier 由来。
export function drawLateStart(skillNames, stream) {
  let delay = stream() * V1_PARAMS.lateStartMaxSec;
  if (skillNames.has("コンセントレーション")) delay *= V1_PARAMS.concentrationFactor;
  if (skillNames.has("集中力")) delay *= V1_PARAMS.focusFactor;
  if (skillNames.has("ゲート難")) delay *= 1.5; // startTimeMultiplier 1.5（DB値）
  return { delaySec: delay, occurred: delay > V1_PARAMS.lateStartThresholdSec };
}

// 掛かり率スキル（kakariRate）の適用（v3）: 値は % 表記（自制心 -3、
// ハイパーハイテンション☆ +40 等）で、確率へパーセントポイントとして
// 加減算し [0, 1] に丸める解釈を採る（根拠は README）
export function adjustedKakariProbability(correctedWisdom, rateAddPoints = 0) {
  const p = kakariProbability(correctedWisdom) + rateAddPoints / 100;
  return Math.min(Math.max(p, 0), 1);
}

// 掛かり（KAKARI-001）: 発生確率は補正賢さから決まる。発生位置は
// ポジションキープ区間（24分割の第2〜第9区間 = [1/24, 9/24]）で一様に引く。
export function drawKakariPlan(correctedWisdom, courseDistance, stream, rateAddPoints = 0) {
  const occurs = stream() < adjustedKakariProbability(correctedWisdom, rateAddPoints);
  const [z0, z1] = V1_PARAMS.kakariZone;
  const startPos = (z0 + stream() * (z1 - z0)) * courseDistance;
  return { occurs, startPos };
}

// 脚質の抽選（v3、モブ用）: styleWeights（脚質名 → 重み）から重み付きで
// 1つ引く。呼び出し側は (seed, trial, "styleDraw", runnerIndex) の専用
// ストリームを渡すため、試行シードから再現可能で、他の乱数列をずらさない
export function drawStyle(styleWeights, stream) {
  const entries = Object.entries(styleWeights ?? {}).filter(([, w]) => w > 0);
  if (!entries.length) return null;
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let u = stream() * total;
  for (const [style, w] of entries) {
    if (u < w) return style;
    u -= w;
  }
  return entries[entries.length - 1][0];
}

// ---------------------------------------------------------------------------
// コース係数（COURSE-001、v20 で組み込み）
// ---------------------------------------------------------------------------
// コースごとに参照ステータス（U-tools の「補正ステータス」）が0〜2個決まって
// おり、参照ステータス値（やる気補正後）の帯域に応じてスピードへ % の追加
// 補正がかかる。帯域: 1〜300 → 5%、301〜600 → 10%、601〜900 → 15%,
// 901以上 → 20%。参照が2種の場合は各ステータスが帯域率の半分ずつを担い、
// 合計は最大20%。
// 判定値の解釈: 原文（SRC-004）は「参照ステータス × やる気補正」とのみ
// 書くため、表示ステータス値（実効値の1200超半減は適用しない）× やる気
// 係数で判定する。緑スキル等の加算は判定値に含めない。
// 適用先の解釈: 原文は「スピードが % 増える」「最高速度へ追加補正」と
// 書くため、補正スピード（correctedStats の speed）全体へ (1 + 率) を
// 乗算する。適用順序の詳細は原文に明記がない。
export function courseFactorBandRate(judgedValue) {
  if (!(judgedValue >= 1)) return 0;
  if (judgedValue <= 300) return 0.05;
  if (judgedValue <= 600) return 0.1;
  if (judgedValue <= 900) return 0.15;
  return 0.2;
}

// factorStats: ステータスキーの配列（コースDB由来。null/空配列なら係数なし）
// stats: 表示ステータス（英語キー）、motivation: やる気キー
export function courseFactorRate(factorStats, stats, motivation) {
  if (!factorStats || factorStats.length === 0) return 0;
  const motivationFactor = COEFFICIENTS.motivationFactor[motivation] ?? 1;
  let rate = 0;
  for (const key of factorStats) {
    const judged = (stats?.[key] ?? 0) * motivationFactor;
    rate += courseFactorBandRate(judged) / factorStats.length;
  }
  return rate;
}

// ---------------------------------------------------------------------------
// ラストスパート実判定（RACE-002）
// ---------------------------------------------------------------------------
function hpPerSecAt(corrected, baseSpeed, hpRate, speed, isFinalPhase) {
  let v = ((20.0 * (speed - baseSpeed + 12.0) ** 2) / 144.0) * hpRate;
  if (isFinalPhase) v *= 1 + 200 / Math.sqrt(600 * Math.max(corrected.guts, 1));
  return v;
}

// 最低速度（DEF-001）: 0.85 × 基準速度 + sqrt(200 × 補正根性) × 0.001。
// HP 0 時とペースダウン時に「これ以下には減速しない」床として使う
// （v27、kachi 差分 #17。従来の HP 0 時の基準速度×0.4 キャップは廃止）
export function minimumSpeed(runner) {
  return (
    0.85 * runner.baseSpeed +
    Math.sqrt(200 * Math.max(runner.corrected.guts, 0)) * 0.001
  );
}

// 下り坂モードの速度加算（DOWNHILL-001、v28 でゲーム実値へ差し替え。
// 案2候補1の要因F）: 0.3 + |勾配%| / 10（勾配1.5%で 0.45 m/s）。
// 旧式は 0.3 + |勾配%| / 1000（0.3015）だった
export function downhillSpeedAdd(slopePercent) {
  return V1_PARAMS.downhillSpeedBase + Math.abs(slopePercent) / V1_PARAMS.downhillSlopeDivisor;
}

// 基礎加速度（ACC-001、v28 でゲーム式へ統一。案2候補1の要因C）:
// 0.0006 × sqrt(500×補正パワー) × 脚質係数 × バ場適性 × 距離適性
// （パワー側率）。上り坂では係数が 0.0004 になる（要因E）。
// 従来のレースエンジンの式（0.85 × … × 速度側の距離適性率 × 0.002）は
// ゲーム実値の約2.8〜3.0倍で、KB ACC-001・スタミナモジュールとも
// 食い違っていた
export function baseAccelPerSec(runner, phaseIdx, onUphill = false) {
  const power = Math.max(runner.corrected.power, 0);
  return (
    (onUphill ? ACCEL_COEF_UPHILL : ACCEL_COEF) *
    Math.sqrt(500 * power) *
    (COEFFICIENTS.accelStyleFactor[runner.input.runningStyle]?.[phaseIdx] ?? 1) *
    (ACCEL_GROUND_APTITUDE[runner.input.aptitudes.surface] ?? 1) *
    (ACCEL_DISTANCE_APTITUDE_POWER[runner.input.aptitudes.distance] ?? 1)
  );
}

// 終盤の基準目標速度（スピード項込み、スパート倍率なし）
export function finalPhaseTarget(runner, wisdomRatio) {
  const { baseSpeed, corrected } = runner;
  const distanceAptitude = COEFFICIENTS.aptitudeFactor[runner.input.aptitudes.distance];
  return (
    baseSpeed * COEFFICIENTS.speedStyleFactor[runner.input.runningStyle][2] +
    wisdomRatio * baseSpeed +
    Math.sqrt(500 * Math.max(corrected.speed, 0)) * distanceAptitude * 0.002
  );
}

// ラストスパート基準目標速度（SPEED-001）
// v28（2026-12-25 本人決定、案2候補1の要因D）で余分項2件を除去した:
// - 賢さ乱数の算入: ゲーム側のスパート計算は乱数なしの終盤基準目標
//   速度を使う（kachi の base_target_speed_without_random）ため、
//   finalPhaseTarget は乱数 0 で読む
// - スタミナ勝負項（+sqrt(補正スタミナ-1200)×0.0085×距離係数）:
//   根拠は本人が提示した note（しまほっけ）で確率係数1.0固定の暫定
//   実装だったが、ゲーム側コードに存在しないため除去した。
//   スタミナモジュール側の温存・走破判定には従来どおり残る（対象外）
export function spurtTarget(runner) {
  const { baseSpeed, corrected } = runner;
  const distanceAptitude = COEFFICIENTS.aptitudeFactor[runner.input.aptitudes.distance];
  const finalBase = finalPhaseTarget(runner, 0);
  return (
    (finalBase + 0.01 * baseSpeed) * 1.05 +
    Math.sqrt(500 * Math.max(corrected.speed, 0)) * distanceAptitude * 0.002 +
    (450 * Math.max(corrected.guts, 0)) ** 0.597 * 0.0001
  );
}

// 終盤開始時（または終盤中の回復発動時）にスパート判定を行う。
// 戻り値: { startPos, speed, fastest } | null（温存）
// 近似: 加速過渡と坂を無視し、区間内は一定速度として HP 消費を見積もる。
export function judgeSpurt(runner, wisdomRatio, stream) {
  const { course, corrected, baseSpeed } = runner;
  const d = course.distance;
  const goalLine = d - 60; // RACE-002: ゴール60m手前まで持つか
  const pos = runner.position;
  const hp = runner.hp;
  if (pos >= goalLine) {
    return { startPos: pos, speed: spurtTarget(runner), fastest: true };
  }
  const vSpurt = spurtTarget(runner);
  const vFinal = finalPhaseTarget(runner, wisdomRatio);
  const hpRate = corrected.hpRate;
  const perMeter = (v) => hpPerSecAt(corrected, baseSpeed, hpRate, v, true) / v;

  // スパート速度のまま持ち切るなら即開始
  if (perMeter(vSpurt) * (goalLine - pos) <= hp) {
    return { startPos: pos, speed: vSpurt, fastest: true };
  }
  // 候補: 速度を 0.1m/s 刻みで下げ、開始地点を解く
  const candidates = [];
  for (let v = Math.floor(vSpurt * 10) / 10; v >= vFinal - 1e-9; v -= 0.1) {
    const vv = Math.round(v * 10) / 10;
    const A = perMeter(vFinal);
    const B = perMeter(vv);
    if (B <= A) continue;
    // hp - A*(s-pos) >= B*(goalLine-s) を解く
    const s = (B * goalLine - hp - A * pos) / (B - A);
    if (s > goalLine) continue;
    const startPos = Math.max(s, pos);
    const predictedTime = (startPos - pos) / vFinal + (d - startPos) / vv;
    candidates.push({ startPos, speed: vv, fastest: vv >= vSpurt - 1e-9, predictedTime });
  }
  candidates.sort((a, b) => a.predictedTime - b.predictedTime);
  // 候補成功率 = (15 + 0.05 × 補正賢さ) %（RACE-002、賢さの実効値処理は未確定）
  const successRate = Math.min((15 + 0.05 * corrected.wisdom) / 100, 1);
  for (const c of candidates) {
    if (stream() < successRate) {
      return { startPos: c.startPos, speed: c.speed, fastest: c.fastest };
    }
  }
  // 観測専用（推奨回復量の算出用、乱数・挙動には影響しない）: この判定
  // 時点で「スパート速度のままゴール手前まで持ち切る」ために不足して
  // いたHP量を記録する。第1分岐が不成立だった時点で呼ばれるため
  // 不足量は必ず正になる。試行内の初回分と最大値を保持する
  const shortfallHp = perMeter(vSpurt) * (goalLine - pos) - hp;
  if (runner.spurtShortfallFirstHp == null) {
    runner.spurtShortfallFirstHp = shortfallHp;
  }
  if (shortfallHp > (runner.spurtShortfallMaxHp ?? 0)) {
    runner.spurtShortfallMaxHp = shortfallHp;
  }
  // 参考（試験用の任意フラグ時のみ）: umasim の calcSpurtParameter
  // は候補が全て失敗しても温存にはならず、最も遅い候補を採用する。
  // 候補が1つも無い場合（終盤速度すら維持できない）は従来どおり null
  if (runner.spurtFallbackSlowest && candidates.length > 0) {
    const slowest = candidates.reduce((a, b) => (b.speed < a.speed ? b : a));
    return { startPos: slowest.startPos, speed: slowest.speed, fastest: false };
  }
  return null; // 全候補失敗 → 温存（終盤速度のまま）
}

// ラストスパートの再計算（v27、kachi 差分 #16）: 終盤に HP が変わる
// スキルが発動したとき、開始距離は保持したまま速度だけを解き直す。
// 再計算が成功系のときだけ速度を更新し、失敗系（開始距離を保ったまま
// では完走できる候補がない／成功抽選を全て外した）なら旧値を全て保持
// する（ゲーム側 update_last_spurt の意味論）。戻り値: 更新したら true
export function recalcSpurtSpeed(runner, wisdomRatio, stream) {
  if (!runner.spurt) return false;
  const { course, corrected, baseSpeed } = runner;
  const d = course.distance;
  const goalLine = d - 60;
  const pos = runner.position;
  const hp = runner.hp;
  const startPos = runner.spurt.startPos;
  const vSpurt = spurtTarget(runner);
  const vFinal = finalPhaseTarget(runner, wisdomRatio);
  const hpRate = corrected.hpRate;
  const perMeter = (v) => hpPerSecAt(corrected, baseSpeed, hpRate, v, true) / v;
  // 開始距離を固定したとき、その速度でゴール手前まで持つか
  const feasible = (v) => {
    if (startPos >= goalLine) return true;
    if (pos >= startPos) return perMeter(v) * (goalLine - pos) <= hp;
    const hpAtStart = hp - perMeter(vFinal) * (startPos - pos);
    return hpAtStart >= perMeter(v) * (goalLine - startPos);
  };
  if (feasible(vSpurt)) {
    runner.spurt = { startPos, speed: vSpurt, fastest: true };
    return true;
  }
  const candidates = [];
  for (let v = Math.floor(vSpurt * 10) / 10; v >= vFinal - 1e-9; v -= 0.1) {
    const vv = Math.round(v * 10) / 10;
    if (!feasible(vv)) continue;
    const predictedTime =
      pos >= startPos
        ? (d - pos) / vv
        : (startPos - pos) / vFinal + (d - startPos) / vv;
    candidates.push({ speed: vv, fastest: vv >= vSpurt - 1e-9, predictedTime });
  }
  candidates.sort((a, b) => a.predictedTime - b.predictedTime);
  const successRate = Math.min((15 + 0.05 * corrected.wisdom) / 100, 1);
  for (const c of candidates) {
    if (stream() < successRate) {
      runner.spurt = { startPos, speed: c.speed, fastest: c.fastest };
      return true;
    }
  }
  return false; // 失敗系 → 旧値を全て保持
}

// ---------------------------------------------------------------------------
// RACE-005（umasim ベースの中盤温存。2026-12-27 正式採用、v38 から
// 既定で有効。無効化は config.staminaKeepModel === "off" のみ）
// umasim の applyPositionCompetition / calcRequiredSpInPhase2 の
// 考え方を自前形式へ読み替えたもので、素材の取り込みではない
// ---------------------------------------------------------------------------

// 所要SP（RACE-005）: 現在位置から「中盤の残りを終盤速度で走る分」＋
// 「終盤（ゴール60m手前まで）をフルスパート速度で走る分」の推定消費。
// judgeSpurt と同じ近似（加速過渡・坂を無視し一定速度で見積もる）。
// 終盤速度・スパート速度は判定系の慣例どおり賢さ乱数なしで読む
export function requiredSpForFinal(runner) {
  const { course, corrected, baseSpeed } = runner;
  const d = course.distance;
  const goalLine = d - 60;
  const pos = runner.position;
  const phase2Start = (d * 16) / 24;
  const hpRate = corrected.hpRate;
  const vFinal = finalPhaseTarget(runner, 0);
  const vSpurt = spurtTarget(runner);
  const perMeterMid = hpPerSecAt(corrected, baseSpeed, hpRate, vFinal, false) / vFinal;
  const perMeterFinal = hpPerSecAt(corrected, baseSpeed, hpRate, vSpurt, true) / vSpurt;
  let required = 0;
  if (pos < phase2Start) required += perMeterMid * (phase2Start - pos);
  const finalStart = Math.max(pos, phase2Start);
  if (finalStart < goalLine) required += perMeterFinal * (goalLine - finalStart);
  return required;
}

// 中盤温存の判定（RACE-005）: 位置取り調整の判定タイミングで呼ぶ。
// 残SP < 所要SP × U(1.035, 1.04) かつ 確率90% で温存に入る。温存中は
// 位置取り調整の判定自体が止まるため再判定は行わず、解除はセクション
// 16到達と回復時の再判定（releaseStaminaKeepIfRecovered）だけが行う。
// 戻り値: 温存状態か（温存中は位置取り調整を行わない）
export function judgeStaminaKeep(r) {
  if (r.staminaKeeping) return true; // 温存中は再判定しない
  const required = requiredSpForFinal(r);
  const coef =
    V1_PARAMS.staminaKeepCoefMin +
    r.streams.staminaKeep() * (V1_PARAMS.staminaKeepCoefMax - V1_PARAMS.staminaKeepCoefMin);
  const threshold = required * coef;
  if (r.hp >= threshold) return false;
  if (r.streams.staminaKeep() >= V1_PARAMS.staminaKeepRate) return false;
  // 観測専用: 温存突入時点で不足していたHP量（閾値 − 残SP）を記録
  // する。試行内の初回分と最大値を保持する（必要回復量の逆算用）
  const shortfallHp = threshold - r.hp;
  if (r.staminaKeepShortfallFirstHp == null) {
    r.staminaKeepShortfallFirstHp = shortfallHp;
  }
  if (shortfallHp > (r.staminaKeepShortfallMaxHp ?? 0)) {
    r.staminaKeepShortfallMaxHp = shortfallHp;
  }
  r.staminaKeeping = true;
  r.staminaKeepEntered = true;
  return true;
}

// 回復でHPが増えたフレームの再判定（RACE-005）: 温存中に回復し、
// 閾値を満たすようになっていれば温存を解除する。係数の乱数は引き直す
export function releaseStaminaKeepIfRecovered(r) {
  if (!r.staminaKeeping) return;
  const required = requiredSpForFinal(r);
  const coef =
    V1_PARAMS.staminaKeepCoefMin +
    r.streams.staminaKeep() * (V1_PARAMS.staminaKeepCoefMax - V1_PARAMS.staminaKeepCoefMin);
  if (r.hp >= required * coef) {
    r.staminaKeeping = false;
  }
}

// ---------------------------------------------------------------------------
// 2026年日本版 追加システム（v35、2026-12-26 本人決定）
// ---------------------------------------------------------------------------
// 2026-02-24（5周年）バランス調整で追加された3システムを、umasim
// 作者（mee1080）の公開実装の仕様・数値を参照して自前形式で実装した
// （AGPL のためコード・データの直接コピーはしていない。確認記録は
// results/umasim-2026-systems-check-2026-12-25.md、KB SKILL-014 /
// SKILL-015 / POS-003）。いずれも一次情報ではなく、作者が「不明」と
// 明記していない実装値も含めて「umasim 作者モデル（推定）」として
// 確定仕様と区別する。

// --- システム2: 賢さ1200超の一部スキル強化（KB SKILL-015） ---
// 基準値 = 表示賢さ × やる気係数 ＋ 緑スキル加算（1200超の半減なし。
// runner.judgedWisdom にセットアップ時へ確定して持つ）。
// 倍率 = base（賢さの区分線形）× 脚質×フェーズ係数。
// フェーズは [序盤, 中盤, 終盤, 最終盤] の4区分で、最終盤は
// ラストスパート中を指す。大逃げは基礎脚質＝逃げの係数を使う
export const WISDOM_BUFF_STYLE_PHASE_COEF = {
  escape: [0.26, 0.23, 0.19, 0.16],
  front: [0.21, 0.21, 0.21, 0.21],
  late: [0.19, 0.18, 0.23, 0.24],
  end: [0.15, 0.17, 0.25, 0.27],
};

// base(w): 賢さ w（整数化済み）に対する基礎倍率。20刻みのステップで、
// 1201〜1401 で最大 +0.20、〜1601 で +0.60、〜2001 で +0.20、
// 〜3101 で +0.11（この区間だけ100刻み）。上限は 1.11
export function wisdomSkillBuffBase(w) {
  if (!(w > 1200)) return 0;
  let base = 0;
  base += (Math.min(w, 1401) - 1201 >= 0 ? Math.floor((Math.min(w, 1401) - 1201) / 20) : 0) * 0.02;
  if (w > 1401) base += Math.floor((Math.min(w, 1601) - 1401) / 20) * 0.06;
  if (w > 1601) base += Math.floor((Math.min(w, 2001) - 1601) / 20) * 0.01;
  if (w > 2001) base += Math.floor((Math.min(w, 3101) - 2001) / 100) * 0.01;
  return Math.min(base, 1.11);
}

// 4区分フェーズ: 0=序盤 / 1=中盤 / 2=終盤 / 3=最終盤（スパート中）
export function phaseIndex4(runner) {
  if (runner?.inSpurt) return 3;
  const d = runner?.course?.distance ?? 2400;
  return phaseAtRatio((runner?.position ?? 0) / d);
}

// 賢さ強化の倍率（0 = 対象外）。判定は評価時点の現在フェーズで行う
// （umasim は効果値を毎フレーム動的に計算する構造で、倍率は発動
// 瞬間固定ではない。自前も computeMove の効果合算時に毎フレーム
// 計算することでこれに合わせる）
export function wisdomSkillBuffRate(runner) {
  const w = Math.floor(runner?.judgedWisdom ?? 0);
  if (!(w > 1200)) return 0;
  const base = wisdomSkillBuffBase(w);
  if (base <= 0) return 0;
  const styleKey =
    runner.input?.runningStyle === "great_escape" ? "escape" : runner.input?.runningStyle;
  const coef = WISDOM_BUFF_STYLE_PHASE_COEF[styleKey]?.[phaseIndex4(runner)] ?? 0;
  return base * coef;
}

// 賢さ強化の対象カテゴリ（KB SKILL-015）: 固有スキル（本体のみ。
// 継承固有は対象外）・進化スキル（育成進化＋シナリオ進化。継承進化は
// 対象外）・レアスキル（一般のうち金スキル = goldSkillFlag）
export function wisdomBuffEligible(def) {
  if (!def) return false;
  if (def.kind === "mainUnique") return true;
  if (def.kind === "umaEvolution" || def.kind === "scenarioEvolution") return true;
  if (def.kind === "general") return goldSkillFlag(def);
  return false;
}

// --- システム1: 全開スパート（KB SKILL-014） ---
// 伸び加速度 [m/s²] = 0.068 × 基本加速式 / (距離km)^1.5
//   ＋ Σ（発動中の伸びスキル（m/s²系）の値 / 10）
// 基本加速式は通常加速と同形（baseAccelPerSec。パワーは sqrt 経由、
// 上り坂係数 0.0004 を含む）。スピードは伸び方には入らない。
// 伸びスキルの加算分は computeMove 側で合算する
export function fullSpurtAccel(runner, phaseIdx, onUphill = false) {
  const d = runner?.course?.distance ?? 2400;
  return (
    (V1_PARAMS.fullSpurtAccelCoef * baseAccelPerSec(runner, phaseIdx, onUphill)) /
    Math.pow(d / 1000, 1.5)
  );
}

// 「全開スパートのどこか」（segmentWindow / segment=fullSpurt）を
// 窓条件に持つブロックかどうか
export function blockHasFullSpurtWindow(block) {
  return (block.normalizedConditions ?? []).some(
    (c) => c.role === "window" && c.segment === "fullSpurt",
  );
}

// 「全開スパート中」（trackSegment / check / segment=fullSpurt）だけが
// 位置ゲートであるブロックかどうか。この形のブロックは区間では
// なく状態（全開発動フラグ）で評価するため、prepareSkillStages で
// 継続チェック型へ振り替える。位置を狭める他の check（phase /
// trackSegment（fullSpurt以外） / progress / remainingDistance /
// slope / lastSpurt）や window / event / accumulated を含むものは
// 対象外
export function isFullSpurtStateBlock(block) {
  const conds = block.normalizedConditions ?? [];
  let hasFs = false;
  for (const c of conds) {
    if (c.role === "window" || c.role === "event" || c.role === "accumulated") return false;
    if (c.role === "check") {
      if (c.type === "trackSegment" && c.segment === "fullSpurt") {
        hasFs = true;
        continue;
      }
      if (CONTINUOUS_NARROWING_CHECK_TYPES.has(c.type)) return false;
    }
  }
  return hasFs;
}

// 全開スパート発動時のフック: 「全開スパートのどこか」の発動位置を、
// umasim の run_at_full_speed_random の実体どおり、発動した時点で
// [発動位置, ゴール] からスキルごとに1つ抽選する（抽選は各スキルの
// 発動位置ストリーム。発動しなかった場合は引かれず、対象スキルは
// その試行では発動しない）。抽選した位置でステージの窓区間を
// 置き換えることで、window / reactive どちらの経路でも既存の
// 評価機構のまま「通過で成立」になる
function onFullSpurtActivated(r, ctx) {
  const d = ctx.course.distance;
  for (const entry of r.skills ?? []) {
    if (!entry.streams?.position) continue;
    for (const stage of entry.stages ?? []) {
      if (!stage.fullSpurtDeferred || stage.fullSpurtDrawnPos != null) continue;
      const pos = r.position + entry.streams.position() * Math.max(d - r.position, 0);
      stage.fullSpurtDrawnPos = pos;
      stage.position = pos;
      stage.blockWindows = stage.blockWindows.map((w) => ({
        ...w,
        intervals: [[pos, d]],
      }));
    }
  }
}

// ---------------------------------------------------------------------------
// 個体の構築
// ---------------------------------------------------------------------------
// raw は run.mjs / プリセットが渡す形式:
// { name, style: 日本語脚質, stats, aptitudes, motivation: 日本語, inheritedCount,
//   skills: [SkillDef], gatePreference?: "inner"|"outer"|"random",
//   team?: チームラベル文字列（"A" 等。無しはチームに所属しない）,
//   styleWeights?: { 脚質名: 重み }（モブ用。試行ごとに脚質を抽選する） }
// SkillDef: { key, name, kind, wisdomCheck, cooldownSec, blocks, rarity? }
export function buildRunner(raw, index, course, setup) {
  const styleJp = raw.style;
  const skillNames = new Set();
  const skillDefs = [];
  for (const def of raw.skills ?? []) {
    skillNames.add(def.name);
    skillDefs.push({ key: def.key, def });
  }
  // スタミナモジュール用の正規化入力（補正ステータス・初期HP・スパート判定で使う）
  const input = {
    course,
    trackCondition: setup.trackCondition ?? "firm",
    runningStyle: STYLE_KEYS[styleJp] ?? "late",
    stats: raw.stats,
    additions: { speed: 0, stamina: 0 },
    aptitudes: raw.aptitudes,
    motivation: MOTIVATION_KEYS[raw.motivation] ?? "great",
  };
  return {
    index,
    name: raw.name ?? `Runner${index + 1}`,
    input,
    course,
    styleJp,
    // 宣言脚質（styleWeights 抽選後の入力脚質）。styleChange が効くと
    // styleJp は有効脚質へ変わり、styleChange に変更記録が入る（v5）
    declaredStyleJp: styleJp,
    styleChange: null,
    motivationJp: raw.motivation,
    stats: raw.stats,
    gate: null,
    gatePreference: raw.gatePreference ?? "random",
    // チームラベル（v3）。null は「チームに所属しない」
    team: raw.team ?? null,
    // 現在視界の基礎値（初期値20m + パッシブ加算。runRace で確定させる）
    visionBase: null,
    // 掛かり統計（v3）: エピソードごとの継続秒数
    kakariEpisodes: [],
    kakariEpisodeStart: null,
    popularity: null,
    skillNames,
    inheritedCount: raw.inheritedCount ?? 0,
    currentSkillName: null,
    skillDefs,
    // レース中状態（runRace で初期化する）
    corrected: null,
    baseSpeed: 0,
    initialHp: 0,
    hp: 0,
    position: 0,
    speed: 0,
    lane: 0,
    initialLane: 0,
    finished: false,
    finishTime: null,
    finishTimeSec: null,
    rank: index + 1,
    started: false,
    startDelay: 0,
    startDash: false, // スタートダッシュ中か（ACC-001、v28。開始フレームで立つ）
    dashFloorPending: false, // ダッシュ終了直後のフレームで最低速度を床にする（v28）
    kakariActive: false,
    lateStartOccurred: false,
    passiveAppliedCount: 0,
    overtakeTargets: new Set(),
    laneVel: 0, // 横方向速度 [ウマ幅/秒]（LANE-002 の加速度で変化）
    laneTarget: null, // 現在の目標レーン [ウマ幅]（LANE-002。再設定トリガーで更新）
    fcLaneFixed: null, // 最終コーナー以降レーン [ウマ幅]（パターンB: 最終コーナー進入時に1回だけ確定し以後固定。LANE-002）
    laneMode: null, // 目標レーンのモード: "normal" | "overtake" | "skill"
    overtakeModeUntil: -1, // 追い越しモードの継続期限（対象喪失後1.5秒、SRC-018）
    pkMode: null, // ポジションキープの直近モード（"paceDown" 等。LANE-002 連携用）
    pkStartPos: 0, // ポジションキープのモード開始位置（共通終了条件の判定用）
    pkEndGap: null, // ペースアップ／ペースダウンの終了距離（開始時に抽選）
    pkStyleJp: null, // モード開始時点の判定脚質（掛かり変化を含む）
    kakariStyleJp: null, // 掛かり時にポジションキープ判定へ使う脚質（SRC-012）
    laneMovedPrevFrame: false, // 前フレームにレーン移動したか（目標速度アップ判定）
    targetSpeed: 0, // 前フレームの実効目標速度（LANE-001 の比較用）
    blocked: false,
    blockerIndex: null,
    debuffImmune: false, // デバフ無効の常時フラグ（v24。debuffImmunity 効果で立つ）
    // 位置取り争い（v27 グループモデル）: 所属グループ（null = 未参加。
    // 一度参加したら終了後もメンバー名簿として残る。早期離脱の判定で
    // 「離脱済みメンバーも数える」ために保持する）
    disputeGroupKey: null,
    // 足を貯める／脚色十分（v27、CHARGE-001）: runRace で初期化する
    chargePowerStat: 0,
    chargeActive: false,
    chargeConserved: 0,
    chargeBankTimer: 0,
    chargeCooldown: 0,
    chargeActivityCoef: 1,
    chargeReleased: false,
    chargeAccelValue: 0,
    chargeUntil: -1,
    chargeKakariPrev: false,
    effects: [],
    skills: [],
    trackers: null,
    streams: null,
    wisdomRatio: 0,
    wisdomSegment: -1,
    // 2026年日本版 追加システム（v35）の判定値と状態。
    // judgedSpeed / judgedWisdom は「表示値 × やる気係数 ＋ 緑スキル
    // 加算（1200超の半減なし）」で、補正ステータス（corrected。
    // 半減・脚質適性込み）とは別系統。ここでは緑加算なしの暫定値を
    // 入れ、runRace のセットアップでパッシブ集計後に確定させる
    judgedSpeed: (raw.stats?.speed ?? 0) * (COEFFICIENTS.motivationFactor[input.motivation] ?? 1),
    judgedWisdom: (raw.stats?.wisdom ?? 0) * (COEFFICIENTS.motivationFactor[input.motivation] ?? 1),
    // 全開スパート（SKILL-014）: 発動フラグ、全開分の速度成分、
    // 発動位置、前フレームの全開加算合計（通常チャンネルの速度を
    // 復元するために使う）、全開加算の最大値（観測用）
    fullSpurtActive: false,
    fullSpurtSpeed: 0,
    fullSpurtStartPos: null,
    fullSpurtAddPrev: 0,
    fullSpurtMaxAdd: 0,
    // リード確保の調整（POS-003）: 倍率が掛かった発動回数（観測用）
    pacingBoostActivations: 0,
    // 賢さ強化（SKILL-015）: 倍率の観測用累積（発動中フレーム平均）
    wisdomBuffRateSum: 0,
    wisdomBuffFrames: 0,
  };
}

// 脚質変更（styleChange、v5）: スキル「大逃げ」の意味論（2026-12-23 本人決定）。
// 「大逃げ」の DB レコードはパッシブで、効果は styleChange、静的条件は
// 作戦=逃げ のみ。効果側に変更先脚質の指定は無いため、変更先はスキル名と
// 同名の脚質とする（現行 DB で styleChange を持つのは「大逃げ」1件のみで、
// スキル名 = 変更先脚質「大逃げ」）。styleChange を含むブロックの静的条件を
// すべて満たす場合に限り、宣言脚質から変更先脚質へ切り替える。
// 戻り値は変更記録 { skill, from, to }、変更が無ければ null。
// 呼び出し側はパッシブ集計・補正ステータス計算より前に全個体へ適用し、
// 以後 styleJp と input.runningStyle（脚質条件・ポジションキープ・脚質係数
// など脚質を参照する全箇所）が有効脚質を指すようにする
export function resolveStyleChange(runner, ctx) {
  for (const { def } of runner.skillDefs) {
    for (const block of def.blocks ?? []) {
      if (!(block.effects ?? []).some((e) => e.type === "styleChange")) continue;
      const target = def.name;
      if (!(target in STYLE_KEYS) || target === runner.styleJp) continue;
      const statics = (block.normalizedConditions ?? []).filter(
        (c) => c.role === "static",
      );
      runner.currentSkillName = def.name;
      const ok = statics.every((c) => evalStatic(c, runner, ctx));
      runner.currentSkillName = null;
      if (!ok) continue;
      const from = runner.styleJp;
      runner.styleJp = target;
      runner.input.runningStyle = STYLE_KEYS[target];
      return { skill: def.name, from, to: target };
    }
  }
  return null;
}

// スタート系スキル（startTimeMultiplier / startCorrection のみで構成される）は
// レース中の発動ではなく、スタート遅延への補正として扱う
export function isStartSkill(def) {
  const blocks = def.blocks ?? [];
  if (!blocks.length) return false;
  return blocks.every((b) => {
    const effects = b.effects ?? [];
    return (
      effects.length > 0 &&
      effects.every((e) => e.type === "startTimeMultiplier" || e.type === "startCorrection")
    );
  });
}

// 金スキルの専用フラグ（564 の強制発動対象判定に使う。読み込み側が
// def.goldSkill を用意している場合はそちらを優先する）:
// - 育成進化・シナリオ進化は全件金
// - 一般はレアリティ SR / UR（UR はシナリオ進化の重複登録）。SSR の特殊環境
//   固有4件は金扱いしない
// - 固有（本体・継承）・継承進化は金スキルの対象に含めない
export function goldSkillFlag(def) {
  if (def.goldSkill != null) return !!def.goldSkill;
  if (def.kind === "umaEvolution" || def.kind === "scenarioEvolution") return true;
  if (def.kind === "general") return def.rarity === "SR" || def.rarity === "UR";
  return false;
}

const FORCE_KINDS = new Set(["general", "umaEvolution", "scenarioEvolution"]);

function newTrackers() {
  return {
    totalActivations: 0,
    activationsByPhaseIndex: [0, 0, 0],
    activationsAfterFinalCorner: 0,
    // 距離比1/2以降の発動数（scope=secondHalf 専用カウンタ、v34。
    // 発動した瞬間の位置で振り分ける。ゲーム側
    // activate_skill_count_by_distance[1] に対応）
    activationsSecondHalf: 0,
    activationsBySkill: new Map(),
    activatedSkillNames: new Set(),
    recoveryActivations: 0,
    overtakeCount: 0,
    overtakesByPhaseIndex: [0, 0, 0],
    overtakesAfterFinalCorner: 0,
    rankHistoryFirstHalf: [],
    duelEpisodeSec: 0,
    chaseEpisodes: 0,
    // 能動側: 自分が追い越し対象を持っている時間（overtakingDuration
    // NoRankChange のエピソード管理用。スキル条件 overtakeTargetDuration
    // の評価には使わない）
    overtakeTargetSec: 0,
    // 受動側: いずれかの他者の追い越し対象になっている時間。
    // スキル条件 overtakeTargetDuration（ゲームデータの
    // overtake_target_time、「追い越し対象になっている時間」）は
    // こちらで評価する（2026-12-23 原典確認で能動読みの誤りを訂正）
    overtakenTargetSec: 0,
    overtakeTargetEpisodeSec: 0,
    overtakingNoRankChangeSec: 0,
    overtakeEpisodeRank: null,
    blockedSec: 0,
    nearbyAheadSec: 0,
    nearbyBehindSec: 0,
    nearbySec: 0,
    lastRank: null,
  };
}



// ---------------------------------------------------------------------------
// 効果の対象選択（v1、チーム・視界は v3 で拡張）
// 対象指定は effect.target の文字列（前方／後方／脚質指定／最大N人／視界依存／
// 先頭からN人まで／チーム 等）を解釈する。対象文字列が無い効果は自分自身が
// 対象（×スキル等の自己デバフを含む）。
// opts: { time, visionMeters, pickStream }（視界と「チーム1人」の抽選用）
// ---------------------------------------------------------------------------
// 個体の現在視界（v3）: 初期値20m + パッシブ加算（visionBase に格納）+
// 発動中の vision 効果（自分への加算と相手からの減算の両方を含む）
export function currentVision(r, time = 0) {
  let v = r.visionBase ?? V1_PARAMS.visionMeters;
  for (const e of r.effects ?? []) {
    if (e.kind !== "vision") continue;
    if (!e.instant && time >= e.until) continue;
    v += e.value;
  }
  return Math.max(v, 0);
}

// 横視野の幅 [ウマ幅]（LANE-001。おんJウマ娘wiki と SRC-026 で式が完全一致）:
// (11.5 × 前後距離 / 視界距離 + 2) / 2。前後距離 0 で 1 ウマ幅、
// 前後距離 = 視界距離で 6.75 ウマ幅になる。視界距離が伸びても横幅は
// 前後距離との比で決まるため広がらない（SRC-026）
export function lateralVisionLanes(gapMeters, visionMeters) {
  if (!(visionMeters > 0)) return 0;
  return (11.5 * (gapMeters / visionMeters) + 2) / 2;
}

// チーム対象の選択（v3、本人のチーム仕様 2026-12-23）:
// - チームは最大3人。対象は同じチームラベルのメンバー（自身を含む）
// - チームラベル無しの個体は、チーム対象の効果を受けない・与えない
// - ただしチームラベルが一切設定されていないレースでは、従来の
//   「自分のみ」近似にフォールバックする（ラベル未設定の検証ランで
//   チームスキルが無効化されてしまうのを避けるため。解釈は README）
// - 「自身を含むチーム1人」は同チーム（自身を含む）からランダムに1人
function selectTeamTargets(targetStr, self, allRunners, opts) {
  const teamMode = allRunners.some((r) => r.team != null);
  if (!teamMode) return [self];
  if (self.team == null) return [];
  const members = allRunners.filter((r) => r.team === self.team && !r.finished);
  if (targetStr.includes("1人")) {
    if (!members.length) return [];
    const sorted = [...members].sort((a, b) => a.index - b.index);
    const u = opts.pickStream ? opts.pickStream() : 0;
    return [sorted[Math.min(sorted.length - 1, Math.floor(u * sorted.length))]];
  }
  return members;
}

export function selectTargets(effect, self, allRunners, opts = {}) {
  const targetStr = effect.target ?? "";
  if (!targetStr) return [self];
  if (targetStr.includes("チーム")) {
    return selectTeamTargets(targetStr, self, allRunners, opts);
  }
  if (targetStr.includes("自身")) return [self];
  const vision = opts.visionMeters ?? currentVision(self, opts.time ?? 0);
  let candidates = allRunners.filter((r) => r.index !== self.index && !r.finished);
  // チーム内干渉なし（v38、2026-12-27 本人のチーム仕様）: 相手対象の
  // 効果（デバフ・ドレイン等。現行DBでこの経路に入る効果は全て敵性
  // 効果）は、同じチームのメンバーを対象にしない。発動者自身が
  // チーム未所属の場合は全員が相手のまま（従来どおり）。チームが
  // 一切設定されていないレースでも、発動者が未所属のため不変
  if (self.team != null) {
    candidates = candidates.filter((r) => r.team !== self.team);
  }
  const maxMatch = targetStr.match(/最大(\d+)人/);
  const maxTargets = maxMatch ? Number(maxMatch[1]) : null;
  if (targetStr.includes("先頭から")) {
    candidates.sort((a, b) => b.position - a.position);
    return candidates.slice(0, maxTargets ?? candidates.length);
  }
  for (const st of ["逃げ", "先行", "差し", "追込"]) {
    if (targetStr.includes(st)) {
      candidates = candidates.filter((r) => styleMatches(r.styleJp, st));
    }
  }
  if (targetStr.includes("かかっている")) {
    candidates = candidates.filter((r) => r.kakariActive);
  }
  const ahead = targetStr.includes("前方");
  const behind = targetStr.includes("後方");
  if (targetStr.includes("視界")) {
    // 視界依存: 前方の視界以内（v3 で個体ごとの現在視界を使う）
    candidates = candidates.filter(
      (r) => r.position > self.position && r.position - self.position <= vision,
    );
  } else if (ahead && !behind) {
    candidates = candidates.filter((r) => r.position > self.position);
    if (maxTargets == null) {
      // 最大人数の指定が無い前方対象は視界以内に限る近似
      candidates = candidates.filter((r) => r.position - self.position <= vision);
    }
  } else if (behind && !ahead) {
    candidates = candidates.filter((r) => r.position < self.position);
    if (maxTargets == null) {
      candidates = candidates.filter((r) => self.position - r.position <= vision);
    }
  } else if (maxTargets != null && !targetStr.includes("ウマ娘")) {
    // 「最大N人」のみの指定: 視界内（前後）の相手から近い順（近似）
    candidates = candidates.filter(
      (r) => Math.abs(r.position - self.position) <= vision,
    );
  }
  candidates.sort(
    (a, b) => Math.abs(a.position - self.position) - Math.abs(b.position - self.position),
  );
  if (maxTargets != null) candidates = candidates.slice(0, maxTargets);
  return candidates;
}

// effect.target があり、チーム／自身でないものは相手への効果
export function isOpponentEffect(effect) {
  const targetStr = effect.target ?? "";
  return targetStr.length > 0 && !targetStr.includes("チーム") && !targetStr.includes("自身");
}

// ---------------------------------------------------------------------------
// 貢献度（獲得距離）の分類と帰属ヘルパー（v2、contribution-metric-spec.md）
// ---------------------------------------------------------------------------
// 積分型で測れるのは「自分への正の速度成分」を持つスキルだけ。回復は
// スパート前倒しとして、デバフ・ドレインは相手のタイム悪化として現れるため
// 積分型では測れず、対象外として理由を明示する（0 とは表示しない）。
// lateralSpeed はレーン移動中の目標速度アップ（SRC-024）として積分型に数える
export function classifySkillContribution(def) {
  let hasSelfSpeed = false;
  let hasRecovery = false;
  let hasOpponent = false;
  for (const b of def.blocks ?? []) {
    for (const e of b.effects ?? []) {
      const opp = isOpponentEffect(e);
      if (opp) hasOpponent = true;
      if (e.type === "recovery") hasRecovery = true;
      if (
        !opp &&
        e.value > 0 &&
        (e.type === "targetSpeed" ||
          e.type === "currentSpeed" ||
          e.type === "acceleration" ||
          e.type === "lateralSpeed" ||
          e.type === "stretch")
      ) {
        hasSelfSpeed = true;
      }
    }
  }
  if (hasSelfSpeed) return { type: "integral", label: null };
  if (hasRecovery && hasOpponent) {
    return { type: "excludedRecoveryDebuff", label: "対象外（回復・デバフ）" };
  }
  if (hasRecovery) return { type: "excludedRecovery", label: "対象外（回復）" };
  if (hasOpponent) return { type: "excludedDebuff", label: "対象外（デバフ）" };
  return { type: "excludedOther", label: "対象外（その他）" };
}

// 積分型の蓄積（m）。r.integralBySkill は runRace で初期化する
function addIntegral(r, key, meters) {
  if (!r.integralBySkill || !(meters > 0)) return;
  r.integralBySkill.set(key, (r.integralBySkill.get(key) ?? 0) + meters);
  // バ身収益グラフ用（bashin-revenue-graph-spec-2026-12-28.md §4.1）:
  // 蓄積の瞬間の自位置で 10mビンへも振り分ける（加速度オフセットの
  // 減衰分も、この呼び出し時点の位置のビンへ入る）。読み取り専用の
  // 集計であり、物理計算には影響しない
  if (r.integralBinsBySkill) {
    let bins = r.integralBinsBySkill.get(key);
    if (!bins) {
      bins = [];
      r.integralBinsBySkill.set(key, bins);
    }
    const idx = Math.max(0, Math.floor((r.position ?? 0) / INTEGRAL_BIN_M));
    bins[idx] = (bins[idx] ?? 0) + meters;
  }
  // vtグラフ用（観測専用）: 蓄積の瞬間の経過時間で 0.25秒ビンへも
  // 振り分ける。r.frameTime はメインループがフレーム開始時に記録する
  // （ループ外の蓄積は 0 秒扱い）。物理計算には影響しない
  if (r.integralTimeBinsBySkill) {
    let tbins = r.integralTimeBinsBySkill.get(key);
    if (!tbins) {
      tbins = [];
      r.integralTimeBinsBySkill.set(key, tbins);
    }
    const tidx = Math.max(0, Math.floor((r.frameTime ?? 0) / VT_BIN_SEC));
    tbins[tidx] = (tbins[tidx] ?? 0) + meters;
  }
}

// vtグラフ用: ビン別速度の合計とフレーム数から、ビン別平均速度（m/s）を
// 作る。フレームが無いビンは 0
function vtMeanBins(sumArr, countArr) {
  const out = [];
  const n = Math.max(sumArr?.length ?? 0, countArr?.length ?? 0);
  for (let i = 0; i < n; i++) {
    const c = countArr?.[i] ?? 0;
    out.push(c > 0 ? (sumArr[i] ?? 0) / c : 0);
  }
  return out;
}

// vtグラフ用: 着順区分ごとのビン別平均速度と走行中試行数。
// sumArr/cntArr は「試行ごとのビン平均」の合計と寄与試行数で、
// 走行中試行が無いビンの avg は null（線を引かない）
function vtClassSeries(sumArr, cntArr, len) {
  const avg = new Array(len).fill(null);
  const n = new Array(len).fill(0);
  for (let i = 0; i < len; i++) {
    n[i] = cntArr[i] ?? 0;
    if (n[i] > 0) avg[i] = sumArr[i] / n[i];
  }
  return { avg, n };
}

// 疎なビン配列を長さ n の密な配列へそろえる（不足分は 0）
function denseBins(sparse, n) {
  const out = new Array(Math.max(n, sparse?.length ?? 0)).fill(0);
  if (sparse) {
    for (let i = 0; i < sparse.length; i++) out[i] = sparse[i] ?? 0;
  }
  return out;
}

// ビン配列同士の加算（target を src の長さまで拡張する）
function addBinsInto(target, src) {
  for (let i = 0; i < src.length; i++) {
    if (src[i]) target[i] = (target[i] ?? 0) + src[i];
  }
}

// 加速度・即時速度上昇が生んだ「上乗せ速度」（m/s）の帰属先。
// オフセットは毎フレーム距離に換算され、本来の自分が追いつく速度で減衰する
function addSpeedOffset(r, key, v) {
  if (!(v > 0)) return;
  if (!r.speedOffsets) r.speedOffsets = new Map();
  r.speedOffsets.set(key, (r.speedOffsets.get(key) ?? 0) + v);
}

// 確率テーブル（lottery: [{probability, value}, ...]）から累積確率で
// 1つの値を引く。乱数切れ・合計が1未満の場合は最後の要素に倒す
export function drawLotteryValue(stream, lottery) {
  if (!Array.isArray(lottery) || !lottery.length) return 0;
  const roll = stream();
  let acc = 0;
  for (const o of lottery) {
    acc += o.probability ?? 0;
    if (roll < acc) return o.value ?? 0;
  }
  return lottery[lottery.length - 1].value ?? 0;
}

// デバフ無効（v24、ボルテージヒーローの「マイナス効果無効」。
// 2026-12-24 本人の解釈確定「速度減少や持久力減少のスキル影響を
// 受けなくなる」に基づく）。
// 線引き: 無効化の対象は「他者のスキルによる速度減少・持久力減少」のみ。
// - 速度減少は targetSpeed / currentSpeed / accel の負値（speedDebuff 含む）
// - 持久力減少は相手対象の hpDrain
// 自分自身のスキルによるコスト（博打うち／あやしげな作戦の隠し効果など
// 自己対象の hpDrain）は無効化しない。視界減少・レーン系の効果と、
// 掛かり等の状態異常は「速度・持久力の減少」ではないため対象外とする
export function isDebuffImmune(r, time) {
  if (!r) return false;
  if (r.debuffImmune) return true;
  return (r.effects ?? []).some(
    (e) => e.kind === "debuffImmunity" && time < e.until,
  );
}

// 効果の適用。time は現在時刻（秒）。ctx は試行コンテキスト。
// Weaving History の効果時間倍率（skillDurationMultiplier）の適用先
// （v34、残差 #6）: 公式告知で確定した仕様では、倍率の対象は
// Weaving History 自身・永永無窮・創世の一頁 の3スキルのみ。
// 自身の durationSec（8秒）は倍率適用後の値が DB へ転記済みの
// ため二重に掛けてはならず、ここで倍率を掛ける対象は進化先の
// 2スキルに限る（KB SKILL-008）
const DURATION_MULTIPLIER_TARGET_NAMES = new Set(["永永無窮", "創世の一頁"]);

export function applyBlockEffects(self, skillEntry, block, ctx, time) {
  let duration = block.durationSec ?? 0;
  // v34（残差 #6）: Weaving History の倍率が有効な間（発動から
  // durationSec 秒）に発動した対象スキルは、効果時間を倍率倍する。
  // すでに発動中のものは延長しない（発動時点で判定するため、
  // 適用はこの呼び出しのブロックだけに限られる）。全発動経路
  // （通常・stage・強制・再発動）が applyBlockEffects を通るため、
  // 倍率の適用はここ1点に集約される
  if (
    DURATION_MULTIPLIER_TARGET_NAMES.has(skillEntry.def?.name) &&
    self.durationMultiplierUntil != null &&
    time < self.durationMultiplierUntil
  ) {
    duration *= self.durationMultiplierValue ?? 1;
  }
  // 対象選択用のオプション（現在視界と「チーム1人」の抽選ストリーム）
  const targetOpts = {
    time,
    pickStream: makeStream(ctx.seed, ctx.trial, "teamPick", self.index, skillEntry.key),
  };
  // 対象指定がある効果は selectTargets で解釈する（相手／チーム／自身）。
  // 指定が無い効果は自分自身が対象
  const targetsOf = (effect) =>
    effect.target ? selectTargets(effect, self, ctx.runtimeRunners, targetOpts) : [self];
  const pushEffect = (t, kind, value, wisdomBuff = false) => {
    // v24: デバフ無効の対象には、他者からの速度減少効果を積まない
    // （isDebuffImmune の線引き参照。自分自身への負値は対象外）
    if (
      t !== self &&
      value < 0 &&
      (kind === "targetSpeed" || kind === "currentSpeed" || kind === "accel") &&
      isDebuffImmune(t, time)
    ) {
      return;
    }
    // 賢さ1200超のスキル強化（v35、SKILL-015）: 即時効果（duration 0 の
    // 現在速度）は発動時点のフェーズで倍率を確定して値へ織り込む。
    // 持続効果は基礎値を保持し、computeMove の合算時に評価時点の
    // 現在フェーズで毎フレーム倍率を掛ける（umasim の動的計算と同義）
    if (wisdomBuff && kind === "currentSpeed" && duration <= 0) {
      value *= 1 + wisdomSkillBuffRate(self);
    }
    t.effects.push({
      kind,
      value,
      until: time + Math.max(duration, 0),
      instant: kind === "currentSpeed" && duration <= 0,
      sourceKey: skillEntry.key,
      sourceIndex: self.index,
      wisdomBuff: wisdomBuff && !(kind === "currentSpeed" && duration <= 0),
    });
    if (kind === "currentSpeed" && duration <= 0) t.speed += value;
    // 即時速度上昇（自分対象・正の値）は上乗せ速度オフセットとして帰属させる
    if (kind === "currentSpeed" && duration <= 0 && value > 0 && t === self) {
      addSpeedOffset(t, skillEntry.key, value);
    }
  };
  for (const effect of block.effects ?? []) {
    switch (effect.type) {
      case "targetSpeed":
      case "currentSpeed":
      case "acceleration":
      case "stretch": {
        let kind =
          effect.type === "acceleration" ? "accel" : effect.type;
        // stretch（伸びを見せる）は v35 から全開スパート専用チャンネル
        // へ送る（SKILL-014）。単位で2系統に分ける: m/s² 系は伸び
        // 加速度への加算項（stretchAccel。computeMove で /10 して
        // 合算）、m/s 系は全開中の速度への加算（stretchSpeed。
        // umasim には無い系統で、別サイトの「ラストスパート速度
        // +0.2m/s」表記と自前DB値の一致を傍証として別系統の解釈を
        // 採る）。〜v34 は単位で targetSpeed / accel へ振り分けて
        // 通常効果として終盤に適用していた（近似）
        if (kind === "stretch") kind = effect.unit === "m/s" ? "stretchSpeed" : "stretchAccel";
        // 賢さ強化（SKILL-015）の対象は、元の効果タイプが
        // targetSpeed / currentSpeed で正の値のものだけ（加速・
        // stretch・速度デバフは対象外）。倍率の適用可否はスキル
        // カテゴリで決まる
        const buff =
          (effect.type === "targetSpeed" || effect.type === "currentSpeed") &&
          effect.value > 0 &&
          wisdomBuffEligible(skillEntry.def);
        for (const t of targetsOf(effect)) pushEffect(t, kind, effect.value, buff);
        break;
      }
      case "speedDebuff": {
        // DB では減速量が正数で入っているため、目標速度の減算として適用する。
        // 対象指定が無いものは自己対象（×スキル）
        for (const t of targetsOf(effect)) pushEffect(t, "targetSpeed", -Math.abs(effect.value));
        break;
      }
      case "vision": {
        // 視界の加算／減算（v3）。自分対象は加算、相手対象（前方／後方）は
        // 減算として、持続時間つきの効果として積む。現在視界は currentVision
        for (const t of targetsOf(effect)) pushEffect(t, "vision", effect.value);
        break;
      }
      case "recovery": {
        self.hp += (self.initialHp * effect.value) / 100;
        self.trackers.recoveryActivations++;
        break;
      }
      case "hpDrain": {
        // 単位は %（対象の初期HPに対する割合）
        // v24: lottery（確率テーブル）付きは発動時に抽選して消費量を決める
        // （博打うち／あやしげな作戦の隠し効果。2026-12-24 本人提示の仕様:
        // 60%で0%／30%で2%／10%で4%）。抽選はスキル専用ストリーム
        // hpLottery で行い、他の抽選列（賢さ・発動位置など）をずらさない
        let value = effect.value;
        if (Array.isArray(effect.lottery)) {
          const stream =
            skillEntry.streams?.hpLottery ??
            makeStream(
              ctx.seed ?? 1,
              ctx.trial ?? 0,
              "hpLottery",
              self.index,
              skillEntry.key,
            );
          value = drawLotteryValue(stream, effect.lottery);
        }
        if (isOpponentEffect(effect)) {
          for (const t of selectTargets(effect, self, ctx.runtimeRunners, targetOpts)) {
            // v24: デバフ無効の対象は持久力減少を受けない
            if (isDebuffImmune(t, time)) continue;
            t.hp -= (t.initialHp * value) / 100;
          }
        } else {
          self.hp -= (self.initialHp * value) / 100;
        }
        break;
      }
      case "debuffImmunity": {
        // マイナス効果無効（ボルテージヒーロー、v24）。持続時間がない
        // ものはレース中の常時無効としてフラグを立てる。持続時間が
        // ある場合は時限効果として積む（現行DBでは持続時間なしの
        // 1件のみ。線引きは isDebuffImmune のコメント参照）
        if (duration > 0) {
          self.effects.push({
            kind: "debuffImmunity",
            value: 0,
            until: time + duration,
            instant: false,
            sourceKey: skillEntry.key,
            sourceIndex: self.index,
          });
        } else {
          self.debuffImmune = true;
        }
        break;
      }
      case "lateralSpeed": {
        for (const t of targetsOf(effect)) pushEffect(t, "lateralSpeed", effect.value);
        break;
      }
      case "targetLane": {
        // 目標レーンの固定（SRC-018: 危険回避・シックスセンスは目標レーンを
        // 0.5コース幅に固定する）。DB値はコース幅に対する % なので、
        // ウマ幅単位へ換算して持続効果として積む
        for (const t of targetsOf(effect)) {
          pushEffect(t, "targetLane", (effect.value / 100) * V1_PARAMS.courseWidthLanes);
        }
        break;
      }
      case "kakariTime": {
        // 対象の掛かりを延長する（開始時刻を遡らせることで継続上限を延ばす）
        for (const t of selectTargets(effect, self, ctx.runtimeRunners, targetOpts)) {
          if (t.kakariActive && t.kakariStartedAt != null) t.kakariStartedAt -= effect.value;
        }
        break;
      }
      case "status":
      case "allStatus": {
        // 発動ブロック内のステータス上昇（コネクト等）は、補正ステータスへの
        // 永続加算として適用する（duration 付きの一時上昇は未対応。README 参照）
        if (effect.type === "status") {
          if (effect.stat === "stamina") self.corrected.staminaForHp += effect.value;
          else if (effect.stat in self.corrected) self.corrected[effect.stat] += effect.value;
        } else if (effect.type === "allStatus") {
          for (const k of ["speed", "stamina", "power", "guts", "wisdom"]) {
            if (k in self.corrected) self.corrected[k] += effect.value;
          }
          self.corrected.staminaForHp += effect.value;
        }
        break;
      }
      case "skillDurationMultiplier": {
        // Weaving History（v34、残差 #6）: 発動から duration 秒の間、
        // 対象スキル（DURATION_MULTIPLIER_TARGET_NAMES）の効果時間を
        // 倍率倍するフラグを立てる。このブロック自体の duration は
        // 倍率適用後の DB 値であり、ここでは倍にしない
        self.durationMultiplierValue = effect.value;
        self.durationMultiplierUntil = time + duration;
        break;
      }
      case "forceRareSkill": {
        forceActivateGoldSkills(self, effect.value, skillEntry.key, ctx, time);
        break;
      }
      case "forceActivate": {
        forceActivateNamedSkill(self, skillEntry, ctx, time);
        break;
      }
      case "reactivateUnique": {
        // 固有スキル再発動（替え玉一丁、承ります♪ block#1、v23）:
        // 自身の固有スキルを条件を無視してもう一度発動させる
        reactivateUniqueSkill(self, skillEntry, ctx, time);
        break;
      }
      case "ignorePopularity": {
        // 人気条件無視（All-in!!、v23）: 本筋は runRace のセットアップ時の
        // 走査でフラグを立てる（静的評価より前に確定させるため）。通常経路で
        // ブロックが発動した場合も、意味論としてここでフラグを立てる
        self.ignorePopularity = true;
        break;
      }
      default:
        ctx.unevaluated.add(`effect:${effect.type}`);
        break;
    }
  }
}

// 強制発動（564・コネクト系）と固有再発動で使うブロック選択
// （v34、残差 #9）: 効果を持つブロックだけを選ぶ。ステージ
// グループを先頭から見て、最初に効果ブロックを含むグループで
// 確定する。その中で静的条件を全て満たすものを優先し、無ければ
// 最初の効果ブロックを使う（強制発動は条件を無視するのが前提）。
// 効果を持つブロックが全グループに無ければ null を返し、
// 呼び出し側は発動しない。
// 従来は第1ステージの静的条件を満たす最初のブロック（静的条件が
// 空の前提ブロックを含む）を選んでいたため、渇望する怪物（育成
// 進化 101602211。第1ステージは効果のない前提ブロックのみで、
// 効果ブロックは次グループにある）では、効果が何も起きないのに
// 発動済み化し、その試行では通常経路でも二度と発動しなく
// なっていた（構造的に常時発生する不具合だった。
// results/residual-review-2026-12-25.md §9）
export function pickForcedBlock(entry, runner, ctx) {
  const groups = stageGroups(entry.def.blocks ?? []);
  for (const group of groups) {
    const withEffects = group.filter(blockHasEffects);
    if (!withEffects.length) continue;
    return (
      withEffects.find((b) =>
        (b.normalizedConditions ?? [])
          .filter((c) => c.role === "static")
          .every((c) => evalStatic(c, runner, ctx)),
      ) ?? withEffects[0]
    );
  }
  return null;
}

// Adventure of 564 の強制発動: 未発動・不発の金スキルから count 件を、
// 564 と同タイミングで強制発動する。対象種別は一般・育成進化・シナリオ進化
// （固有・継承進化は含まない）。金判定は専用フラグ goldSkill で行う。
export function forceActivateGoldSkills(self, count, excludeKey, ctx, time) {
  const candidates = self.skills.filter(
    (s) =>
      s.key !== excludeKey &&
      goldSkillFlag(s.def) &&
      FORCE_KINDS.has(s.def.kind) &&
      s.outcome !== "disabled" &&
      s.activations === 0 &&
      // v34（残差 #9）: 効果を持つブロックが無いスキルは候補から
      // 外す（前提ブロックしかないスキルを強制発動しても効果が
      // 生じず、発動済み化だけが残るため）
      (s.def.blocks ?? []).some(blockHasEffects),
  );
  if (!candidates.length || count <= 0) return;
  const stream = makeStream(ctx.seed, ctx.trial, "force564", self.index);
  const shuffled = candidates
    .map((s) => ({ s, k: stream() }))
    .sort((a, b) => a.k - b.k || (a.s.key < b.s.key ? -1 : 1))
    .map((x) => x.s);
  for (const entry of shuffled.slice(0, count)) {
    const block = pickForcedBlock(entry, self, ctx);
    if (!block) continue;
    entry.outcome = "forceActivated";
    entry.forced = true;
    entry.activations = 1;
    for (const st of entry.stages ?? []) {
      st.fired = true;
      st.kind = "done";
    }
    self.trackers.totalActivations++;
    // v34（残差 #5(2) の再点検）: 564 の強制発動はゲーム側では予約
    // 発動として通常発動と同じ経路（detail_activate）で数えられる
    // ことを kachi のコードで確認したため、フェーズ別・距離別
    // （secondHalf）・最終コーナー後のカウンタにも加算し、数え方を
    // 通常発動と統一する（従来は総数にだけ入れていた）
    const pi = phaseAtRatio(self.position / ctx.course.distance);
    self.trackers.activationsByPhaseIndex[pi]++;
    if (self.position >= ctx.course.distance / 2) {
      self.trackers.activationsSecondHalf++;
    }
    if (
      ctx.course.finalCornerStartM != null &&
      self.position >= ctx.course.finalCornerStartM
    ) {
      self.trackers.activationsAfterFinalCorner++;
    }
    self.trackers.activatedSkillNames.add(entry.def.name);
    self.trackers.activationsBySkill.set(
      entry.key,
      (self.trackers.activationsBySkill.get(entry.key) ?? 0) + 1,
    );
    ctx.frameFired.push({ runnerIndex: self.index, key: entry.key, name: entry.def.name, forced: true });
    ctx.raceActivatedNames.add(entry.def.name);
    ctx.raceTotalActivations++;
    applyBlockEffects(self, entry, block, ctx, time);
  }
}

// forceActivate の対象スキル名は、発動元スキルの条件が指す名前から決める。
// DB の forceActivate 効果自体には対象名が無く、コネクトは条件
// namedSkillHolderExists（シンパシー）、“METI”レゾナンスは条件
// namedSkillActivated（シンパシー）で対象を指している（解釈。README 参照）
export function forceActivateTargetName(def) {
  for (const b of def.blocks ?? []) {
    for (const c of b.normalizedConditions ?? []) {
      if (
        (c.type === "namedSkillHolderExists" || c.type === "namedSkillActivated") &&
        c.skillName
      ) {
        return c.skillName;
      }
    }
  }
  return null;
}

// コネクト／“METI”レゾナンスの forceActivate（本人の仕様提示 2026-12-23）:
// 発動したタイミングで、他の個体が持つ未発動の対象スキル（シンパシー）を
// 強制発動させる。集計では 564 と同様に「強制発動」として区別する。
// - 対象は「他の個体」のみ（自分自身の対象スキルは強制しない）
// - 未発動とは、発動回数0で、無効（disabled）でも発動済みでもない状態。
//   条件不発・賢さ不発・未発動（ready）のいずれも対象に含める（564 の
//   「未発動・不発」解釈に合わせる）
// - 再発動はしない（強制は各スキル1回まで）。完走済みの個体は対象外
// - 強制発動したスキルのブロックは第1ステージから、静的条件を満たす
//   最初のブロックを使う（564 と同じ選び方）
export function forceActivateNamedSkill(self, sourceEntry, ctx, time) {
  const targetName = forceActivateTargetName(sourceEntry.def);
  if (!targetName) {
    ctx.unevaluated.add("effect:forceActivate:noTargetName");
    return;
  }
  ctx.forceChain ??= new Set();
  for (const other of ctx.runtimeRunners ?? []) {
    if (other.index === self.index || other.finished) continue;
    const entry = (other.skills ?? []).find((s) => s.def.name === targetName);
    if (!entry) continue;
    if (
      entry.activations > 0 ||
      entry.outcome === "disabled" ||
      entry.outcome === "forceActivated" ||
      entry.outcome === "activated"
    ) {
      continue;
    }
    const guardKey = `${other.index}:${entry.key}`;
    if (ctx.forceChain.has(guardKey)) continue;
    other.currentSkillName = entry.def.name;
    // v34（残差 #9）: ブロック選択は pickForcedBlock（効果を持つ
    // ブロックを優先）へ統一する
    const block = pickForcedBlock(entry, other, ctx);
    other.currentSkillName = null;
    if (!block) continue;
    ctx.forceChain.add(guardKey);
    entry.outcome = "forceActivated";
    entry.forced = true;
    entry.activations = 1;
    for (const st of entry.stages ?? []) {
      st.fired = true;
      st.kind = "done";
    }
    other.trackers.totalActivations++;
    other.trackers.activatedSkillNames.add(entry.def.name);
    other.trackers.activationsBySkill.set(
      entry.key,
      (other.trackers.activationsBySkill.get(entry.key) ?? 0) + 1,
    );
    ctx.frameFired.push({
      runnerIndex: other.index,
      key: entry.key,
      name: entry.def.name,
      forced: true,
    });
    ctx.raceActivatedNames.add(entry.def.name);
    ctx.raceTotalActivations++;
    applyBlockEffects(other, entry, block, ctx, time);
    ctx.forceChain.delete(guardKey);
  }
}

// 固有スキル再発動（替え玉一丁、承ります♪ の「固有スキル再発動1回」、v23）:
// 自身の固有スキル（本体固有、または進化した固有そのもの）を、条件を無視して
// もう一度発動させる。対象ブロックの選び方は強制発動（564／コネクト）と
// 同じく「第1ステージのブロックのうち静的条件を満たす最初のもの」とし、
// 賢さ判定は行わない（強制発動と同じ扱い）。集計は通常発動と同じく
// 発動回数へ数えるが、ステージ状態は変更しない（再発動は段の進行とは別）。
// 再帰防止のため、再発動の適用中は入れ子に再発動しない。
export function reactivateUniqueSkill(self, sourceEntry, ctx, time) {
  if (ctx.reactivatingUnique) return;
  // 再発動先は「自身の固有スキル」。発動元が進化固有（育成ウマ娘進化）の
  // 場合は、進化後の固有そのものがその個体の固有スキルであるため、
  // 発動元エントリ自身を対象とする（原作では進化前の固有は置き換わる）
  const target =
    (sourceEntry.def.kind === "umaEvolution" || sourceEntry.def.kind === "mainUnique"
      ? sourceEntry
      : null) ??
    (self.skills ?? []).find((s) => s.def.kind === "mainUnique") ??
    (self.skills ?? []).find((s) => s.def.kind === "umaEvolution");
  if (!target || target.outcome === "disabled") {
    if (!target) ctx.unevaluated.add("effect:reactivateUnique:noUnique");
    return;
  }
  self.currentSkillName = target.def.name;
  // v34（残差 #9）: ブロック選択は pickForcedBlock へ統一した。
  // 効果を持つブロックが優先されるため、前提ブロックから始まる
  // 固有（Go☆Go☆for it! 等）でも効果ブロックが選ばれる。
  // v31 の扱い（前提ブロックが選ばれたら数えずに終わる）は、
  // 選択側で前提ブロックを避ける形へ置き換えた
  const block = pickForcedBlock(target, self, ctx);
  self.currentSkillName = null;
  if (!block) return;
  target.activations++;
  self.trackers.totalActivations++;
  self.trackers.activatedSkillNames.add(target.def.name);
  self.trackers.activationsBySkill.set(
    target.key,
    (self.trackers.activationsBySkill.get(target.key) ?? 0) + 1,
  );
  const pi = phaseAtRatio(self.position / ctx.course.distance);
  self.trackers.activationsByPhaseIndex[pi]++;
  if (self.position >= ctx.course.distance / 2) {
    self.trackers.activationsSecondHalf++;
  }
  if (
    ctx.course.finalCornerStartM != null &&
    self.position >= ctx.course.finalCornerStartM
  ) {
    self.trackers.activationsAfterFinalCorner++;
  }
  ctx.frameFired.push({ runnerIndex: self.index, key: target.key, name: target.def.name, forced: true });
  ctx.raceActivatedNames.add(target.def.name);
  ctx.raceTotalActivations++;
  ctx.reactivatingUnique = true;
  try {
    applyBlockEffects(self, target, block, ctx, time);
  } finally {
    ctx.reactivatingUnique = false;
  }
}

// 効果を持つブロックか（前提ブロックの判定、v31）:
// ステージ鎖の前提側ブロックは effects が空である（DB 全体で11件、
// 全て固有系スキル（本体固有・継承固有・育成進化）の前提ブロック）
export function blockHasEffects(block) {
  return (block.effects ?? []).length > 0;
}

// スキル発動の記録と効果適用（通常発動）
function fireBlock(self, skillEntry, block, stage, ctx, time) {
  stage.fired = true;
  stage.fireCount++;
  // v31（案2 フォローアップ件1・案A）: 効果のない前提ブロックの発火は
  // 「発動」に数えない。ゲーム側では前提（precondition）はスキル発動
  // そのものではなく、効果のある detail の発動が発動として数えられる
  // （kachi の集計も効果発動のみ）。集計（activations / outcome の確定）と
  // 条件評価に使う内部カウンタ（totalActivations / activationsBySkill /
  // activationsByPhaseIndex / activationsAfterFinalCorner /
  // raceTotalActivations / activatedSkillNames / frameFired）の全てで
  // 前提ブロックを数えないことで、ゲーム側の数え方に揃える。
  // ステージの進行（fired / fireCount / 次ステージの arm）は前提
  // ブロックでも従来どおり進む
  if (blockHasEffects(block)) {
    skillEntry.activations++;
    self.trackers.totalActivations++;
    self.trackers.activatedSkillNames.add(skillEntry.def.name);
    self.trackers.activationsBySkill.set(
      skillEntry.key,
      (self.trackers.activationsBySkill.get(skillEntry.key) ?? 0) + 1,
    );
    const pi = phaseAtRatio(self.position / ctx.course.distance);
    self.trackers.activationsByPhaseIndex[pi]++;
    if (self.position >= ctx.course.distance / 2) {
      self.trackers.activationsSecondHalf++;
    }
    if (
      ctx.course.finalCornerStartM != null &&
      self.position >= ctx.course.finalCornerStartM
    ) {
      self.trackers.activationsAfterFinalCorner++;
    }
    ctx.frameFired.push({ runnerIndex: self.index, key: skillEntry.key, name: skillEntry.def.name, forced: false });
    ctx.raceActivatedNames.add(skillEntry.def.name);
    ctx.raceTotalActivations++;
  }
  applyBlockEffects(self, skillEntry, block, ctx, time);
}

// ブロックの発動条件（window / static / modifier を除く）をすべて評価する
function blockConditionsPass(block, state, ctx) {
  for (const nc of block.normalizedConditions ?? []) {
    if (nc.role === "window" || nc.role === "static" || nc.role === "modifier") continue;
    if (!evalCondition(nc, state, ctx)) return false;
  }
  return true;
}

// ステージの位置ウィンドウ内にいるか（reactive ステージ用）
// v39（不具合A）: positionInIntervals は真偽値を返すのに null 比較をしていた
// ため常に true になり、reactive 系の窓ゲートが無効化していた
function stageWindowContains(stage, pos) {
  return stage.blockWindows.some((w) => positionInIntervals(w.intervals, pos));
}
function stageWindowPassed(stage, pos) {
  return stage.blockWindows.every(
    (w) => !w.intervals.length || pos > w.intervals[w.intervals.length - 1][1],
  );
}

// ---------------------------------------------------------------------------
// フレーム処理: 特殊状態・相互作用・移動
// ---------------------------------------------------------------------------
function updateSpecialStates(r, time, course, d) {
  if (!r.started) {
    if (time >= r.startDelay) {
      r.started = true;
      // スタートダッシュ（ACC-001、v28）: 初速3 m/s でダッシュ開始。
      // 加速+24・速度上限は computeMove 側で扱う
      r.speed = V1_PARAMS.startDashSpeed;
      r.startDash = true;
    } else return;
  }
  // 掛かり開始・終了
  if (r.kakariPlan.occurs && !r.kakariDone && !r.kakariActive && r.position >= r.kakariPlan.startPos) {
    r.kakariActive = true;
    // 掛かり中はポジションキープ判定に使う脚質が変わる場合がある
    // （SRC-012「掛かった際の違い」。基準目標速度・スキルは元の脚質のまま）
    r.kakariStyleJp = drawKakariStyleJp(r.styleJp, r.streams.kakariStyle());
    r.kakariStartedAt = time;
    // 統計用にエピソードの開始時刻を別に持つ（kakariStartedAt は kakariTime
    // 効果で遡ることがあるため、継続秒数の実測には使わない）
    r.kakariEpisodeStart = time;
    r.kakariNextCheck = time + V1_PARAMS.kakariEndCheckIntervalSec;
  }
  if (r.kakariActive && time >= r.kakariNextCheck) {
    const dur = time - r.kakariStartedAt;
    if (dur >= V1_PARAMS.kakariMaxSec || r.streams.kakariEnd() < V1_PARAMS.kakariEndProbability) {
      r.kakariActive = false;
      r.kakariStyleJp = null; // 掛かり終了でポジションキープ判定の脚質も元に戻る
      r.kakariDone = true;
      if (r.kakariEpisodeStart != null) {
        (r.kakariEpisodes ??= []).push(time - r.kakariEpisodeStart);
        r.kakariEpisodeStart = null;
      }
    } else {
      r.kakariNextCheck += V1_PARAMS.kakariEndCheckIntervalSec;
    }
  }
  // 下り坂モード
  const slope = slopePercentAt(course, r.position);
  if (slope < 0 && r.position < d) {
    if (!r.downhillActive && time >= r.downhillNextJudge) {
      if (r.streams.downhill() < r.corrected.wisdom * V1_PARAMS.downhillEntryPerWisdom) {
        r.downhillActive = true;
        r.downhillNextEnd = time + 1;
      }
      r.downhillNextJudge = time + 1;
    } else if (r.downhillActive && time >= r.downhillNextEnd) {
      if (r.streams.downhill() < V1_PARAMS.downhillExitProbability) {
        r.downhillActive = false;
        r.downhillNextJudge = time + 1;
      } else {
        r.downhillNextEnd = time + 1;
      }
    }
  } else {
    r.downhillActive = false;
  }
}

// セクション番号（1〜24。コースを24等分した区間の通し番号）
function sectionAt(position, d) {
  return Math.min(24, Math.floor(position / (d / 24)) + 1);
}

// 位置取り争いの目標速度アップ [m/s]（DISPUTE-001）: (500 × 補正根性)^0.6
// × 0.0001。ゲーム側は発動中ずっと現在の補正根性で読むため、computeMove
// でもこの関数で都度算出する
export function disputeSpeedAdd(guts) {
  return (500 * Math.max(guts, 1)) ** 0.6 * 0.0001;
}

// 位置取り争いのグループ状態（レース単位）。runners 配列ごとに1つ持ち、
// 各グループの開始回数（上限は各1回）を数える
const disputeRaceStates = new WeakMap();
export function disputeRaceState(runners) {
  let s = disputeRaceStates.get(runners);
  if (!s) {
    s = { startCount: { nige: 0, oonige: 0 } };
    disputeRaceStates.set(runners, s);
  }
  return s;
}

// 位置取り争いの脚質適性係数（DISPUTE-001、v27）: 持続時間へ乗算する。
// ゲーム側の proper_running_style_coef（脚質適性グレードの係数表）で、
// エンジンでは補正賢さに使う脚質適性係数表（COEFFICIENTS.
// wisdomStyleAptitude）と同一の表を用いる
export function disputeStyleAptitudeCoef(runner) {
  return COEFFICIENTS.wisdomStyleAptitude[runner.input?.aptitudes?.style] ?? 1;
}

function startDispute(r, time, groupKey) {
  const guts = Math.max(r.corrected.guts, 1);
  // 持続時間 = (700 × 根性)^0.5 × 0.012 × 脚質適性係数（v27 で係数を追加）
  const duration = Math.sqrt(700 * guts) * 0.012 * disputeStyleAptitudeCoef(r);
  r.disputeUntil = time + duration;
  r.disputeAdd = disputeSpeedAdd(guts);
  const isOonige = r.styleJp === "大逃げ";
  r.disputeFactor = r.kakariActive ? (isOonige ? 7.7 : 3.6) : isOonige ? 3.5 : 1.4;
  r.disputeGroupKey = groupKey;
  // 足を貯める: 位置取り争いの開始で蓄積 ×0.95・活性係数 ×0.98（CHARGE-001）
  if (r.chargeActive) {
    r.chargeConserved *= V1_PARAMS.chargeDecreaseDispute.power;
    r.chargeActivityCoef *= V1_PARAMS.chargeDecreaseDispute.activity;
  }
}

// finalStraightStartM: コースの最終直線開始位置 [m]。メインループは
// course.finalStraightStartM を渡す。省略時（コース情報なしの直接呼び
// 出し）は追い比べの発生区間だけ従来の 16/24 近似へフォールバックする
export function updateInteractions(runners, time, pairTimers, d, finalStraightStartM = null) {
  for (const r of runners) {
    const targets = new Set();
    let blocker = null;
    const vision = currentVision(r, time);
    for (const o of runners) {
      if (o.index === r.index || o.finished) continue;
      const gap = o.position - r.position;
      const lat = Math.abs(o.lane - r.lane);
      // 厳密に前方にいる場合だけブロックする。同位置（gap = 0）は横並びであり、
      // ブロック扱いにすると同位置の2人が互いを塞いで永久に止まる。
      // 範囲は前ブロックの台形（前方2m・横幅の半値は前後距離で 0.75→0.3
      // ウマ幅。2026-12-23 本人決定で wiki 2023 を採用し、v15 で矩形近似を
      // 廃止して台形化。frontBlockHalfWidth 参照。旧: 前方3m・横1ウマ幅）
      const isBlocker =
        gap > 0.001 && gap <= V1_PARAMS.frontBlockGapMeters && lat <= frontBlockHalfWidth(gap);
      if (isBlocker && (!blocker || gap < blocker.gap)) blocker = { index: o.index, gap };
      // LANE-001（SRC-017、2026-12-23 照合）: 追い越し対象の条件は
      // 視界内・距離1〜20m・相手の現在速度が自分以下・現在の速度差で
      // 15秒以内に追いつける・自分の目標速度 > 相手の目標速度
      // （相手がブロック中なら相手の現在速度と比較）。前方をブロックして
      // いる相手は無条件で対象。一度対象になった相手は、視界から外れても
      // 他の条件を満たし続ける限り対象に残る（視界条件のみ免除と解釈）
      // 視界ゲート（v14、2026-12-24 本人決定）: 新規取得には縦方向
      // （gap <= 現在の視界）に加えて横視野も課す。横視野の幅は
      // lateralVisionLanes（おんJウマ娘wiki と SRC-026 で式が完全一致。
      // LANE-001）。ただし横視野を追い越し対象の取得へ適用すること
      // 自体は解釈である（SRC-017 の overtake ページに横方向の視界の
      // 記載はない）。既に対象の相手は視界ゲート全体を免除し（保持の
      // 解釈は従来どおり）、ブロッカーは横視野ゲートも適用せず
      // 無条件で対象にする
      const alreadyTarget = r.overtakeTargets.has(o.index);
      const inVision =
        alreadyTarget ||
        (gap <= vision && lat <= lateralVisionLanes(gap, vision));
      if (isBlocker) {
        targets.add(o.index);
      } else if (
        gap >= V1_PARAMS.overtakeMinGapMeters &&
        gap <= V1_PARAMS.overtakeMaxGapMeters &&
        inVision &&
        o.speed <= r.speed &&
        r.speed > o.speed &&
        gap / (r.speed - o.speed) <= V1_PARAMS.overtakeCatchUpSec &&
        r.targetSpeed > (o.blocked ? o.speed : o.targetSpeed)
      ) {
        targets.add(o.index);
      }
    }
    const wasOvertaking = r.overtakeTargets.size > 0;
    r.overtakeTargets = targets;
    r.blocked = blocker != null;
    r.blockerIndex = blocker ? blocker.index : null;
    if (!wasOvertaking && targets.size > 0) r.frameEvents.overtakingStart = true;
  }
  // 位置取り争い（v27 で kachi のグループモデルへ移行。チェックリスト
  // #7〜#9、dispute-group-model-2026-12-24.md）:
  // - グループは通常の逃げと大逃げで分離し、混成では成立しない。
  //   各グループはレース中1回だけ開始できる
  // - 開始判定はレース内の誰かが 150m を通過してから。グループの先頭
  //   （前フレーム順位で最前）から前後 3.75m 未満・横 0.165 コース幅
  //   未満の同グループメンバーが1頭以上いて（先頭と合わせて2頭以上）、
  //   メンバーの誰かがセクション6以下にいること。持続条件はない
  // - ブロック条件（#9）: グループの先頭が後方脚質（先行以降）に
  //   抜かれている間は開始しない。大逃げグループについては、通常の
  //   逃げが前にいても開始しない
  const dState = disputeRaceState(runners);
  if (runners.some((o) => o.position >= V1_PARAMS.disputeStartDistance)) {
    // グループの処理順はゲーム側に合わせて大逃げグループを先に行う
    for (const groupKey of ["oonige", "nige"]) {
      if (dState.startCount[groupKey] >= 1) continue;
      const styleOf = groupKey === "oonige" ? "大逃げ" : "逃げ";
      const members = runners.filter((o) => o.styleJp === styleOf && !o.finished);
      if (members.length === 0) continue;
      // 先頭 = 前フレーム順位で最前（順位はフレーム開始時に確定済み。
      // 同順位は index 順）。テスト用の簡易ランナーでは position から決める
      const top = [...members].sort(
        (a, b) => (a.rank ?? 0) - (b.rank ?? 0) || b.position - a.position || a.index - b.index,
      )[0];
      const blocked = runners.some((o) => {
        if (o.index === top.index || o.finished) return false;
        const ahead = (o.rank ?? 0) < (top.rank ?? 0) || o.position > top.position;
        if (!ahead) return false;
        if (groupKey === "oonige") return o.styleJp !== "大逃げ";
        return (PK_STYLE_ORDER[o.styleJp] ?? 99) > PK_STYLE_ORDER["逃げ"];
      });
      if (blocked) continue;
      const others = members.filter(
        (o) =>
          o.index !== top.index &&
          Math.abs(o.position - top.position) < V1_PARAMS.disputeGapMeters &&
          Math.abs(o.lane - top.lane) < V1_PARAMS.disputeLaneGapLanes,
      );
      if (others.length === 0) continue;
      const group = [top, ...others];
      if (!group.some((o) => sectionAt(o.position, d) <= V1_PARAMS.disputeCheckEndSection)) {
        continue;
      }
      dState.startCount[groupKey]++;
      for (const m of group) startDispute(m, time, groupKey);
    }
  }
  // 位置取り争いの終了（#8）: 個人の時間切れ（disputeUntil）のほか、
  // (1) グループの他メンバー（離脱済み・ゴール済みを含む名簿）が
  // 前後 5.0m・横 0.416 コース幅以内に誰もいなければ早期離脱、
  // (2) アクティブなメンバーの誰かがセクション9に到達したら
  // グループ全員が終了する
  const disputeSectionEnded = { nige: false, oonige: false };
  for (const r of runners) {
    if (r.disputeGroupKey && time < r.disputeUntil && sectionAt(r.position, d) >= V1_PARAMS.disputeEndSection) {
      disputeSectionEnded[r.disputeGroupKey] = true;
    }
  }
  for (const r of runners) {
    if (!r.disputeGroupKey || time >= r.disputeUntil) continue;
    if (disputeSectionEnded[r.disputeGroupKey]) {
      r.disputeUntil = time;
      continue;
    }
    const nearMember = runners.some(
      (o) =>
        o.index !== r.index &&
        o.disputeGroupKey === r.disputeGroupKey &&
        Math.abs(o.position - r.position) <= V1_PARAMS.disputeExitGapMeters &&
        Math.abs(o.lane - r.lane) <= V1_PARAMS.disputeExitLaneGapLanes,
    );
    if (!nearMember) r.disputeUntil = time;
  }
  // 追い比べ（最終直線）。v34（案2 要因C・第2段）で構造を kachi
  // （ゲーム側 compete_fight）へ一括して寄せた:
  // - 候補の継続時間（2秒）は相手ごとに数える（相手ごとのタイマー。
  //   近接ボックス＝前後3.0m・横4.5ウマ幅内にいて、自分か相手の
  //   どちらかが最終直線にいるフレームでのみ蓄積し、ボックスを
  //   外れたらその相手分は0に戻る）
  // - 追い比べは1レースに1回だけ（生涯1回）。開始した相手はその
  //   候補から消費される（相手消費）
  // - 開始時は開始時のグループへ編入する: 相手が発動中ならその
  //   グループへ参加し、未経験なら両者で新しいグループを開始する
  //   （編入された相手は自身のタイマー成熟を待たずに開始する）。
  //   終了判定の名簿は所属グループのメンバーに限る
  // - 開始条件は従来の確定分を維持: 双方 HP 15%以上、どちらかが
  //   上位50%、速度差0.6以下
  // - 終了は、同グループの他メンバー（離脱済み・ゴール済みを含む、
  //   グループ所属は終了後も保持）が前後5m以内に1頭もいないか、
  //   自分の残り HP が 5% 未満
  // v27 の確定細差（前後距離 ≤3.0m 等）と v33 の第1段（発生区間を
  // 最終直線内のみへ限定）はこの構造の上で維持している。
  // 候補の走査順はゲーム側では周囲リスト順だが、自前はエントリー
  // 順（index 昇順）で近似する。経緯は KB CHASE-001 の v34 記録と
  // results/residual-review-2026-12-25.md §1
  const chaseZoneStart = finalStraightStartM ?? (d * 16) / 24;
  const upperHalf = Math.ceil(runners.length / 2);
  // グループIDの採番（位置取り争いの disputeRaceState と同じ方式）
  const chaseRace = chaseRaceState.get(runners) ?? { nextGroup: 0 };
  chaseRaceState.set(runners, chaseRace);
  const refreshChasePartners = () => {
    for (const m of runners) {
      if (m.chaseGroup == null) {
        m.chasePartners = null;
        continue;
      }
      m.chasePartners = runners
        .filter((o) => o.index !== m.index && o.chaseGroup === m.chaseGroup)
        .map((o) => o.index);
    }
  };
  const startChase = (r, group) => {
    const guts = Math.max(r.corrected.guts, 1);
    r.chaseActive = true;
    r.chaseGroup = group;
    r.chaseTargetAdd = (200 * guts) ** 0.708 * 0.0001;
    r.chaseAccelAdd = (160 * guts) ** 0.59 * 0.0001;
    r.trackers.chaseEpisodes = (r.trackers.chaseEpisodes ?? 0) + 1;
  };
  // 候補タイマーの蓄積（相手ごと。発動中・終了済みも含め全員分を更新する）
  for (const r of runners) {
    r.chaseCandidateTimes ??= new Map();
    if (r.finished) {
      r.chaseCandidateTimes.clear();
      continue;
    }
    const selfInStraight = r.position >= chaseZoneStart;
    const seen = new Set();
    for (const o of runners) {
      if (o.index === r.index || o.finished) continue;
      if (
        (selfInStraight || o.position >= chaseZoneStart) &&
        Math.abs(o.position - r.position) <= V1_PARAMS.proximityMeters &&
        Math.abs(o.lane - r.lane) <= V1_PARAMS.proximityLanes
      ) {
        seen.add(o.index);
        r.chaseCandidateTimes.set(
          o.index,
          (r.chaseCandidateTimes.get(o.index) ?? 0) + DT,
        );
      }
    }
    for (const key of [...r.chaseCandidateTimes.keys()]) {
      if (!seen.has(key)) r.chaseCandidateTimes.delete(key);
    }
  }
  // 開始・編入の処理（エントリー順）
  for (const r of runners) {
    if (r.chaseActive || r.finished) continue;
    if ((r.trackers?.chaseEpisodes ?? 0) > 0) continue; // 生涯1回
    if (r.hp / Math.max(r.initialHp, 1) < V1_PARAMS.chaseStartHpRatio) continue;
    const matured = [...r.chaseCandidateTimes.entries()]
      .filter(([, sec]) => sec >= V1_PARAMS.chaseSustainSec)
      .sort((a, b) => a[0] - b[0]);
    for (const [oppIdx] of matured) {
      const o = runners[oppIdx];
      if (!o || o.finished) continue;
      if (Math.abs(o.speed - r.speed) > V1_PARAMS.chaseMaxSpeedDiff) continue;
      if (o.hp / Math.max(o.initialHp, 1) < V1_PARAMS.chaseStartHpRatio) continue;
      if (!(r.rank <= upperHalf || o.rank <= upperHalf)) continue;
      if (o.chaseActive) {
        // 開始時のグループへ編入（相手のグループへ参加）
        startChase(r, o.chaseGroup);
        break;
      }
      if ((o.trackers?.chaseEpisodes ?? 0) === 0) {
        // 未経験同士で新しいグループを開始（相手は自身のタイマー
        // 成熟を待たずに編入され、候補から消費される）
        const group = chaseRace.nextGroup++;
        startChase(r, group);
        startChase(o, group);
        break;
      }
      // 相手が終了済み経験者（消費済み）の場合はこの相手では開始
      // せず、次の候補を見る（kachi の走査も候補ごとに判定して
      // 次へ進む）
    }
  }
  refreshChasePartners();
  // 終了の処理: 同グループの他メンバーが前後5m以内にいなければ終了
  for (const r of runners) {
    if (!r.chaseActive) continue;
    const members = (r.chasePartners ?? []).map((idx) => runners[idx]).filter(Boolean);
    const stillNear =
      members.length > 0
        ? members.some(
            (o) => Math.abs(o.position - r.position) <= V1_PARAMS.chaseEndGapMeters,
          )
        : runners.some(
            (o) =>
              o.index !== r.index &&
              Math.abs(o.position - r.position) <= V1_PARAMS.chaseEndGapMeters,
          );
    if (!stillNear || r.hp / Math.max(r.initialHp, 1) < V1_PARAMS.chaseEndHpRatio) {
      r.chaseActive = false;
      r.chaseTimer = 0;
    }
  }
}

// 追い比べのグループ採番（レース単位。runners 配列をキーにする）
const chaseRaceState = new WeakMap();

// ---- ポジションキープ（POS-001。2026-12-23 に SRC-013 本文と照合し、
// 従来の順位帯近似を距離ベースの移行条件へ置き換えた） ----

// 脚質の前後順（ペースアップEX の「後方脚質」判定用。前ほど小さい）
const PK_STYLE_ORDER = { "大逃げ": 0, "逃げ": 1, "先行": 2, "差し": 3, "追込": 4 };

// ペースアップ／ペースダウンの上限・下限 [m]（SRC-013）
// 係数 = 0.0008 × (距離 - 1000) + 1
export function positionKeepLimits(styleJp, distance) {
  const upperCoef = V1_PARAMS.positionKeepUpperCoef[styleJp];
  if (upperCoef == null) return null;
  const coef = 0.0008 * (distance - 1000) + 1;
  const upper = upperCoef * coef;
  const lower =
    V1_PARAMS.positionKeepLower[styleJp] *
    (V1_PARAMS.positionKeepLowerUsesCoef[styleJp] ? coef : 1);
  return { upper, lower, mid: (upper + lower) / 2, coef };
}

// 移行確率 [%]（SRC-013。A = 逃げ系のスピードアップ／追い抜き、
// B = 先行・差し・追込のペースアップ）。補正賢さは corrected.wisdom を使う
export function positionKeepProbability(wisdom, kind) {
  const log = Math.log10(0.1 * Math.max(wisdom, 1));
  return (kind === "A" ? 20 : 15) * log;
}

// スピードアップモードの発生・終了の距離閾値 [m]（SRC-013）
export function speedUpGapThreshold(styleJp, soloEscape) {
  if (styleJp === "大逃げ") return V1_PARAMS.greatEscapeSpeedUpGapMeters;
  return soloEscape
    ? V1_PARAMS.soloEscapeSpeedUpGapMeters
    : V1_PARAMS.speedUpGapMeters;
}

// 掛かり時にポジションキープ判定へ使う脚質（SRC-012「掛かった際の違い」。
// 2026-12-23 に本文で確認し、KB STYLE-001 の従来記録を訂正した）
export function drawKakariStyleJp(styleJp, u) {
  switch (styleJp) {
    case "先行":
      return "逃げ";
    case "差し":
      return u < 0.75 ? "逃げ" : "先行";
    case "追込":
      return u < 0.7 ? "逃げ" : u < 0.9 ? "先行" : "差し";
    default:
      return styleJp; // 逃げ・大逃げは変更なし
  }
}

// ペースメーカーとペースダウン免除の旧定義（POS-001、2026-12-23 に
// 本人の認識で確定したもの）:
// - 逃げ（大逃げ含む）がいる場合: その時点でのレース全体の1位が
//   ペースメーカーとなり、先行以下はそのウマ娘との距離を測る
// - 逃げが不在の場合: 最も前寄りの脚質のウマ娘全員が基準となり、
//   ペースダウン（PDM）に入らない
// v27（kachi 差分 #3、2026-12-24 本人決定 B）でペースメーカーは
// kachi 新方式（下記の updatePacemaker）へ移行したため、この関数は
// エンジンでは未使用。旧定義の記録として残す
// 戻り値: 逃げ不在時に PDM 免除となる脚質名。逃げがいる場合は null。
// 脚質構成は元の脚質（styleChange 適用後・掛かり変化は含まない）で判定する
export function pacemakerPaceDownExemptStyle(styleJps) {
  if (styleJps.some((s) => s === "逃げ" || s === "大逃げ")) return null;
  for (const s of ["先行", "差し", "追込"]) {
    if (styleJps.includes(s)) return s;
  }
  return null;
}

// ペースメーカー選定の脚質順（kachi の RunningStyle。逃げと大逃げは
// ゲーム側では同一脚質（Nige + 大逃げフラグ）として扱われる）
function kachiStyleOrder(styleJp) {
  return { "大逃げ": 1, "逃げ": 1, "先行": 2, "差し": 3, "追込": 4 }[styleJp] ?? 99;
}

// ペースメーカー選定の状態（レース単位で1つ。createPacemakerState で
// 作り、毎フレーム updatePacemaker を呼ぶ）
export function createPacemakerState() {
  return {
    horseIndex: null, // 現在のペースメーカー（未選定は null）
    section: 0, // 最後の再選定時に全体1位がいたセクション
    sectionPickIndex: null, // セクション選定で選ばれた最前脚質の先頭
    notMostForwardCount: 0, // 再選定で「全体1位が最前脚質でない」を見た回数
    leaderSection: 0, // リーダーがペースメーカーのときの、そのペースメーカーのセクション
    overriding: false, // リーダーへの切替中か
  };
}

// ペースメーカーの選定（POS-001、v27 で kachi 新方式へ移行。本人決定
// 2026-12-24、チェックリスト #3 / pacemaker-kachi-experiment）。ゲーム側
// pacemaker.rs（2026-07更新以降の方式）の移植:
// - 基本は最前脚質（逃げ系を最前とする脚質順）の先頭1頭。ペースメーカー
//   は常に1頭だけ
// - 再選定は全体1位が新しいセクションへ進入したときだけ（セクション
//   1〜10。初回の選定は数えない）
// - 再選定のたびに「全体1位が最前脚質でない」回数を数え、閾値（2回）に
//   達していて別脚質が先行中なら、レースリーダーがペースメーカーに
//   なる。カウントのリセットは、閾値到達後の再選定で最前脚質が再び
//   先行した場合にのみ起こる（閾値未満ではカウントは保持される）
// - 切替が終わるフレームでは、セクション選定はその時点の最前脚質の
//   先頭へ即座に取り直される
// - 切替中、再選定の合間は、ペースメーカー（リーダー）は自身が新しい
//   セクションへ進入したときだけ現在のリーダーへ交代する
// 戻り値: 現在のペースメーカー（ランナー）。候補がいなければ null
export function updatePacemaker(state, runners, d) {
  if (runners.length === 0) return null;
  const most = Math.min(...runners.map((o) => kachiStyleOrder(o.styleJp)));
  // 最前脚質の先頭（前フレーム順位 = フレーム開始時点の順位で最前）
  const cand = runners
    .filter((o) => kachiStyleOrder(o.styleJp) === most)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || b.position - a.position || a.index - b.index)[0];
  if (!cand) return null;
  const lead = [...runners].sort(
    (a, b) => (a.rank ?? 0) - (b.rank ?? 0) || b.position - a.position || a.index - b.index,
  )[0];
  const notMost =
    state.horseIndex != null && kachiStyleOrder(lead.styleJp) !== most;
  // セクション番号は sectionAt（1始まり）で、kachi の calc_section と
  // 一致する（再選定の上限 PositionKeepEndSection=10 も1始まり）
  const sec = sectionAt(lead.position, d);
  const threshold = V1_PARAMS.pacemakerChangeCount;
  const repick =
    state.horseIndex == null ||
    (sec > state.section && sec <= V1_PARAMS.positionKeepEndSection);
  if (repick) {
    state.section = sec;
    if (notMost) {
      state.notMostForwardCount += 1;
    } else if (state.notMostForwardCount >= threshold) {
      state.notMostForwardCount = 0;
    }
    if (state.sectionPickIndex == null || !notMost) {
      state.sectionPickIndex = cand.index;
    }
  }
  const leaderOverride = notMost && state.notMostForwardCount >= threshold;
  if (state.overriding && !leaderOverride) {
    state.sectionPickIndex = cand.index;
  }
  state.overriding = leaderOverride;
  const prev = state.horseIndex;
  state.horseIndex = leaderOverride ? lead.index : state.sectionPickIndex;
  // 切替中の再選定の合間: ペースメーカーは自身が新セクションへ進入
  // したときだけ現在のリーダーへ交代する
  if (leaderOverride && !repick && prev != null && prev !== state.sectionPickIndex) {
    const p = runners[prev];
    if (p && sectionAt(p.position, d) > state.leaderSection) {
      state.leaderSection = sectionAt(p.position, d);
    } else {
      state.horseIndex = prev;
    }
  }
  if (repick && state.horseIndex !== prev && state.horseIndex != null) {
    const h = runners[state.horseIndex];
    if (h) state.leaderSection = sectionAt(h.position, d);
  }
  return runners[state.horseIndex] ?? null;
}

// 現在のペースメーカー（選定済みの場合のみ）。state は
// createPacemakerState の戻り値
export function currentPacemaker(runners, state) {
  if (!state || state.horseIndex == null) return null;
  return runners[state.horseIndex] ?? null;
}

// ポジションキープ判定に使う脚質（掛かり中は SRC-012 の変化後の脚質）
function pkEffectiveStyle(o) {
  return o.kakariActive ? (o.kakariStyleJp ?? o.styleJp) : o.styleJp;
}

// ペースメーカーの集合（v27 以降は常に1頭以下）。state は
// createPacemakerState の戻り値で、updatePacemaker で毎フレーム
// 更新されているもの。旧定義（本人の確定定義: 逃げがいれば全体1位、
// 逃げ不在なら最前脚質の全員）は v27 の kachi 新方式への移行で
// 差し替えた（POS-001、チェックリスト #3）
export function findPacemakers(runners, state = null) {
  const pm = currentPacemaker(runners, state);
  return pm ? [pm] : [];
}

// ペースアップEX の発生条件（先行・差し・追込）: ペースメーカーが、
// 自分の脚質より後方脚質か。後方判定に使う脚質は、自分・ペース
// メーカー双方とも掛かり反映後の脚質（pkEffectiveStyle）で揃える
// （judgePositionKeep の styleJp と同じ基準）
export function pacemakerRearward(runners, self, state = null) {
  const pm = currentPacemaker(runners, state);
  if (!pm || pm.index === self.index) return false;
  const selfOrder = PK_STYLE_ORDER[pkEffectiveStyle(self)] ?? 99;
  return (PK_STYLE_ORDER[pkEffectiveStyle(pm)] ?? 99) > selfOrder;
}

// ペースアップEX の発生条件（逃げ・大逃げ。SRC-013 の逃げの表）:
// 自身より後方脚質のウマ娘が前の順位にいるか（ペースメーカーかどうか
// は問わない）。脚質は自分・相手ともに掛かり反映後の脚質
// （pkEffectiveStyle）で揃える（pacemakerRearward と同じ基準）。
// 終了条件の hasRearwardAhead（updatePositionKeep 内）も、v19 の案B
// （本人決定 2026-12-24）で相手を有効脚質で見るよう統一したため、
// 現在はこの関数と同一の算出になる
export function rearwardStyleAhead(runners, self) {
  const selfOrder = PK_STYLE_ORDER[pkEffectiveStyle(self)] ?? 99;
  return runners.some(
    (o) =>
      o.index !== self.index &&
      o.position > self.position &&
      (PK_STYLE_ORDER[pkEffectiveStyle(o)] ?? 99) > selfOrder,
  );
}

// 移行判定（純粋関数）。s の各値は呼び出し側で算出する
// 戻り値: { mode, factor, endGap } | null（移行なし）
export function judgePositionKeep(s) {
  // ペースアップEX は最優先。発生条件は SRC-013 の原文どおり脚質で
  // 出し分ける（2026-12-24 に本人の決定で案Aを実装。v13 の適正化は
  // 先行・差し・追込の表のペースメーカー文面を全脚質へ一律適用して
  // おり、逃げ・大逃げについては原文より発動が狭かった）:
  // - 逃げ・大逃げ: 自身より後方脚質のウマ娘が前の順位にいること
  //   （s.rearwardStyleAhead。呼び出し側の rearwardStyleAhead が算出）
  // - 先行・差し・追込: ペースメーカーの脚質が自分の脚質より後方で
  //   あること（s.pacemakerRearward）
  // 終了条件は従来どおり両脚質共通で hasRearwardAhead 側で見る
  const exTriggered =
    s.styleJp === "逃げ" || s.styleJp === "大逃げ"
      ? s.rearwardStyleAhead
      : s.pacemakerRearward;
  if (exTriggered) {
    return { mode: "paceUpEx", factor: V1_PARAMS.paceUpExFactor, endGap: null };
  }
  if (s.styleJp === "逃げ" || s.styleJp === "大逃げ") {
    if (s.groupRank === 1) {
      // スピードアップ: 全体1位、または逃げ脚質の先頭であること
      // （v27、kachi 差分 #22。従来は全体1位のみ）。判定に使う差は
      // 1つ下の順位との差で、2位との差が閾値以内
      const thr = speedUpGapThreshold(s.styleJp, s.soloEscape);
      if (s.gapToSecond != null && s.gapToSecond <= thr) {
        const p = s.kakariActive ? 100 : positionKeepProbability(s.wisdom, "A");
        if (s.uProb * 100 < p) {
          return { mode: "speedUp", factor: V1_PARAMS.escapeSpeedUpFactor, endGap: null };
        }
      }
      return null;
    }
    // 追い抜き: 同脚質（大逃げ含む、掛かりの変化は含まない）内で2位以下
    if (s.groupRank != null && s.groupRank >= 2) {
      const p = s.kakariActive ? 100 : positionKeepProbability(s.wisdom, "A");
      if (s.uProb * 100 < p) {
        return { mode: "overtake", factor: V1_PARAMS.overtakeFactor, endGap: null };
      }
    }
    return null;
  }
  const limits = positionKeepLimits(s.styleJp, s.distance);
  if (!limits) return null;
  if (s.gapToLeader >= limits.upper) {
    // ペースアップ: 1位との差が上限以上
    const p = s.kakariActive ? 100 : positionKeepProbability(s.wisdom, "B");
    if (s.uProb * 100 < p) {
      return {
        mode: "paceUp",
        factor: V1_PARAMS.paceUpFactor,
        endGap: limits.lower + s.uGap * (limits.upper - limits.lower),
      };
    }
    return null;
  }
  if (
    s.gapToLeader < limits.lower &&
    !s.speedSkillActive &&
    !s.speedUpEffectActive &&
    s.rank !== 1 &&
    !s.paceDownExempt
  ) {
    // ペースダウン: ペースメーカーとの差が下限未満で、速度アップ効果
    // （目標速度アップ／現在速度アップのいずれか。現在速度アップも
    // 含める点は v27 の #5 細部）が発動していない。確率100%。終了距離は
    // 序盤が [下限, 上限]、中盤が [下限, 中間]。全体1位自身は対象外。
    // ペースメーカー本人は PDM 免除（paceDownExempt。v27 以降は
    // ペースメーカー1頭のみが免除される。チェックリスト #3/#5）
    const hi = s.phaseMid ? limits.mid : limits.upper;
    return {
      mode: "paceDown",
      factor: V1_PARAMS.paceDownFactor[s.phaseMid ? 1 : 0],
      endGap: limits.lower + s.uGap * (hi - limits.lower),
    };
  }
  return null;
}

// 終了判定（純粋関数）。s.styleJp はモード開始時点の判定脚質、
// s.isGreatEscape は元の脚質が大逃げか（進捗の共通終了条件用）
export function positionKeepEndMet(s) {
  // 共通: コースの1/24（大逃げは3/24）を進んだら強制終了（SRC-013）
  const progressLimit = (s.distance * (s.isGreatEscape ? 3 : 1)) / 24;
  if (s.progressed >= progressLimit) return true;
  switch (s.mode) {
    case "paceUpEx":
      return !s.hasRearwardAhead;
    case "speedUp":
      // 1つ下の順位との差が閾値以上。下に誰もいなければ終了
      return s.gapToSecond == null || s.gapToSecond >= s.speedUpGap;
    case "overtake":
      // 同脚質内で1位になる、または同脚質2位との差が閾値以上
      return (
        s.groupRank === 1 ||
        (s.gapToGroupSecond != null &&
          s.gapToGroupSecond >=
            (s.styleJp === "大逃げ"
              ? V1_PARAMS.greatEscapeOvertakeEndGapMeters
              : V1_PARAMS.overtakeEndGapMeters))
      );
    case "paceUp":
      return s.gapToLeader <= s.endGap;
    case "paceDown":
      // v27（#5 細部）: 自分がペースメーカーになったら終了する。
      // 速度アップ効果の判定は開始条件と揃え、現在速度アップも含める
      return (
        s.isPacemaker ||
        s.speedSkillActive ||
        s.speedUpEffectActive ||
        s.gapToLeader >= s.endGap
      );
    default:
      return true;
  }
}

// 同脚質グループのキー（逃げ・大逃げは同一グループ。SRC-013）
function pkGroupKey(styleJp) {
  return styleJp === "逃げ" || styleJp === "大逃げ" ? "逃げ系" : styleJp;
}

// 単逃げ判定（元の脚質で数える）。v27（kachi 差分 #4-(a)）で数え方を
// 変更: 大逃げを除いた純粋な逃げが1人のとき単逃げとする（従来は
// 逃げ＋大逃げの合計が1人）。ゲーム側の EndDistanceDiffOne の適用条件
// （大逃げを除く逃げの頭数 == 1）と一致する
export function isSoloEscape(runners) {
  return runners.filter((o) => o.styleJp === "逃げ").length === 1;
}

function endPositionKeepMode(r) {
  r.pkMode = null;
  r.pkFactor = 1;
  r.pkUntil = -1;
  r.pkEndGap = null;
}

// ポジションキープ（POS-001）。pmState はペースメーカー選定の状態
// （createPacemakerState）で、呼び出し側が毎フレーム updatePacemaker
// を済ませてから渡す。省略時はペースメーカーなしとして扱う
// （距離基準は全体1位との差にフォールバックする）
export function updatePositionKeep(r, runners, time, d, pmState = null) {
  if (r.finished) {
    if (r.pkMode) endPositionKeepMode(r);
    return;
  }
  if (!r.started) return;
  const inZone =
    r.position >= d * V1_PARAMS.positionKeepZone[0] &&
    r.position <= d * V1_PARAMS.positionKeepZone[1];
  // 判定に使う脚質（掛かり中は SRC-012 の変化後の脚質）
  const effStyle = r.kakariActive ? (r.kakariStyleJp ?? r.styleJp) : r.styleJp;
  const leaderPos = Math.max(...runners.map((o) => o.position));
  // 距離の基準（v27、#3 移行）: 全体1位との差ではなく、ペースメーカー
  // との差で測る（judgePositionKeep / positionKeepEndMet の gapToLeader
  // 引数にはこの値を渡す）。ペースメーカーが自分なら差は0
  const pacemaker = currentPacemaker(runners, pmState);
  const gapToLeader = Math.max((pacemaker ? pacemaker.position : leaderPos) - r.position, 0);
  const isPacemaker = pacemaker != null && pacemaker.index === r.index;
  const below = runners
    .filter((o) => o.index !== r.index && o.position < r.position)
    .sort((a, b) => b.position - a.position)[0];
  // 1つ下の順位との差（v27 の #22 で、全体1位でない逃げ脚質の先頭も
  // スピードアップに入るため、順位によらず算出する。全体1位のときの
  // 値は従来と同一）
  const gapToSecond = below ? r.position - below.position : null;
  // hasRearwardAhead はペースアップEX の終了条件専用。
  // 発生条件は脚質で出し分ける（v16、案A）: 逃げ・大逃げは
  // rearwardStyleAhead、先行・差し・追込は pacemakerRearward。
  // 終了条件の相手の脚質も、発生条件と揃えて掛かり反映後
  // （pkEffectiveStyle）で見る（案B、v19。本人決定 2026-12-24。
  // POS-001 の統一方針「後方判定に使う脚質は自分・ペースメーカー
  // 双方とも掛かり反映後」の取り残しの解消。v18 までは相手だけ
  // 元の脚質で見ていた）。このため現在の算出は rearwardStyleAhead
  // と同一になる
  const hasRearwardAhead = runners.some(
    (o) =>
      o.index !== r.index &&
      o.position > r.position &&
      (PK_STYLE_ORDER[pkEffectiveStyle(o)] ?? 99) > (PK_STYLE_ORDER[effStyle] ?? 99),
  );
  const isPacemakerRearward = pacemakerRearward(runners, r, pmState);
  const isRearwardStyleAhead = rearwardStyleAhead(runners, r);
  // 同脚質グループ内の順位と、同脚質2位との差（掛かりの変化は含まない）
  const group = runners
    .filter((o) => pkGroupKey(o.styleJp) === pkGroupKey(r.styleJp))
    .sort((a, b) => b.position - a.position);
  const groupRank = group.findIndex((o) => o.index === r.index) + 1;
  let gapToGroupSecond = null;
  if (group.length >= 2 && groupRank >= 2) {
    const ref = groupRank === 2 ? group[0] : group[1];
    gapToGroupSecond = Math.abs(ref.position - r.position);
  }
  // 自身の速度スキル（目標速度アップ）が発動中か
  const speedSkillActive = r.effects.some(
    (e) =>
      e.sourceIndex === r.index &&
      e.kind === "targetSpeed" &&
      e.value > 0 &&
      time < e.until,
  );
  // 自身の現在速度アップ効果が発動中か（v27、#5 細部: ペースダウンの
  // 開始ブロック・終了条件は目標速度アップと現在速度アップの両方を
  // 見る。ゲーム側 has_speed_up_skill_value と同じ対象範囲）
  const currentSpeedSkillActive = r.effects.some(
    (e) =>
      e.sourceIndex === r.index &&
      e.kind === "currentSpeed" &&
      !e.instant &&
      e.value > 0 &&
      time < e.until,
  );
  const soloEscape = isSoloEscape(runners);
  // ペースダウン免除（v27、#3 移行）: ペースメーカー本人のみ。
  // 旧定義（逃げ不在時に最前脚質の全員が免除）は差し替えた
  const paceDownExempt = isPacemaker;

  if (r.pkMode) {
    // モード中は終了条件だけを毎フレーム監視し、新規判定はしない
    const ended =
      !inZone ||
      positionKeepEndMet({
        mode: r.pkMode,
        styleJp: r.pkStyleJp ?? effStyle,
        isGreatEscape: r.styleJp === "大逃げ",
        progressed: r.position - r.pkStartPos,
        distance: d,
        gapToLeader,
        gapToSecond,
        groupRank,
        gapToGroupSecond,
        hasRearwardAhead,
        speedSkillActive,
        speedUpEffectActive: currentSpeedSkillActive,
        isPacemaker,
        endGap: r.pkEndGap,
        speedUpGap: speedUpGapThreshold(r.pkStyleJp ?? effStyle, soloEscape),
      });
    if (ended) {
      endPositionKeepMode(r);
      // 固定周期グリッド（案B、v19。本人決定 2026-12-24）: 判定時計は
      // モード中も進み続ける。周期の錨は「最後のモード移行判定」から
      // 2秒刻み（SRC-013 の注記※2「実際には最後のモード移行判定から
      // 2秒後であり、PDM解除から2秒後という訳ではない」）。モード中に
      // 過ぎたグリッド点はここで読み飛ばし、終了後の再判定は次の
      // グリッド点まで待つ。v18 まではモード中は時計が止まり、終了した
      // 同一フレームで即再判定・再突入が起こり得た
      while (r.pkNextCheck <= time) {
        r.pkNextCheck += V1_PARAMS.positionKeepIntervalSec;
      }
    } else return;
  }
  if (!inZone) return;
  if (time < r.pkNextCheck) return;
  // 移行したかに関わらず、次の判定まで2秒のクールタイム（SRC-013）
  r.pkNextCheck = time + V1_PARAMS.positionKeepIntervalSec;
  const judged = judgePositionKeep({
    styleJp: effStyle,
    kakariActive: r.kakariActive,
    rank: r.rank,
    groupRank,
    gapToLeader,
    gapToSecond,
    pacemakerRearward: isPacemakerRearward,
    rearwardStyleAhead: isRearwardStyleAhead,
    speedSkillActive,
    speedUpEffectActive: currentSpeedSkillActive,
    phaseMid: r.position >= (d * 4) / 24,
    distance: d,
    wisdom: r.corrected.wisdom,
    soloEscape,
    paceDownExempt,
    uProb: r.streams.positionKeep(),
    uGap: r.streams.positionKeep(),
  });
  if (judged) {
    r.pkMode = judged.mode;
    r.pkFactor = judged.factor;
    r.pkUntil = Infinity; // 終了条件を満たすまで継続する
    r.pkStartPos = r.position;
    r.pkEndGap = judged.endGap;
    r.pkStyleJp = effStyle;
    // レーン移動の通常モード規則（SRC-018）が参照するモード名を残す
  }
}

// 位置取り調整・リード確保（POS-001、区間 10/24〜15/24、周期3秒）
export function updatePacing(r, runners, time, d) {
  if (r.finished || !r.started) return;
  // RACE-005: セクション16到達で中盤温存を解除する
  if (r.staminaKeepTrial && r.staminaKeeping && r.position >= d * V1_PARAMS.staminaKeepReleaseRatio) {
    r.staminaKeeping = false;
  }
  if (r.position < (d * 10) / 24 || r.position > (d * 15) / 24) return;
  if (time < r.pacingNext) return;
  r.pacingNext = time + V1_PARAMS.positionAdjustCycleSec;
  const distCoef = Math.min(Math.max((d / 2600) * 1.2, 0.3), 1.2);
  const corr = r.corrected;
  // RACE-005: 位置取り調整の判定タイミングで中盤
  // 温存を判定する。温存中は位置取り調整（非1位の分岐）を行わない。
  // リード確保（1位の分岐）は umasim でも別判定のため抑止しない
  const staminaKeepingNow =
    r.staminaKeepTrial && r.position >= d * V1_PARAMS.staminaKeepZoneStartRatio
      ? judgeStaminaKeep(r)
      : r.staminaKeeping;
  if (r.rank === 1) {
    const hpCoef = { "大逃げ": 1.2, "逃げ": 1.0, "先行": 0.8, "差し": 0.8, "追込": 0 }[r.styleJp] ?? 0;
    const speedCoef = { "大逃げ": 0.2, "逃げ": 1.0, "先行": 1.0, "差し": 0.8, "追込": 0 }[r.styleJp] ?? 0;
    if (speedCoef > 0 && r.streams.pacing() < V1_PARAMS.leadSecureRate) {
      // リード確保の調整（2026年日本版、v35。KB POS-003）: 作戦
      // 「逃げ」（大逃げ取得者を除く）が発動し、近くに同じく逃げ
      // （大逃げ取得者を除く）がいない場合、速度上昇量を 4.0 倍に
      // する（umasim 作者モデルの secureLeadNigeBoost 逃げ=4.0）。
      // 自前の脚質は大逃げが独立した styleJp のため、styleJp が
      // 「逃げ」の個体はそのまま「大逃げ取得者を除く逃げ」に一致
      // し、数え上げ側も styleJp「逃げ」だけを見ることで大逃げを
      // 除外できる。「近く」の定量定義は未決着のため、自前の近接
      // 基準（追い比べ・位置取り争いと共通の前後3m・横4.5ウマ幅、
      // proximityMeters / proximityLanes）を使う仮定とした。
      // 大逃げ自身は公式の調整対象外のため現行維持（倍率を掛け
      // ない）。umasim の表の大逃げ 7.0（脚質係数込みで実効1.4倍
      // 相当）は、単独走行＋仮想リーダーのエミュレータで「相手側
      // が大逃げである場合」を表す値と読み、自前の複数頭モデル
      // では採用しない
      let boost = 1;
      if (r.styleJp === "逃げ") {
        const nearRival = (runners ?? []).some(
          (o) =>
            o.index !== r.index &&
            !o.finished &&
            o.styleJp === "逃げ" &&
            Math.abs(o.position - r.position) <= V1_PARAMS.proximityMeters &&
            Math.abs(o.lane - r.lane) <= V1_PARAMS.proximityLanes,
        );
        if (!nearRival) boost = V1_PARAMS.leadSecureSoloEscapeBoost;
      }
      r.pacingAdd = Math.sqrt(Math.max(corr.guts, 0) / 2000) * 0.3 * speedCoef * boost;
      if (boost > 1) r.pacingBoostActivations = (r.pacingBoostActivations ?? 0) + 1;
      r.pacingUntil = time + V1_PARAMS.positionAdjustActiveSec;
      r.hp -= 20 * hpCoef * distCoef;
    }
  } else {
    const hpCoef = { "大逃げ": 1.5, "逃げ": 1.2, "先行": 1.0, "差し": 1.0, "追込": 1.0 }[r.styleJp] ?? 1;
    const speedCoef = r.styleJp === "大逃げ" ? 0.2 : r.styleJp === "逃げ" ? 0.8 : 1.0;
    if (!staminaKeepingNow && r.streams.pacing() < V1_PARAMS.positionAdjustConditionRate) {
      r.pacingAdd =
        (Math.sqrt(Math.max(corr.power, 0) / 1500) * 2.0 + (Math.max(corr.guts, 0) / 3000) ** 0.2) *
        0.1 *
        speedCoef;
      r.pacingUntil = time + V1_PARAMS.positionAdjustActiveSec;
      r.hp -= 20 * hpCoef * distCoef;
    }
  }
}

// ---- 足を貯める／脚色十分（CHARGE-001、v27 で新規実装。kachi 差分
// #13〜#15。ゲーム側の Conserve Power 機構で、ウマ娘スクール等では
// 取り上げられていない、ゲーム側アップデートで追加された機構。
// パラメータ実値はゲーム側 race_paramdefine.json の ConservePower） ----

// 距離種別（ゲーム側 DistanceType）: 1=短距離（〜1400m）、2=マイル
// （〜1800m）、3=中距離（〜2400m）、4=長距離（それ以上）。
// スキル条件の distanceCategory（中距離は〜2500m）とは境界が異なる
export function chargeDistanceType(distance) {
  if (distance <= 1400) return 1;
  if (distance <= 1800) return 2;
  if (distance <= 2400) return 3;
  return 4;
}

// PowerStat（CHARGE-001）: 基礎パワー + 0.5 × max(素パワー − 1200, 0)
// + スキルのパワー加算。エンジンでは「基礎パワー + スキル加算」=
// 補正パワー（corrected.power、パッシブ加算込み）として、
// PowerStat = corrected.power + 0.5 × max(素パワー − 1200, 0) とする。
// この値が 1200 超の個体だけが足を貯める対象になる
export function chargePowerStat(runner) {
  const rawPower = runner.stats?.power ?? 0;
  return runner.corrected.power + 0.5 * Math.max(rawPower - 1200, 0);
}

// 足を貯めるの毎フレーム更新（CHARGE-001）:
// - 蓄積はポジションキープ終了距離（セクション10末 = 距離の10/24）
//   まで。秒の整数単位でのみ蓄積する（1秒分のタイマーが満ちるごとに
//   加算。加算量はそのフレームのモードで決まる: ペースダウン中 6.7／
//   モードなし 4.2、いずれも ×脚質係数）
// - 掛かり中・位置取り争い中・ペースダウン以外のポジションキープ
//   モード中はブロックされ、タイマーリセット＋クールダウン1.5秒を
//   再スタートする（ブロックのたびに再スタート）。クールダウンが
//   尽きたフレームは蓄積可能
// - 減少: 位置取り争いの開始で蓄積 ×0.95・活性係数 ×0.98（開始処理
//   startDispute 側で適用）、掛かりの開始で蓄積 ×0.8・活性係数 ×0.8
//   （ここで立ち上がりを検出して適用）
// - 解放はラストスパート開始フレーム。持続 = 蓄積 × √距離 × 距離
//   種別係数 / 1450（0.2秒未満は不発）。加速度 = √((PowerStat − 1200)
//   × 130) × 0.001 × 脚質×距離種別係数 × 活性係数。解放フレームから
//   適用され、持続は duration + 1フレーム（chargeUntil に DT を足す）
export function updateChargeUp(r, time, d) {
  if (!r.chargeActive || r.finished || !r.started) return;
  if (!r.chargeReleased) {
    const inSpurtNow = !!(r.spurt && r.position >= r.spurt.startPos);
    if (inSpurtNow) {
      r.chargeReleased = true;
      const dtIndex = chargeDistanceType(d) - 1;
      const duration =
        (r.chargeConserved * Math.sqrt(d) * V1_PARAMS.chargeActivityTimeCoef[dtIndex]) /
        V1_PARAMS.chargeReleaseDurationCoef;
      if (duration >= V1_PARAMS.chargeReleaseThresholdSec) {
        const styleDist =
          V1_PARAMS.chargeAccelStyleDistCoef[r.styleJp]?.[dtIndex] ?? 1;
        r.chargeAccelValue =
          Math.sqrt(Math.max(r.chargePowerStat - 1200, 0) * 130) *
          0.001 *
          styleDist *
          r.chargeActivityCoef;
        r.chargeUntil = time + duration + DT;
      }
      return;
    }
    // 掛かり開始の立ち上がりで減少（CHARGE-001、Mode=4）
    if (r.kakariActive && !r.chargeKakariPrev) {
      r.chargeConserved *= V1_PARAMS.chargeDecreaseKakari.power;
      r.chargeActivityCoef *= V1_PARAMS.chargeDecreaseKakari.activity;
    }
    r.chargeKakariPrev = r.kakariActive;
    const blocked =
      r.kakariActive ||
      time < r.disputeUntil ||
      (r.pkMode != null && r.pkMode !== "paceDown");
    if (blocked) {
      r.chargeCooldown = V1_PARAMS.chargeCooldownSec;
      r.chargeBankTimer = 0;
      return;
    }
    if (r.chargeCooldown > 0) r.chargeCooldown -= DT;
    if (r.chargeCooldown > 0 || r.position >= (d * 10) / 24) return;
    r.chargeBankTimer += DT;
    if (r.chargeBankTimer >= 1.0) {
      r.chargeBankTimer -= 1.0;
      const per =
        (r.pkMode === "paceDown"
          ? V1_PARAMS.chargeIncreasePaceDown
          : V1_PARAMS.chargeIncreaseNone) *
        (V1_PARAMS.chargeStyleCoef[r.styleJp] ?? 1);
      r.chargeConserved += per;
    }
  }
}

// 内側移動補正（目標速度版、SPEED-001、v12）: このフレームで加算すべき
// 補正値 [m/s] を返す（条件を満たさなければ 0）。
// 発生条件: 序盤（フェーズ0）・コーナー区間内・レーン距離が
// 0.12コース幅以上・内側が空いていること。
// 「内側が空いている」は、レーン目標決定で使う内側ブロック判定を流用する:
// 前ブロック台形（前方2m以内・横幅の半値は前後距離で 0.75→0.3 ウマ幅、
// inFrontBlock）の中に、自分より内側のレーンにいる他個体が1頭もいないこと。
// 加算値 = r.innerLaneRandom（レース前に個体ごとに1回抽選した
// random(0, 0.1)）+ 脚質補正。lane_move の方向係数とは別物
export function innerLaneCorrection(r, runners, course) {
  if (r.innerLaneRandom == null) return 0;
  if (phaseAtRatio(r.position / course.distance) !== 0) return 0;
  const onCorner = cornerSegments(course).some(
    (s) => r.position >= s.startM && r.position < s.endM,
  );
  if (!onCorner) return 0;
  if (r.lane / V1_PARAMS.courseWidthLanes < V1_PARAMS.innerLaneMinLaneCourse) return 0;
  for (const o of runners) {
    if (o.index === r.index || o.finished) continue;
    if (o.lane < r.lane && inFrontBlock(o.position - r.position, Math.abs(o.lane - r.lane))) {
      return 0;
    }
  }
  return r.innerLaneRandom + (V1_PARAMS.innerLaneStyleBonus[r.input.runningStyle] ?? 0);
}

// 1フレーム分の移動を計算する（フレーム開始時点の状態に基づく）
// フレーム更新は同期型（全頭の移動を同一スナップショットから計算し
// 一斉に適用する）であり、ゲーム側の逐次型に対する近似である
// （v27 で明記、kachi 差分 #1・案A。逐次化の実験では統計量に系統差は
// 検出されなかった。frame-order-seq-experiment-2026-12-24.md）。
// 各フェーズの反復順はプリセット登録順（runners 配列順）であり、
// これを「エントリー順」と定義する。枠番は更新順には使わない
function computeMove(r, runners, time, ctx) {
  const { course } = ctx;
  const d = course.distance;
  if (r.finished) return null;
  if (!r.started) return { speed: 0, position: r.position, lane: r.lane, hp: r.hp };
  const ratio = r.position / d;
  const phaseIdx = phaseAtRatio(ratio);
  const isFinal = phaseIdx >= 2;

  // 賢さ乱数は区間（距離の1/24）ごとに引き直す（SPEED-001）
  const wisdomSeg = Math.min(23, Math.floor(r.position / (d / 24)));
  if (r.wisdomSegment !== wisdomSeg) {
    r.wisdomSegment = wisdomSeg;
    const [lo, hi] = wisdomRandomBounds(r.corrected.wisdom);
    r.wisdomRatio = lo + r.streams.wisdomRatio() * (hi - lo);
  }

  if (isFinal && !r.spurt) {
    const judged = judgeSpurt(r, r.wisdomRatio, r.streams.spurt);
    if (judged) r.spurt = judged;
    // 観測専用: 温存（judgeSpurt 不成立＝終盤速度のまま走る）が一度でも
    // 起きたかを記録する。乱数・挙動には一切影響しない
    else r.spurtConserveObserved = true;
  }
  const inSpurtNow = !!(r.spurt && r.position >= r.spurt.startPos);
  if (inSpurtNow && !r.inSpurt) r.frameEvents.lastSpurtStart = true;
  r.inSpurt = inSpurtNow;
  r.spurtFastest = r.spurt?.fastest ?? false;

  let target;
  if (r.inSpurt) {
    target = r.spurt.speed;
  } else {
    const styleFactor = COEFFICIENTS.speedStyleFactor[r.input.runningStyle][phaseIdx];
    const distanceAptitude = COEFFICIENTS.aptitudeFactor[r.input.aptitudes.distance];
    target = r.baseSpeed * styleFactor + r.wisdomRatio * r.baseSpeed;
    // スピード項 sqrt(500×補正スピード)×距離適性×0.002 は終盤
    // （End/LastSpurt）のみ加算する（SPEED-001 / DEF-001）。
    // v28（2026-12-25 本人決定、案2候補1の要因A）: 従来はフェーズを
    // 問わず常時加算しており、中盤の巡航速度がゲーム式より約
    // +1.9 m/s 膨らんでいた（スタミナモジュールは従来から終盤のみ）
    if (isFinal) {
      target +=
        Math.sqrt(500 * Math.max(r.corrected.speed, 0)) * distanceAptitude * 0.002;
    }
  }

  let ts = 0;
  let cs = 0;
  let accelAdd = 0;
  let latAdd = 0;
  let laneFix = null; // targetLane 効果による目標レーン固定 [ウマ幅]（SRC-018）
  const ownLateralKeys = [];
  let ownAccel = null; // 自分が自分に付けた加速度成分（スキルキー → 合計）
  let buffRateThisFrame = null; // 賢さ強化の観測用（このフレームの自前倍率）
  for (const e of r.effects) {
    if (!e.instant && time >= e.until) continue;
    // 賢さ1200超のスキル強化（v35、SKILL-015）: 印付きの持続効果は、
    // 基礎値へ「効果の発生源の現在フェーズで決まる倍率」を毎フレーム
    // 掛けた値を実効値とする（発動中もフェーズが進めば係数が変わる）
    let v = e.value;
    if (e.wisdomBuff) {
      const src = runners[e.sourceIndex];
      if (src) {
        const rate = wisdomSkillBuffRate(src);
        v = e.value * (1 + rate);
        if (e.sourceIndex === r.index && rate > 0) buffRateThisFrame = rate;
      }
    }
    if (e.kind === "targetSpeed") ts += v;
    else if (e.kind === "currentSpeed") {
      if (!e.instant) cs += v;
    } else if (e.kind === "accel") accelAdd += v;
    else if (e.kind === "lateralSpeed") {
      latAdd += v;
      if (e.sourceIndex === r.index && v > 0) ownLateralKeys.push(e.sourceKey);
    } else if (e.kind === "targetLane") {
      laneFix = e.value;
    }
    // 積分型の帰属（v2）: 自分が自分に付けた正の速度成分だけを数える。
    // ここは読み取り専用の集計で、上の物理計算（ts/cs/accelAdd）には影響しない
    if (e.sourceIndex === r.index && v > 0) {
      if (e.kind === "targetSpeed" || (e.kind === "currentSpeed" && !e.instant)) {
        // 持続的な速度上乗せは、そのまま時間積分する（妨害がなければ稼げた距離）
        addIntegral(r, e.sourceKey, v * DT);
      } else if (e.kind === "accel") {
        ownAccel ??= new Map();
        ownAccel.set(e.sourceKey, (ownAccel.get(e.sourceKey) ?? 0) + v);
      }
    }
  }
  if (buffRateThisFrame != null) {
    r.wisdomBuffRateSum = (r.wisdomBuffRateSum ?? 0) + buffRateThisFrame;
    r.wisdomBuffFrames = (r.wisdomBuffFrames ?? 0) + 1;
  }

  if (time < r.pkUntil) target *= r.pkFactor;
  if (time < r.pacingUntil) target += r.pacingAdd;
  if (time < r.disputeUntil) target += disputeSpeedAdd(r.corrected.guts);
  if (r.chaseActive) {
    target += r.chaseTargetAdd;
    accelAdd += r.chaseAccelAdd;
  }
  // 足を貯める／脚色十分の解放ブースト（CHARGE-001、v27）: 解放フレーム
  // から加速度として加算され、持続は duration + 1フレーム
  if (r.chargeAccelValue > 0 && time < r.chargeUntil) {
    accelAdd += r.chargeAccelValue;
  }
  const slopePctNow = slopePercentAt(course, r.position);
  if (r.downhillActive) {
    target += downhillSpeedAdd(slopePctNow);
  }
  // 上り坂補正（SPEED-001、v28 で実装。案2候補1の要因E）:
  // 目標速度 -= |勾配%| × 200 / 補正パワー（ゲーム側
  // UpSlopeAddSpeedVal1=200）。加速度係数の低下は加速度計算側で扱う
  if (slopePctNow > 0) {
    target -= (slopePctNow * 200) / Math.max(r.corrected.power, 1);
  }
  // レーン移動スキル発動中にレーン移動した次のフレームは目標速度が上がる
  // （SRC-024: sqrt(0.0002 × 補正パワー) m/s。移動していない間は上がらない）
  let laneMoveBonus = 0;
  if (latAdd > 0 && r.laneMovedPrevFrame) {
    laneMoveBonus = laneMoveTargetSpeedBonus(r.corrected.power);
    // 積分型の帰属: 自分が付けた lateralSpeed スキルへ均等に分ける
    if (ownLateralKeys.length) {
      for (const k of ownLateralKeys) addIntegral(r, k, (laneMoveBonus * DT) / ownLateralKeys.length);
    }
  }
  // 内側移動補正（目標速度版、SPEED-001、v12）: 目標速度 =
  // 基準目標速度 × ポジションキープ補正 + 内側移動補正 + スキル補正 + …
  // という構成のため、PK 乗算後の加算項としてここで足す
  const innerLaneBonus = innerLaneCorrection(r, runners, course);
  if (innerLaneBonus > 0) r.innerLaneBonusFrames = (r.innerLaneBonusFrames ?? 0) + 1;
  let effTarget = target + ts + cs + laneMoveBonus + innerLaneBonus;
  // 下限の統一（v27、kachi 差分 #17）:
  // - HP 0 時は目標速度を最低速度（DEF-001 の式）そのものにする
  //   （従来の基準速度×0.4 キャップは裏付けが無く廃止）
  // - ペースダウン時は最低速度を床とする（これ以下には減速しない）
  // - 目標速度は 13 m/s を下回らない（ゲーム側 TargetSpeedMin）
  if (r.hp <= 0) effTarget = minimumSpeed(r);
  if (time < r.pkUntil && r.pkMode === "paceDown") {
    effTarget = Math.max(effTarget, minimumSpeed(r));
  }
  effTarget = Math.max(effTarget, V1_PARAMS.targetSpeedMin);
  if (r.blocked && r.blockerIndex != null) {
    effTarget = Math.min(effTarget, runners[r.blockerIndex].speed);
  }

  const accelBase = baseAccelPerSec(r, phaseIdx, slopePctNow > 0);
  const decel = COEFFICIENTS.deceleration[phaseIdx] ?? 1.0;
  // 通常チャンネルの速度は、前フレームの全開加算分を取り除いて復元
  // する（r.speed は全開分を含む総速度として保持される。v35）
  let speed = r.speed - (r.fullSpurtAddPrev ?? 0);
  // スタートダッシュ終了直後のフレームは、速度が最低速度を超えない
  // 場合に最低速度になるよう加速される（ACC-001、SRC-026。v28）
  if (r.dashFloorPending) {
    speed = Math.max(speed, minimumSpeed(r));
    r.dashFloorPending = false;
  }
  let accelGain = 0;
  // スタートダッシュ中は加速度に +24（ACC-001、v28。要因B）
  const dashAccel = r.startDash ? V1_PARAMS.startDashAccelAdd : 0;
  if (speed < effTarget) {
    const ns = Math.min(speed + (accelBase + accelAdd + dashAccel) * DT, effTarget + 3);
    accelGain = ns - speed;
    speed = ns;
  } else if (speed > effTarget) {
    speed = Math.max(speed - decel * DT, effTarget);
  }
  // ダッシュ加速度が生んだ加速分はスキルへの帰属から除く
  // （帰属計算は読み取り専用で物理には影響しない）
  if (dashAccel > 0 && accelGain > 0) {
    const baseTotal = accelBase + accelAdd;
    accelGain = baseTotal > 0 ? (accelGain * baseTotal) / (baseTotal + dashAccel) : 0;
  }
  // スタートダッシュの速度上限 = 基準速度 × 0.85（v28）。到達した
  // フレームでダッシュは終了し、次フレームから最低速度が床になる
  if (r.startDash) {
    const dashCap = r.baseSpeed * V1_PARAMS.startDashSpeedRate;
    if (speed >= dashCap) {
      speed = dashCap;
      r.startDash = false;
      r.dashFloorPending = true;
    }
  }
  // 加速度スキルが生んだ上乗せ速度の帰属（v2、積分型）: このフレームの
  // 加速量のうちスキル加速度の比率分を、そのスキルのオフセットに積む
  if (accelGain > 0 && accelAdd > 0 && ownAccel) {
    const totalAccel = accelBase + accelAdd;
    for (const [k, av] of ownAccel) {
      addSpeedOffset(r, k, (accelGain * av) / totalAccel);
    }
  }
  // 上乗せ速度オフセットは毎フレーム距離に換算する。減衰は「スキルなしの
  // 自分が追いつく」過程の近似: 目標超過中は減速率、目標到達時は基礎加速量
  if (r.speedOffsets && r.speedOffsets.size) {
    let totalOffset = 0;
    for (const v of r.speedOffsets.values()) totalOffset += v;
    if (totalOffset > 0) {
      const decayRate = speed > effTarget ? decel : speed >= effTarget ? accelBase : 0;
      for (const [k, off] of r.speedOffsets) {
        if (off <= 0) continue;
        addIntegral(r, k, off * DT);
        if (decayRate > 0) {
          const dec = Math.min(off, (decayRate * DT * off) / totalOffset);
          if (dec >= off) r.speedOffsets.delete(k);
          else r.speedOffsets.set(k, off - dec);
        }
      }
    }
  }

  // レーン移動（LANE-002、SRC-018 本文で直接確認した規則。旧実装の
  // 「内寄り＋同レーン前方回避で+1.3ウマ幅」という近似は置き換えた）
  // 目標レーンは decideLaneTarget が再設定トリガーに基づいて決め、
  // レーン移動速度は補正パワー依存の目標速度へ加速度 0.03コース幅/秒^2
  // （0.54ウマ幅/秒^2）で近づく。HP切れ時は現在レーンに固定される
  let lane = r.lane;
  let laneVel = 0;
  if (r.hp > 0) {
    const corners = cornerSegments(course);
    const firstCorner = corners.length ? corners[0] : null;
    const fc = finalCornerSegment(course);
    const straightCourse = corners.length === 0; // 直線コースは目標レーン変更なし
    // 追い越しモード: 対象がいれば継続期限を延ばし、全て失っても1.5秒は続行する
    if (r.overtakeTargets && r.overtakeTargets.size > 0) {
      r.overtakeModeUntil = time + V1_PARAMS.overtakeModeHoldSec;
    }
    const overtakeActive = time < r.overtakeModeUntil;
    // 序中盤かつ最初のコーナー前200mは必ず通常モード（SRC-018）
    const forceNormal =
      phaseIdx < 2 &&
      firstCorner != null &&
      r.position >= firstCorner.startM - 200 &&
      r.position < firstCorner.startM;
    // 内側・外側のブロック判定は前ブロックの台形（前方2m・横幅の半値は
    // 前後距離で 0.75→0.3 ウマ幅。2026-12-23 本人決定で wiki 2023 を採用し、
    // v15 で台形化。旧: 前方3m以内・横1.75ウマ幅未満の流用近似）。なお
    // decideLaneTarget 側の中盤ルール自身の横距離チェック（1.75ウマ幅、
    // SRC-018）はそのまま残す
    let innerBlocker = null;
    let outerBlocked = false;
    for (const o of runners) {
      if (o.index === r.index || o.finished) continue;
      const gap = o.position - r.position;
      const lat = Math.abs(o.lane - r.lane);
      if (!inFrontBlock(gap, lat)) continue;
      if (o.lane < r.lane) {
        if (!innerBlocker || gap < innerBlocker.gap) innerBlocker = { lane: o.lane, gap };
      }
      if (o.lane > r.lane) {
        outerBlocked = true;
      }
    }
    // 最終コーナー以降レーン = clamp(レーン距離 / 0.1, 0, 1) × 0.5
    //   + random(0, 0.1) [コース幅]（SRC-018）。乱数は専用ストリームから引く
    // 解釈はパターンB（2026-12-23 本人決定、LANE-002）: 最終コーナー進入時に、
    // その時点のレーン距離と乱数で各ウマ娘について1回だけ確定し、以後は
    // その固定値を使う（追い越しモードの決定方法3の参照値もこの固定値）。
    // 旧解釈A（再設定のたびに現在レーンから再計算）は、大逃げが最内・1位の
    // まま外へ連れ出されるなどゲーム内の挙動と合わないため、リプレイ比較
    // 検証の結果Bへ差し替えた（D: 最終直線進入時固定は不採用）
    let finalCornerLane = null;
    if (fc && r.position >= fc.startM) {
      if (r.fcLaneFixed == null) {
        const laneCourse = r.lane / V1_PARAMS.courseWidthLanes;
        r.fcLaneFixed =
          (Math.min(Math.max(laneCourse / 0.1, 0), 1) * 0.5 + r.streams.laneTarget() * 0.1) *
          V1_PARAMS.courseWidthLanes;
      }
      finalCornerLane = r.fcLaneFixed;
    }
    const blockerRunner = r.blockerIndex != null ? runners[r.blockerIndex] : null;
    const decision = decideLaneTarget({
      currentLane: r.lane,
      prevTarget: r.laneTarget,
      prevMode: r.laneMode,
      hpOut: false,
      straightCourse,
      skillTargetLane: laneFix,
      paceDown: time < r.pkUntil && r.pkMode === "paceDown",
      phaseIdx,
      forceNormal,
      overtakeActive,
      overtakeCandidates: overtakeActive
        ? overtakeLaneCandidates(r, runners, {
            visionMeters: currentVision(r, time),
            phaseIdx,
            innerBlocked: innerBlocker != null,
          })
        : [],
      laneSpaceIn: laneSpaceLanes(r, runners, "in"),
      laneSpaceOut: laneSpaceLanes(r, runners, "out"),
      innerBlocked: innerBlocker != null,
      innerBlockerLane: innerBlocker?.lane ?? null,
      outerBlocked,
      afterFinalCorner: fc != null && r.position >= fc.startM,
      finalCornerLane,
      blockedTowardTarget: !!(r.blocked && blockerRunner),
    });
    r.laneTarget = decision.target;
    r.laneMode = decision.mode;
    const desired = decision.target;
    const dist = desired - r.lane;
    // 移動方向がブロックされているときは移動しない（SRC-018 の例外）
    const moveBlocked =
      r.blocked &&
      blockerRunner &&
      dist !== 0 &&
      Math.sign(blockerRunner.lane - r.lane) === Math.sign(dist);
    // スタート補正はスタートから最初のコーナーまで発生する（SRC-018）
    const startFactor =
      firstCorner == null || r.position < firstCorner.startM
        ? laneStartCorrection(
            r.lane / V1_PARAMS.courseWidthLanes,
            course.maxLaneDistanceCourse,
          )
        : 1;
    // 順位補正（LANE-002）: 終盤のみ 1.0 + 0.01 × 順位 を目標速度へ掛ける
    const maxLaneSpeed = laneTargetSpeedLanesPerSec(r.corrected.power, latAdd, {
      rankFactor: isFinal ? 1 + V1_PARAMS.laneRankCorrectionPerRank * (r.rank ?? 1) : 1,
      startFactor,
    });
    const laneAccel = V1_PARAMS.laneAccelCoursePerSec2 * V1_PARAMS.courseWidthLanes;
    // 目標レーンで止まれる速度（減速距離の逆算）を超えないようにする
    const stopSpeed = Math.sqrt(2 * laneAccel * Math.abs(dist));
    const desiredVel = moveBlocked ? 0 : Math.sign(dist) * Math.min(maxLaneSpeed, stopSpeed);
    laneVel =
      r.laneVel + Math.max(-laneAccel * DT, Math.min(laneAccel * DT, desiredVel - r.laneVel));
    let step = laneVel * DT;
    if (Math.abs(step) >= Math.abs(dist)) {
      // 目標レーンへ到達したらレーン移動現在速度は0になる（SRC-018）
      step = dist;
      laneVel = 0;
    }
    lane = Math.max(0, Math.min(V1_PARAMS.courseWidthLanes - 1, r.lane + step));
    if (lane !== r.lane + step) laneVel = 0;
    // 横移動の実行ゲート（v33、要因D2）: 移動側の横ブロック範囲内に
    // 相手がいれば、そのフレームはその向きへ一切動かない。全ての横移動
    // （通常・追い越し・スキル由来の目標レーンへの移動）がこの単一の
    // 実行経路を通るため、ここで一律に適用する（ゲーム側 move_lane の
    // 単一経路と対応）。ゲート時はレーン移動速度も 0 へ戻す（コース端
    // クランプ時と同じ扱い）
    if (lane > r.lane && laneMoveSideBlocked(r, runners, 1)) {
      lane = r.lane;
      laneVel = 0;
    } else if (lane < r.lane && laneMoveSideBlocked(r, runners, -1)) {
      lane = r.lane;
      laneVel = 0;
    }
  }

  // 全開スパート（v35、SKILL-014。umasim 作者モデル）:
  // 通常速度とは別の加算チャンネルとして扱う。総速度 = 通常速度
  // （このフレームの speed）＋ 全開分。全開分は専用加速度で専用
  // 上限へ追随するが、上限の計算方法は作者も「不明」としており、
  // 自前も無制限（暫定）とする（2400m では実影響が小さいことは
  // 感度メモ full-spurt-cap-sensitivity-2026-12-25.md で確認済み。
  // 上限式が判明したら fullSpurtSpeed のクランプとして差し替える）
  // 発動は決定論: 判定値（表示スピード×やる気＋緑。judgedSpeed）が
  // 2000 を超え、かつ通常速度がスパート速度（judgeSpurt の決定値。
  // 自前のスパートモデルではこれが到達可能な最高スパート速度に
  // 相当する）へ到達したフレームで発動する。確率抽選はない。
  // 「余力十分」は、到達できること自体に内包されるという umasim の
  // 構造を採る（温存して judgeSpurt が不成立の個体は到達しない）。
  // 資格判定は、umasim の二重構造（トリガーは表示値のみ／上限資格は
  // 判定値）を判定値側へ統一した。公式の付帯注記（コンディションで
  // 発動可否が変わる）と、文献確認で判定値が有力だったことに基づく
  let fsAdd = 0;
  if (
    !r.fullSpurtActive &&
    r.inSpurt &&
    (r.judgedSpeed ?? 0) > V1_PARAMS.fullSpurtSpeedThreshold &&
    speed >= (r.spurt ? r.spurt.speed : Infinity)
  ) {
    r.fullSpurtActive = true;
    r.fullSpurtStartPos = r.position;
    r.fullSpurtSpeed = 0;
    onFullSpurtActivated(r, ctx);
  }
  if (r.fullSpurtActive) {
    let fsAccel = fullSpurtAccel(r, phaseIdx, slopePctNow > 0);
    let stretchSpeedAdd = 0;
    const stretchAccelParts = [];
    for (const e of r.effects) {
      if (!e.instant && time >= e.until) continue;
      if (e.kind === "stretchAccel") {
        // 伸びスキル（m/s²系）は値 / 10 を伸び加速度へ加算する
        const part = e.value / 10;
        fsAccel += part;
        if (e.sourceIndex === r.index && e.value > 0) stretchAccelParts.push([e.sourceKey, part]);
      } else if (e.kind === "stretchSpeed") {
        // 伸びスキル（m/s系）は全開中の速度への加算として扱う
        stretchSpeedAdd += e.value;
        if (e.sourceIndex === r.index && e.value > 0) {
          addIntegral(r, e.sourceKey, e.value * DT);
        }
      }
    }
    const fsGain = fsAccel * DT;
    r.fullSpurtSpeed += fsGain;
    // 積分型の帰属: 伸び加速度が生んだ加速分を、加速度スキルと
    // 同じ流儀でスキル別オフセットへ按分する（読み取り専用）
    if (fsAccel > 0) {
      for (const [k, part] of stretchAccelParts) {
        addSpeedOffset(r, k, (fsGain * part) / fsAccel);
      }
    }
    fsAdd = r.fullSpurtSpeed + stretchSpeedAdd;
    if (fsAdd > (r.fullSpurtMaxAdd ?? 0)) r.fullSpurtMaxAdd = fsAdd;
  }
  r.fullSpurtAddPrev = fsAdd;
  const totalSpeed = speed + fsAdd;

  // HP 消費（速度は総速度で計算する）
  let drain = hpPerSecAt(r.corrected, r.baseSpeed, r.corrected.hpRate, totalSpeed, isFinal) * DT;
  let mul = 1;
  if (time < r.disputeUntil) mul = r.disputeFactor;
  else if (r.kakariActive) mul = V1_PARAMS.kakariHpFactor;
  if (r.downhillActive) mul *= V1_PARAMS.downhillHpFactor;
  drain *= mul;

  let newPos = r.position + totalSpeed * DT;
  if (r.blocked && r.blockerIndex != null) {
    const b = runners[r.blockerIndex];
    // ブロッカーとの横重なりも前ブロックの台形で判定する（v15）:
    // 現在の前後距離における台形の半値を使う
    if (Math.abs(lane - b.lane) <= frontBlockHalfWidth(b.position - r.position)) {
      newPos = Math.min(newPos, b.position - 0.05);
      if (newPos < r.position) newPos = r.position;
    }
  }
  return { speed: totalSpeed, position: newPos, lane, laneVel, targetSpeed: effTarget, hp: r.hp - drain };
}

export function accumulateTrackers(runners) {
  // 受動側の集合: このフレームでいずれかの他者の overtakeTargets に
  // 含まれている個体の index（「追い越し対象になっている」状態）
  const targetedIndices = new Set();
  for (const o of runners) {
    for (const idx of o.overtakeTargets ?? []) targetedIndices.add(idx);
  }
  for (const r of runners) {
    const t = r.trackers;
    if (targetedIndices.has(r.index)) t.overtakenTargetSec += DT;
    // nearby 系タイマー（nearbyAheadDuration / nearbyBehindDuration /
    // nearbyDuration）は v34 でゲーム方式へ差し替えた（2026-12-25
    // 本人決定。2026-12-23 確定ハイブリッドの部分改訂）:
    // - 判定対象は「順位が一つ上のウマ娘」「順位が一つ下のウマ娘」
    //   のみ（ハイブリッドから維持。根拠は SRC-026 の「近くのウマ娘は
    //   順位一つ上/下のウマ娘に適用する」という記述）
    // - 範囲は前後2.5m・左右1.0ウマ幅（ゲーム側パラメータ
    //   Infront/BehindHorseNearDistance=2.5、LaneDistance=0.0556
    //   コース幅。ハイブリッドの矩形 3m・3ウマ幅から変更）。
    //   nearbyCount の矩形（前後各3m・左右各3ウマ幅）は人数条件
    //   専用として分離し、こちらは変更しない
    // - 対象が範囲内にいる間だけタイマーが進み、範囲外へ出た
    //   フレームで即0へリセットする（ハイブリッドの「順位不変なら
    //   保持」は廃止）。自分の順位が変わったときもリセットする
    //   （対象の同一性が変わるため。ゲーム側も順位変化で0に戻す）
    // 前方は一つ上、後方は一つ下、nearbySec はどちらか一方が
    // 範囲内にいる間。nearbyDuration のゲーム側条件は同梱マスター
    // 未収録で未確認だが、同じ持続時間系として同方式を適用した
    // 経緯と根拠は KB LANE-001 の v34 記録と
    // results/residual-review-2026-12-25.md §3
    if (t.lastRank != null && r.rank !== t.lastRank) {
      t.nearbyAheadSec = 0;
      t.nearbyBehindSec = 0;
      t.nearbySec = 0;
    }
    const above = runners.find((o) => o.rank === r.rank - 1);
    const below = runners.find((o) => o.rank === r.rank + 1);
    const aheadNear =
      !!above &&
      above.position - r.position <= V1_PARAMS.nearDurationGapMeters &&
      Math.abs(above.lane - r.lane) <= V1_PARAMS.nearDurationLaneWidth;
    const behindNear =
      !!below &&
      r.position - below.position <= V1_PARAMS.nearDurationGapMeters &&
      Math.abs(below.lane - r.lane) <= V1_PARAMS.nearDurationLaneWidth;
    let duelNear = false;
    for (const o of runners) {
      if (o.index === r.index) continue;
      const gap = o.position - r.position;
      const lat = Math.abs(o.lane - r.lane);
      // 競り合い（duelDuration）秒数は横ブロックの矩形（前後各1.05m・
      // 左右各2ウマ幅。wiki が「横ブロック（競り合い）」と明記）で数える。
      // 追い比べ固有の判定（前後3m・横コース幅1/4）とは別物として分離した
      if (inSideBlock(gap, lat)) duelNear = true;
    }
    // v34: 範囲外のフレームでは保持せず即0へリセットする
    if (aheadNear) t.nearbyAheadSec += DT;
    else t.nearbyAheadSec = 0;
    if (behindNear) t.nearbyBehindSec += DT;
    else t.nearbyBehindSec = 0;
    if (aheadNear || behindNear) t.nearbySec += DT;
    else t.nearbySec = 0;
    if (r.blocked) t.blockedSec += DT;
    if (r.overtakeTargets.size > 0) {
      t.overtakeTargetSec += DT;
      t.overtakeTargetEpisodeSec += DT;
      if (t.overtakeEpisodeRank == null) t.overtakeEpisodeRank = r.rank;
      if (r.rank === t.overtakeEpisodeRank) t.overtakingNoRankChangeSec += DT;
      else {
        t.overtakeEpisodeRank = r.rank;
        t.overtakingNoRankChangeSec = 0;
      }
    } else {
      t.overtakeTargetEpisodeSec = 0;
      t.overtakeEpisodeRank = null;
      t.overtakingNoRankChangeSec = 0;
    }
    if (duelNear) t.duelEpisodeSec += DT;
    else t.duelEpisodeSec = 0;
  }
}

// ---------------------------------------------------------------------------
// スキル発動処理
// ---------------------------------------------------------------------------
function makeState(r, runners, ctx, time, leaderPos, lastPos) {
  return {
    position: r.position,
    time,
    rank: r.rank,
    leaderPos,
    lastPos,
    positions: runners.map((x) => x.position),
    lanes: runners.map((x) => x.lane),
    hpRatio: r.hp / Math.max(r.initialHp, 1),
    inSpurt: r.inSpurt,
    spurtFastest: r.spurtFastest,
    activeEffectCount: r.effects.filter(
      (e) => e.sourceIndex === r.index && (e.instant || time < e.until),
    ).length,
    runner: r,
    blocked: r.blocked,
    events: r.frameEvents,
    stageIndex: 0,
    skillKey: null,
    currentBlock: null,
  };
}

export function armNextStage(entry, stage) {
  // v31（案2 フォローアップ件1・案A）: dead なステージは飛ばして、次に
  // 評価可能なステージを armed にする。従来は dead な次ステージで止まって
  // いたため、静的条件で分岐が切り替わるスキル（人気で分岐する
  // Go☆Go☆for it!、やる気で分岐する 喝采☆ワンダードール！等）では、
  // 選ばれなかった分岐側の前提ステージが dead になることで、もう一方の
  // 分岐の前提・効果ステージまで到達不能になっていた
  for (let i = stage.index + 1; i < entry.stages.length; i++) {
    const next = entry.stages[i];
    if (next.kind === "dead") continue;
    next.armed = true;
    return;
  }
}

// ステージ0の打ち切り（conditionFail の早期確定）の前提判定（v31）:
// 前提ブロックだけが発火した場合は activations が 0 のままになる
// （v31 の数え方）ため、後段ステージが armed されている間は
// conditionFail に確定させない（最終確定はレース終了時に activations
// から行う）
function laterStageArmed(entry, stage) {
  return entry.stages.some(
    (s) => s.index > stage.index && s.armed && s.kind !== "done" && s.kind !== "dead",
  );
}

function attemptWindowStage(r, entry, stage, state, ctx, time) {
  // v39（不具合C）: 抽選位置を通過済みのままクールダウン（や timeGate）が
  // 明けると、現在位置が窓の外でも発動してしまっていた。窓内にいなければ
  // 残り区間から再抽選し、残りが無ければステージを終了する
  {
    const inWindow = stage.blockWindows.some((w) =>
      (w.intervals ?? []).some(([a, b]) => r.position >= a && r.position < b),
    );
    // 抽選位置を今まさに越えたフレーム（数m以内）は、窓端を僅かに越えても
    // 「窓内で試行した」ものとして扱う（フレーム粒度の誤差）
    const justCrossed =
      stage.position != null && r.position >= stage.position && r.position - stage.position <= 3;
    if (!inWindow && !justCrossed) {
      const rest = stage.blockWindows.flatMap((w) =>
        (w.intervals ?? [])
          .map(([a, b]) => [Math.max(a, r.position + 0.01), b])
          .filter(([a, b]) => b > a),
      );
      if (!rest.length) {
        stage.kind = "done";
        if (
          stage.index === 0 &&
          entry.activations === 0 &&
          !laterStageArmed(entry, stage) &&
          entry.outcome === "ready"
        ) {
          entry.outcome = "conditionFail";
        }
      } else if (entry.streams) {
        stage.position = samplePosition(rest, stage.blockWindows[0]?.earliest, entry.streams.position);
      }
      return;
    }
  }
  for (let bi = 0; bi < stage.blocks.length; bi++) {
    const block = stage.blocks[bi];
    state.currentBlock = block;
    if (!blockConditionsPass(block, state, ctx)) continue;
    fireBlock(r, entry, block, stage, ctx, time);
    armNextStage(entry, stage);
    const cd = entry.def.cooldownSec ?? 500;
    if (cd > 0 && entry.streams) {
      const w = stage.blockWindows[bi];
      const rest = (w?.intervals ?? [])
        .map(([a, b]) => [Math.max(a, r.position + 0.01), b])
        .filter(([a, b]) => b > a);
      if (rest.length) {
        stage.position = samplePosition(rest, w.earliest, entry.streams.position);
        stage.nextEligibleTime = time + (cd * ctx.course.distance) / 1000;
        return;
      }
    }
    stage.kind = "done";
    return;
  }
  stage.kind = "done";
  if (stage.index === 0 && entry.activations === 0 && !laterStageArmed(entry, stage) && entry.outcome === "ready") {
    entry.outcome = "conditionFail";
  }
}

function attemptReactiveStage(r, entry, stage, state, ctx, time) {
  for (const block of stage.blocks) {
    state.currentBlock = block;
    if (!blockConditionsPass(block, state, ctx)) continue;
    fireBlock(r, entry, block, stage, ctx, time);
    armNextStage(entry, stage);
    const cd = entry.def.cooldownSec ?? 500;
    if (cd > 0) {
      stage.nextEligibleTime = time + (cd * ctx.course.distance) / 1000;
    } else {
      stage.kind = "done";
    }
    return;
  }
}

// 継続チェック型ステージ（v30、isContinuousCheckBlock 参照）:
// 発動位置の抽選は行わず、各ブロックの timeGate 以降の毎フレームに
// check を評価し、初めて成立したフレームで発動する。ブロックは
// 記載順に評価し、最初に成立したものが発動する（or 分岐の優先順は
// window / reactive 経路と同じ）。クールダウンの扱いも reactive
// 経路と同じで、再評価は nextEligibleTime 以降になる（ウマ好み型は
// cooldownSec 500 のため実質1レース1回）。最後まで成立しなければ
// ステージは armed のまま残り、レース終了時に outcome が
// conditionFail へ確定する（runRace の終端処理）
function attemptContinuousStage(r, entry, stage, state, ctx, time) {
  for (let bi = 0; bi < stage.blocks.length; bi++) {
    if (time < (stage.blockWindows[bi]?.timeGate ?? 0)) continue;
    const block = stage.blocks[bi];
    state.currentBlock = block;
    if (!blockConditionsPass(block, state, ctx)) continue;
    fireBlock(r, entry, block, stage, ctx, time);
    armNextStage(entry, stage);
    const cd = entry.def.cooldownSec ?? 500;
    if (cd > 0) {
      stage.nextEligibleTime = time + (cd * ctx.course.distance) / 1000;
    } else {
      stage.kind = "done";
    }
    return;
  }
}

// ---------------------------------------------------------------------------
// ブロック内ステージ（2段構え）のランタイム評価（v17）
// ---------------------------------------------------------------------------
// window 種別ステージ用。段なしブロックは従来どおり stage.position で
// 1回だけ試行し（クールダウン再発動の再抽選も従来どおり）、段付き
// ブロックは「予約位置で第1段を評価 → 予約成立 → 第2段の窓で発動判定」
// の順に進む。第2段に window 条件が無いブロックは、予約成立後の毎
// フレームに第2段の check を評価する（フレームゲート）。
// 段付きブロックが発動したら、そのステージは終了する（段付きブロックの
// クールダウン再発動は、再予約が必要なため v17 では扱わない）。
function processStagedWindowStage(r, entry, stage, state, ctx, time) {
  // v39（不具合C）: 段なしブロックの主試行も、抽選位置を通過済みのまま
  // クールダウン等が明けた場合は窓の残りから再抽選する（残りが無ければ
  // 主試行を打ち切り、(d) の終了判定へ委ねる）
  if (!stage.mainTried && stage.position != null && r.position >= stage.position && time >= stage.timeGate) {
    const unstagedWindows = stage.blockWindows.filter((_, bi) => !stage.plans[bi]);
    const inWindow = unstagedWindows.some((w) =>
      (w.intervals ?? []).some(([a, b]) => r.position >= a && r.position < b),
    );
    const justCrossed = r.position - stage.position <= 3;
    if (!inWindow && !justCrossed) {
      const rest = unstagedWindows.flatMap((w) =>
        (w.intervals ?? [])
          .map(([a, b]) => [Math.max(a, r.position + 0.01), b])
          .filter(([a, b]) => b > a),
      );
      if (!rest.length) {
        stage.mainTried = true;
      } else if (entry.streams) {
        stage.position = samplePosition(rest, unstagedWindows[0]?.earliest, entry.streams.position);
      }
    }
  }
  // (a) 段なしブロック: stage.position での試行（従来の attemptWindowStage
  // と同じ規則。発動時のクールダウン再抽選も同じ）
  if (!stage.mainTried && stage.position != null && r.position >= stage.position && time >= stage.timeGate) {
    stage.mainTried = true;
    for (let bi = 0; bi < stage.blocks.length; bi++) {
      if (stage.plans[bi]) continue;
      const block = stage.blocks[bi];
      state.currentBlock = block;
      if (!blockConditionsPass(block, state, ctx)) continue;
      fireBlock(r, entry, block, stage, ctx, time);
      armNextStage(entry, stage);
      const cd = entry.def.cooldownSec ?? 500;
      if (cd > 0 && entry.streams) {
        const w = stage.blockWindows[bi];
        const rest = (w?.intervals ?? [])
          .map(([a, b]) => [Math.max(a, r.position + 0.01), b])
          .filter(([a, b]) => b > a);
        if (rest.length) {
          stage.position = samplePosition(rest, w.earliest, entry.streams.position);
          stage.nextEligibleTime = time + (cd * ctx.course.distance) / 1000;
          stage.mainTried = false;
          return;
        }
      }
      stage.kind = "done";
      return;
    }
  }
  // (b) 段付きブロックの予約判定（予約位置到達時に第1段を評価）
  for (let bi = 0; bi < stage.blocks.length; bi++) {
    const plan = stage.plans[bi];
    if (!plan) continue;
    const rp = stage.reservePos[bi];
    if (rp == null || r.position < rp) continue;
    if (time < (plan.w1.timeGate ?? 0)) continue;
    stage.reservePos[bi] = null;
    state.currentBlock = stage.blocks[bi];
    if (!blockConditionsPass(plan.s1Block, state, ctx)) continue;
    stage.reserved.add(bi);
    let firePos = null;
    if (plan.w2) {
      const rest = plan.w2.intervals
        .map(([a, b]) => [Math.max(a, r.position + 0.01), b])
        .filter(([a, b]) => b > a);
      if (!rest.length) continue; // 第2段の窓が既に過ぎている分岐は不成立
      firePos = samplePosition(rest, plan.w2.earliest, entry.streams.position);
      if (firePos == null) continue;
    }
    stage.pending.push({ bi, firePos });
  }
  // (c) 予約済みブロックの第2段判定（ブロック順 = 分岐の優先順。
  // 後順位の分岐は、先順位の窓付き分岐の発動位置が来るまで待つ）
  const ordered = [...stage.pending].sort((a, b) => a.bi - b.bi);
  for (const p of ordered) {
    if (p.firePos != null && r.position < p.firePos) continue;
    const blockedByEarlier = stage.pending.some(
      (q) => q.bi < p.bi && q.firePos != null && r.position < q.firePos,
    );
    if (blockedByEarlier) continue;
    state.currentBlock = stage.blocks[p.bi];
    if (blockConditionsPass(stage.plans[p.bi].s2Block, state, ctx)) {
      stage.pending = stage.pending.filter((x) => x !== p);
      fireBlock(r, entry, stage.blocks[p.bi], stage, ctx, time);
      armNextStage(entry, stage);
      stage.kind = "done";
      return;
    }
    if (p.firePos != null) {
      // 窓付きの第2段は、抽選位置で条件を満たさなければその分岐は不成立
      stage.pending = stage.pending.filter((x) => x !== p);
    }
  }
  // (d) 終了判定: 試行・予約・第2段待ちが全て尽きたらステージ終了
  const unstagedLeft = stage.blocks.some((_, bi) => !stage.plans[bi]) && !stage.mainTried;
  const reserveLeft = stage.reservePos.some((x) => x != null);
  if (!unstagedLeft && !reserveLeft && stage.pending.length === 0) {
    stage.kind = "done";
    if (stage.index === 0 && entry.activations === 0 && !laterStageArmed(entry, stage) && entry.outcome === "ready") {
      entry.outcome = "conditionFail";
    }
  }
}

// reactive 種別ステージ用。段なしブロックは従来どおり「窓の中にいる間、
// 毎フレーム全条件を評価」。段付きブロックは、第1段の窓の中で第1段の
// 条件が成立したフレームで予約し、以降は第2段の窓（窓が無ければ無条件）
// の中で第2段の条件が成立したフレームに発動する。
function attemptStagedReactiveStage(r, entry, stage, state, ctx, time) {
  const pos = r.position;
  for (let bi = 0; bi < stage.blocks.length; bi++) {
    const block = stage.blocks[bi];
    const plan = stage.plans[bi];
    state.currentBlock = block;
    if (!plan) {
      if (!positionInIntervals(stage.blockWindows[bi].intervals, pos)) continue;
      if (!blockConditionsPass(block, state, ctx)) continue;
      fireBlock(r, entry, block, stage, ctx, time);
      armNextStage(entry, stage);
      const cd = entry.def.cooldownSec ?? 500;
      if (cd > 0) {
        stage.nextEligibleTime = time + (cd * ctx.course.distance) / 1000;
      } else {
        stage.kind = "done";
      }
      return;
    }
    if (!stage.reserved.has(bi)) {
      if (!positionInIntervals(plan.w1.intervals, pos)) continue;
      if (!blockConditionsPass(plan.s1Block, state, ctx)) continue;
      stage.reserved.add(bi);
      continue;
    }
    if (plan.w2 && !positionInIntervals(plan.w2.intervals, pos)) continue;
    if (!blockConditionsPass(plan.s2Block, state, ctx)) continue;
    fireBlock(r, entry, block, stage, ctx, time);
    armNextStage(entry, stage);
    const cd = entry.def.cooldownSec ?? 500;
    if (cd > 0) {
      stage.nextEligibleTime = time + (cd * ctx.course.distance) / 1000;
    } else {
      stage.kind = "done";
    }
    return;
  }
  // 終了判定: 全ブロックの「現在の段」の窓を過ぎたらステージ終了。
  // 予約済みのフレームゲート（窓なし第2段）はレース終了まで残す
  const passed = (w) => !w.intervals.length || pos > w.intervals[w.intervals.length - 1][1];
  let allPassed = true;
  for (let bi = 0; bi < stage.blocks.length; bi++) {
    const plan = stage.plans[bi];
    if (!plan) {
      if (!passed(stage.blockWindows[bi])) { allPassed = false; break; }
    } else if (!stage.reserved.has(bi)) {
      if (!passed(plan.w1)) { allPassed = false; break; }
    } else if (plan.w2) {
      if (!passed(plan.w2)) { allPassed = false; break; }
    } else {
      allPassed = false;
      break;
    }
  }
  if (allPassed) {
    stage.kind = "done";
    if (stage.index === 0 && entry.activations === 0 && !laterStageArmed(entry, stage) && entry.outcome === "ready") {
      entry.outcome = "conditionFail";
    }
  }
}

function processSkills(runners, ctx, time, leaderPos, lastPos) {
  for (const r of runners) {
    if (r.finished) continue;
    const state = makeState(r, runners, ctx, time, leaderPos, lastPos);
    for (const entry of r.skills) {
      if (entry.outcome !== "ready") continue;
      state.skillKey = entry.key;
      r.currentSkillName = entry.def.name;
      const armed = entry.stages.filter((s) => s.armed && s.kind !== "done" && s.kind !== "dead");
      for (const stage of armed) {
        if (time < stage.nextEligibleTime) continue;
        // v39（不具合B）: reactive 系では earliestTime（発動可能タイミング）を
        // どこも参照しておらず、開始直後でも発動し得た。窓ゲートと同じ場所で
        // 一律に担保する（window 種別は stage.timeGate、継続チェック型は
        // ブロック側で別途チェック済み）
        if (stage.kind === "reactiveInstant" || stage.kind === "reactiveAlways") {
          const tg = Math.max(0, ...stage.blockWindows.map((w) => w.timeGate ?? 0));
          if (time < tg) continue;
        }
        state.stageIndex = stage.index;
        // v17: ブロック内ステージ（2段構え）を含むステージは専用経路で評価
        const hasStaged = stage.plans != null && stage.plans.some(Boolean);
        if (stage.kind === "continuous") {
          // v30: 継続チェック型は発動位置を持たず、毎フレーム評価する
          attemptContinuousStage(r, entry, stage, state, ctx, time);
        } else if (stage.kind === "window") {
          if (hasStaged) {
            processStagedWindowStage(r, entry, stage, state, ctx, time);
          } else if (stage.position != null && r.position >= stage.position && time >= stage.timeGate) {
            // stage.position が null の間は「全開スパートのどこか」の
            // 抽選保留中（v35）。全開発動時に位置が入るまで試行しない
            attemptWindowStage(r, entry, stage, state, ctx, time);
          }
        } else if (hasStaged) {
          attemptStagedReactiveStage(r, entry, stage, state, ctx, time);
        } else {
          if (!stageWindowContains(stage, r.position)) {
            if (stageWindowPassed(stage, r.position)) {
              stage.kind = "done";
              if (stage.index === 0 && entry.activations === 0 && !laterStageArmed(entry, stage) && entry.outcome === "ready") {
                entry.outcome = "conditionFail";
              }
            }
            continue;
          }
          if (stage.kind === "reactiveInstant") {
            const ev = r.frameEvents;
            if (
              !(ev.rankUp || ev.rankDown || ev.overtakingStart || ev.lastSpurtStart) &&
              ctx.frameFired.length === 0
            ) {
              continue;
            }
          }
          attemptReactiveStage(r, entry, stage, state, ctx, time);
        }
      }
      r.currentSkillName = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 1レース（1試行）の実行: runRace(config, trial, seed)
// config: { course, setup, runners }（runners は run.mjs / プリセットの形式）
//
// トレース（観測専用、計算挙動は変えない）: config.trace に配列を渡すと、
// メインループの各フレーム末尾のスナップショットがその配列へ push される。
// フレーム形式: { t, runners: [[pos, lane, speed, flags, pk], ...] }
//   pos   = コース上の距離 [m]（小数2桁）
//   lane  = レーン距離 [ウマ幅 = m]（小数2桁）
//   speed = 現在速度 [m/s]（小数2桁）
//   flags = ビット和: 1=掛かり中, 2=スパート中, 4=前ブロックされている, 8=追い比べ中
//   pk    = ポジションキープのモードコード（TRACE_PK_CODES、0=なし）
// 順位は pos から復元できるため記録しない（ビューア側で算出する）。
// ---------------------------------------------------------------------------
export const TRACE_PK_CODES = {
  paceDown: 1,
  paceUp: 2,
  paceUpEx: 3,
  speedUp: 4,
  overtake: 5,
};
export const TRACE_FLAG_BITS = { kakari: 1, spurt: 2, blocked: 4, chase: 8 };

export function runRace(config, trial = 0, seed = 1) {
  const { course, setup } = config;
  const rawRunners = config.runners;
  const trace = config.trace ?? null;
  // 脚質の抽選指定（styleWeights、v3）がある個体は、この試行の脚質を
  // 専用ストリームで引いてから構築する（試行シードから再現可能）
  const effectiveRaws = rawRunners.map((raw, i) =>
    raw.styleWeights
      ? {
          ...raw,
          style:
            drawStyle(raw.styleWeights, makeStream(seed, trial, "styleDraw", i)) ??
            raw.style,
        }
      : raw,
  );
  const runners = effectiveRaws.map((raw, i) => buildRunner(raw, i, course, setup));
  const ctx = {
    course,
    setup,
    runnerCount: runners.length,
    runnersStatic: runners,
    runtimeRunners: runners,
    unevaluated: new Set(),
    seed,
    trial,
    frameFired: [],
    raceActivatedNames: new Set(),
    raceTotalActivations: 0,
  };

  const popularity = computePopularity(effectiveRaws, ctx);
  runners.forEach((r, i) => {
    r.popularity = popularity[i];
  });
  assignGates(runners, seed, trial);
  // スタート時のレーン距離 = (ウマ番 - 1) × 1ウマ幅（LANE-002、SRC-018 明記。
  // 2026-12-23 照合で修正。旧実装は頭数でコース幅を等分していた）
  runners.forEach((r) => {
    r.lane = (r.gate - 1) * 1;
    r.initialLane = r.lane;
  });

  // 脚質変更（styleChange、v5）: パッシブ集計・補正ステータス・初期HPの
  // 計算より前に有効脚質を確定させる（脚質係数は input.runningStyle 経由で
  // 補正ステータス計算にも効くため、この順序が要る）
  for (const r of runners) {
    r.styleChange = resolveStyleChange(r, ctx);
  }

  // パッシブ（緑スキル等）を集計し、補正ステータスと初期HPを決める
  for (const r of runners) {
    const additions = { speed: 0, stamina: 0, power: 0, guts: 0, wisdom: 0 };
    r.passiveVision = 0;
    r.kakariRateAdd = 0;
    r.ignorePopularity = false;
    r.passiveResults = new Map();
    r.passiveForceActivateKeys = [];
    for (const { key, def } of r.skillDefs) {
      if (!isPassiveSkill(def)) continue;
      r.currentSkillName = def.name;
      const res = applyPassiveSkill(def, r, ctx);
      r.passiveResults.set(key, res.applied);
      if (res.applied) {
        // v4: forceActivate を含むパッシブ（コネクト等）は、スキルエントリが
        // 揃った後に開始時フックで強制発動を適用する
        if (res.hasForceActivate) r.passiveForceActivateKeys.push(key);
        r.passiveAppliedCount++;
        for (const k of Object.keys(additions)) additions[k] += res.additions[k];
        // v3: パッシブの視界加算・掛かり率も適用する
        r.passiveVision += res.vision ?? 0;
        r.kakariRateAdd += res.kakariRate ?? 0;
      }
    }
    // v23: 人気条件無視（All-in!! の ignorePopularity 効果）は、所持スキルが
    // パッシブ分類されない（条件分岐を含む）ため、ここで別途走査する。
    // 効果のあるブロックの静的条件と条件分岐がどちらも成立するときだけ
    // フラグを立てる。prepareSkillStages の人気条件の静的評価より前に
    // 確定させる必要があるため、この位置で処理する
    for (const { def } of r.skillDefs) {
      if (r.ignorePopularity) break;
      for (const b of def.blocks ?? []) {
        if (!(b.effects ?? []).some((e) => e.type === "ignorePopularity")) continue;
        const staticsOk = (b.normalizedConditions ?? [])
          .filter((c) => c.role === "static")
          .every((c) => evalStatic(c, r, ctx));
        const branchOk = (b.normalizedConditions ?? [])
          .filter((c) => c.type === "branchCondition")
          .every((c) => evalStatic(c, r, ctx));
        if (staticsOk && branchOk) {
          r.ignorePopularity = true;
          break;
        }
      }
    }
    r.currentSkillName = null;
    r.visionBase = V1_PARAMS.visionMeters + r.passiveVision;
    // スピード／スタミナの加算は correctedStats の additions 経由、それ以外は
    // 補正後の値へ直接加える（近似。README 参照）
    r.input.additions = { speed: additions.speed, stamina: additions.stamina };
    const corrected = correctedStats(r.input);
    // コース係数（COURSE-001、v20）: 補正スピードへ (1 + 率) を乗算する。
    // 参照ステータスが無いコース（factorStats が null/空）では率0で従来どおり
    r.courseFactorRate = courseFactorRate(course.factorStats, r.input.stats, r.input.motivation);
    if (r.courseFactorRate > 0) corrected.speed *= 1 + r.courseFactorRate;
    corrected.power += additions.power;
    corrected.guts += additions.guts;
    corrected.wisdom += additions.wisdom;
    r.corrected = corrected;
    // 2026年日本版 追加システム（v35）の判定値を確定させる:
    // 表示値 × やる気係数 ＋ 緑スキル加算（1200超の半減なし）。
    // 全開スパートの資格（SKILL-014）と賢さ強化の基準値
    // （SKILL-015）で使う。corrected（半減・脚質適性込み）とは
    // 別系統であることに注意
    const motFactor = COEFFICIENTS.motivationFactor[r.input.motivation] ?? 1;
    r.judgedSpeed = r.stats.speed * motFactor + additions.speed;
    r.judgedWisdom = r.stats.wisdom * motFactor + additions.wisdom;
    r.baseSpeed = 20.0 - (course.distance - 2000) / 1000;
    r.initialHp = initialHp(r.input, corrected);
    r.hp = r.initialHp;
    // 足を貯める／脚色十分（CHARGE-001、v27）: PowerStat はパッシブ
    // 集計後の補正パワーから確定させる。1200 超の個体だけが対象
    r.chargePowerStat = chargePowerStat(r);
    r.chargeActive = r.chargePowerStat > 1200;
  }

  // 特殊状態の抽選とスキル準備
  for (const r of runners) {
    r.trackers = newTrackers();
    r.integralBySkill = new Map();
    r.integralBinsBySkill = new Map();
    // vtグラフ用（観測専用）: 時間ビン別の積分振り分けと、フレーム別
    // 速度のビン蓄積（合計とフレーム数）。frameTime はメインループが
    // フレーム開始時に記録する
    r.integralTimeBinsBySkill = new Map();
    r.vtSpeedSum = [];
    r.vtSpeedCount = [];
    r.frameTime = 0;
    r.speedOffsets = new Map();
    r.finishSpeed = null;
    r.streams = {
      kakariEnd: makeStream(seed, trial, "kakariEnd", r.index),
      kakariStyle: makeStream(seed, trial, "kakariStyle", r.index),
      downhill: makeStream(seed, trial, "downhill", r.index),
      spurt: makeStream(seed, trial, "spurt", r.index),
      positionKeep: makeStream(seed, trial, "positionKeep", r.index),
      laneTarget: makeStream(seed, trial, "laneTarget", r.index),
      pacing: makeStream(seed, trial, "pacing", r.index),
      wisdomRatio: makeStream(seed, trial, "wisdomRatio", r.index),
      // RACE-005（中盤温存）専用ストリーム。名前で分離されているため、
      // 既存ストリームの系列には影響しない
      staminaKeep: makeStream(seed, trial, "staminaKeep", r.index),
    };
    // 内側移動補正（SPEED-001、v12）の random(0, 0.1) はレース前に
    // 個体ごとに1回だけ抽選し、レース中は固定値を使う
    r.innerLaneRandom = makeStream(seed, trial, "innerLane", r.index)() * V1_PARAMS.innerLaneRandomMax;
    r.innerLaneBonusFrames = 0;
    const ls = drawLateStart(r.skillNames, makeStream(seed, trial, "lateStart", r.index));
    r.startDelay = ls.delaySec;
    r.startDash = false;
    r.dashFloorPending = false;
    r.lateStartOccurred = ls.occurred;
    r.kakariPlan = drawKakariPlan(
      r.corrected.wisdom,
      course.distance,
      makeStream(seed, trial, "kakari", r.index),
      r.kakariRateAdd ?? 0,
    );
    r.kakariEpisodes = [];
    r.kakariEpisodeStart = null;
    r.kakariStartedAt = null;
    r.kakariNextCheck = Infinity;
    r.kakariDone = false;
    r.spurt = null;
    r.inSpurt = false;
    r.spurtFastest = false;
    // 全開スパート（v35、SKILL-014）のレース中状態
    r.fullSpurtActive = false;
    r.fullSpurtSpeed = 0;
    r.fullSpurtStartPos = null;
    r.fullSpurtAddPrev = 0;
    r.fullSpurtMaxAdd = 0;
    r.pacingBoostActivations = 0;
    r.wisdomBuffRateSum = 0;
    r.wisdomBuffFrames = 0;
    r.downhillActive = false;
    r.downhillNextJudge = 0;
    r.downhillNextEnd = Infinity;
    r.pkNextCheck = 0;
    r.pkFactor = 1;
    r.pkUntil = -1;
    r.pkMode = null;
    r.pkStartPos = 0;
    r.pkEndGap = null;
    r.pkStyleJp = null;
    r.kakariStyleJp = null;
    r.laneTarget = null;
    r.laneMode = null;
    r.overtakeModeUntil = -1;
    r.pacingNext = 0;
    r.pacingAdd = 0;
    r.pacingUntil = -1;
    // RACE-005（umasim ベース中盤温存）: v38 で正式採用し既定で有効。
    // config.staminaKeepModel === "off" の場合のみ無効（検証用）
    r.staminaKeepTrial = config.staminaKeepModel !== "off";
    r.spurtFallbackSlowest = config.spurtFallbackSlowest === true;
    r.staminaKeeping = false;
    r.staminaKeepEntered = false;
    r.staminaKeepDistance = 0;
    r.staminaKeepShortfallFirstHp = null;
    r.staminaKeepShortfallMaxHp = 0;
    r.disputeUntil = -1;
    r.disputeAdd = 0;
    r.disputeFactor = 1;
    r.disputeCooldownUntil = -1;
    r.disputeGroupKey = null;
    r.chaseTimer = 0;
    r.chaseActive = false;
    r.chaseTargetAdd = 0;
    r.chaseAccelAdd = 0;
    r.chasePartners = null;
    // 追い比べのグループモデル（v34）: 所属グループID（未参加・
    // 終了後も名簿として保持）と相手ごとの候補継続時間
    r.chaseGroup = null;
    r.chaseCandidateTimes = new Map();
    // Weaving History の効果時間倍率（v34）: 有効期限と倍率
    r.durationMultiplierUntil = null;
    r.durationMultiplierValue = 1;
    // 足を貯める／脚色十分（CHARGE-001）のレース中状態
    r.chargeConserved = 0;
    r.chargeBankTimer = 0;
    r.chargeCooldown = 0;
    r.chargeActivityCoef = 1;
    r.chargeReleased = false;
    r.chargeAccelValue = 0;
    r.chargeUntil = -1;
    r.chargeKakariPrev = false;
    r.frameEvents = {};
    r.skills = r.skillDefs.map(({ key, def }) => {
      const entry = {
        key,
        def,
        name: def.name,
        kind: def.kind,
        outcome: null,
        stages: [],
        activations: 0,
        forced: false,
        streams: null,
      };
      const streams = {
        wisdom: makeStream(seed, trial, "wisdom", r.index, key),
        position: makeStream(seed, trial, "position", r.index, key),
        activationChance: makeStream(seed, trial, "activationChance", r.index, key),
        // v24: hpDrain の lottery 抽選専用（博打うち等の隠し効果）
        hpLottery: makeStream(seed, trial, "hpLottery", r.index, key),
      };
      entry.streams = streams;
      if (isPassiveSkill(def)) {
        const applied = r.passiveResults.get(key) ?? false;
        entry.outcome = applied ? "activated" : "conditionFail";
        entry.activations = applied ? 1 : 0;
        if (applied) {
          r.trackers.totalActivations++;
          // v29（案2 機構差候補3・案1）: パッシブはゲーム側ではレース開始時
          // （フェーズ0）に通常発動として数えられるため、フェーズ別カウンタ
          // [0] にも加算する。従来は total のみで、activate_count_start
          // （scope=early）の条件がパッシブ主体の構成で届かなかった
          r.trackers.activationsByPhaseIndex[0]++;
          r.trackers.activatedSkillNames.add(def.name);
        }
        return entry;
      }
      if (isStartSkill(def)) {
        // スタート系スキルは賢さ抽選のみを行い、結果は出遅れ抽選（名前判定）に反映済み
        let outcome = "activated";
        if (def.wisdomCheck && streams.wisdom() >= skillActivationRate(r.stats.wisdom)) {
          outcome = "wisdomFail";
        }
        entry.outcome = outcome;
        entry.activations = outcome === "activated" ? 1 : 0;
        if (outcome === "activated") {
          r.trackers.totalActivations++;
          // v29（案2 機構差候補3・案1）: スタート系スキルもゲーム側では
          // 開始時に通常発動としてフェーズ0のカウントに入る
          r.trackers.activationsByPhaseIndex[0]++;
          r.trackers.activatedSkillNames.add(def.name);
        }
        return entry;
      }
      r.currentSkillName = def.name;
      const prep = prepareSkillStages(def, r, ctx, streams);
      r.currentSkillName = null;
      entry.outcome = prep.outcome === "ready" ? "ready" : prep.outcome;
      entry.reason = prep.reason;
      entry.stages = prep.stages ?? [];
      return entry;
    });
  }

  // v4: パッシブの forceActivate（コネクト等）をレース開始時に適用する。
  // コネクトはカテゴリ「パッシブ」・賢さ判定なしの常時適用スキルであり、
  // 発動位置を抽選する通常経路では、抽選位置が対象者の完走後になって
  // 強制発動が漏れる場合があった（v3 の標準シナリオで 78/80 止まり）。
  // ここで強制発動したスキルは ctx.setupFired に集め、メインループの
  // 第1フレームで frameFired に流す。これにより event 条件
  // （namedSkillActivated 等）が開始時の発動にも反応できる
  // （“METI”レゾナンスがシンパシーの開始時強制発動に連鎖する）
  ctx.setupFired = [];
  {
    const savedFired = ctx.frameFired;
    ctx.frameFired = ctx.setupFired;
    for (const r of runners) {
      for (const key of r.passiveForceActivateKeys ?? []) {
        const entry = (r.skills ?? []).find((s) => s.key === key);
        if (entry && entry.outcome === "activated") {
          forceActivateNamedSkill(r, entry, ctx, 0);
        }
      }
    }
    ctx.frameFired = savedFired;
  }
  let setupFiredPending = ctx.setupFired.length > 0;

  // メインループ。フレーム更新は同期型（全頭を同一スナップショットで
  // 計算し一斉適用）で、ゲーム側の逐次型に対する近似である（v27 で
  // 明記、kachi 差分 #1・案A）。反復順はプリセット登録順であり、
  // これをエントリー順と定義する（枠番は更新順に使わない）
  const d = course.distance;
  let time = 0;
  const pairTimers = new Map();
  // ペースメーカー選定の状態（v27、kachi 新方式。#3）
  const pmState = createPacemakerState();
  let prevPositions = runners.map((r) => r.position);
  while (time <= 600) {
    if (runners.every((r) => r.finished)) break;
    // vtグラフ用（観測専用）: このフレームの開始時刻を記録する
    // （addIntegral の時間ビン振り分けで使う）
    for (const r of runners) r.frameTime = time;
    ctx.frameFired = [];
    if (setupFiredPending) {
      // v4: 開始時に発動したスキル（コネクトによる強制発動等）を
      // 第1フレームの発動として流し、event 条件の評価対象にする
      ctx.frameFired.push(...ctx.setupFired);
      setupFiredPending = false;
    }
    const order = [...runners].sort((a, b) => b.position - a.position || a.index - b.index);
    order.forEach((r, i) => {
      r.rank = i + 1;
    });
    const leaderPos = Math.max(...runners.map((r) => r.position));
    const lastPos = Math.min(...runners.map((r) => r.position));
    for (const r of runners) {
      const ev = {};
      if (r.trackers.lastRank != null) {
        if (r.rank < r.trackers.lastRank) ev.rankUp = true;
        if (r.rank > r.trackers.lastRank) ev.rankDown = true;
      }
      r.frameEvents = ev;
      if (r.position < d / 2) r.trackers.rankHistoryFirstHalf.push(r.rank);
    }
    for (const r of runners) updateSpecialStates(r, time, course, d);
    updateInteractions(runners, time, pairTimers, d, course.finalStraightStartM ?? null);
    updatePacemaker(pmState, runners, d);
    for (const r of runners) {
      updatePositionKeep(r, runners, time, d, pmState);
      updatePacing(r, runners, time, d);
    }
    for (const r of runners) updateChargeUp(r, time, d);
    // スキル判定は移動の前に行う（v27、kachi 差分 #2 の方針B）。
    // 条件はフレーム開始時点の位置で評価され、発動した効果はその
    // フレームの移動に反映される（ゲーム側 tick の pre_update 相当）。
    // priority グループの全頭先行処理は、対象スキルが特定できないため
    // 実装していない（保留。チェックリスト #2）
    const hpBeforeSkills = runners.map((r) => r.hp);
    processSkills(runners, ctx, time, leaderPos, lastPos);
    // ラストスパート再計算（v27、kachi 差分 #16）: 終盤にスキルで
    // HP が変わったら、開始距離を保持したまま速度だけを解き直す。
    // 再計算が失敗系なら旧値を全て保持する（recalcSpurtSpeed）
    runners.forEach((r, i) => {
      if (r.spurt && r.hp !== hpBeforeSkills[i] && r.position >= (d * 16) / 24) {
        recalcSpurtSpeed(r, r.wisdomRatio, r.streams.spurt);
      }
    });
    // RACE-005: 温存中に回復スキルで HP が増えたら
    // その場で再判定し、閾値を満たせば温存を解除する（umasim の
    // doHeal → applyPositionCompetition 呼び直しに対応）
    runners.forEach((r, i) => {
      if (
        r.staminaKeepTrial &&
        r.staminaKeeping &&
        r.hp > hpBeforeSkills[i] &&
        r.position >= d * V1_PARAMS.staminaKeepZoneStartRatio &&
        r.position < d * V1_PARAMS.staminaKeepReleaseRatio
      ) {
        releaseStaminaKeepIfRecovered(r);
      }
    });
    const moves = runners.map((r) => computeMove(r, runners, time, ctx));
    runners.forEach((r, i) => {
      const mv = moves[i];
      if (!mv) return;
      const prevPos = r.position;
      r.speed = mv.speed;
      r.laneMovedPrevFrame = Math.abs(mv.lane - r.lane) > 1e-9;
      r.lane = mv.lane;
      r.laneVel = mv.laneVel ?? 0;
      r.targetSpeed = mv.targetSpeed ?? r.targetSpeed;
      r.hp = Math.max(mv.hp, 0);
      r.position = mv.position;
      if (!r.finished && r.position >= d) {
        r.finished = true;
        r.finishTimeSec = mv.speed > 0 ? time + (d - prevPos) / mv.speed : time + DT;
        r.finishSpeed = mv.speed;
        r.position = d;
      }
    });
    // RACE-005 の観測: 温存していた距離を積算する
    if (runners.some((r) => r.staminaKeepTrial)) {
      runners.forEach((r) => {
        if (r.staminaKeeping) {
          r.staminaKeepDistance += Math.max(0, r.position - prevPositions[r.index]);
        }
      });
    }
    runners.forEach((r) => {
      if (!r.started) return;
      for (const o of runners) {
        if (o.index === r.index || !o.started) continue;
        if (prevPositions[r.index] <= prevPositions[o.index] && r.position > o.position) {
          r.trackers.overtakeCount++;
          r.trackers.overtakesByPhaseIndex[phaseAtRatio(r.position / d)]++;
          if (course.finalCornerStartM != null && r.position >= course.finalCornerStartM) {
            r.trackers.overtakesAfterFinalCorner++;
          }
        }
      }
    });
    accumulateTrackers(runners);
    for (const r of runners) {
      r.effects = r.effects.filter((e) => e.instant || time < e.until);
      r.trackers.lastRank = r.rank;
    }
    prevPositions = runners.map((r) => r.position);
    // vtグラフ用（観測専用）: このフレームに走行していた個体の速度を
    // 0.25秒ビンへ蓄積する。ゴール済みの個体は、ゴールしたフレーム
    // （finishTimeSec がフレーム開始時刻より後）までを含み、それ以降の
    // フレームは平均から除外する
    for (const r of runners) {
      if (r.finishTimeSec == null || r.finishTimeSec > time) {
        const b = Math.floor(time / VT_BIN_SEC);
        r.vtSpeedSum[b] = (r.vtSpeedSum[b] ?? 0) + (r.speed ?? 0);
        r.vtSpeedCount[b] = (r.vtSpeedCount[b] ?? 0) + 1;
      }
    }
    if (trace) {
      // 観測専用のスナップショット（計算には一切影響しない）
      const r2 = (x) => Math.round(x * 100) / 100;
      trace.push({
        t: r2(time),
        runners: runners.map((r) => [
          r2(r.position),
          r2(r.lane),
          r2(r.speed ?? 0),
          (r.kakariActive ? TRACE_FLAG_BITS.kakari : 0) |
            (r.inSpurt ? TRACE_FLAG_BITS.spurt : 0) |
            (r.blocked ? TRACE_FLAG_BITS.blocked : 0) |
            (r.chaseActive ? TRACE_FLAG_BITS.chase : 0),
          TRACE_PK_CODES[r.pkMode] ?? 0,
        ]),
      });
    }
    time += DT;
  }

  // レース終了時点で掛かりが続いていた個体は、ゴール時刻でエピソードを閉じる
  for (const r of runners) {
    if (r.kakariActive && r.kakariEpisodeStart != null) {
      r.kakariEpisodes.push((r.finishTimeSec ?? time) - r.kakariEpisodeStart);
      r.kakariEpisodeStart = null;
      r.kakariActive = false;
    }
  }

  const finalOrder = [...runners].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTimeSec - b.finishTimeSec;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.position - a.position || a.index - b.index;
  });
  finalOrder.forEach((r, i) => {
    r.finalRank = i + 1;
  });
  for (const r of runners) {
    for (const entry of r.skills) {
      if (entry.outcome === "ready") {
        entry.outcome = entry.activations > 0 ? "activated" : "conditionFail";
      }
    }
  }
  return {
    results: runners.map((r) => ({
      index: r.index,
      name: r.name,
      rank: r.finalRank,
      finishTimeSec: r.finishTimeSec,
      goalSpeed: r.finishSpeed ?? null,
      // vtグラフ用（観測専用）: 0.25秒ビン別の平均速度（m/s）。
      // ゴールしたフレームのビンまでを含み、それ以降のビンは無い
      vtSpeedBins: vtMeanBins(r.vtSpeedSum, r.vtSpeedCount),
      gate: r.gate,
      initialLane: r.initialLane,
      lane: r.lane,
      laneTarget: r.laneTarget ?? null,
      laneMode: r.laneMode ?? null,
      fcLaneFixed: r.fcLaneFixed ?? null,
      innerLaneRandom: r.innerLaneRandom ?? null,
      innerLaneBonusFrames: r.innerLaneBonusFrames ?? 0,
      // 足を貯める／脚色十分（CHARGE-001、v27）: PowerStat・最終蓄積量・
      // 解放の有無と解放加速度
      chargePowerStat: r.chargePowerStat ?? 0,
      chargeConserved: r.chargeConserved ?? 0,
      chargeReleased: r.chargeReleased ?? false,
      chargeAccelValue: r.chargeAccelValue ?? 0,
      // 2026年日本版 追加システム（v35）の観測値: 全開スパートの
      // 発動有無と全開加算の最大値、リード確保の倍率発動回数、
      // 賢さ強化の倍率（自前効果が発動していたフレームの平均）
      fullSpurtActivated: r.fullSpurtActive === true,
      fullSpurtMaxAdd: r.fullSpurtMaxAdd ?? 0,
      pacingBoostActivations: r.pacingBoostActivations ?? 0,
      wisdomBuffRateAvg:
        r.wisdomBuffFrames > 0 ? r.wisdomBuffRateSum / r.wisdomBuffFrames : 0,
      popularity: r.popularity,
      // スタミナ観測値（サイト結果表示用、観測専用）:
      // initialHp = レース開始時のHP、finalHp = ゴール時点（未完走は
      // 時間切れ時点）の残HP、conserved = 終盤に温存（judgeSpurt
      // 不成立）が1回以上起きたか、spurtEstablished = スパート判定が
      // 成立したままゴールしたか
      initialHp: r.initialHp ?? 0,
      finalHp: r.hp ?? 0,
      conserved: r.spurtConserveObserved ?? false,
      // 観測専用: 温存した試行での「フルスパート即開始に不足していた
      // HP量」（judgeSpurt 記録。初回判定分と試行内最大値）
      conserveShortfallFirstHp: r.spurtShortfallFirstHp ?? null,
      conserveShortfallMaxHp: r.spurtShortfallMaxHp ?? null,
      spurtEstablished: r.spurt != null,
      // RACE-005（umasim ベース中盤温存）の観測値: 温存に1回以上
      // 突入したか、温存していた距離、
      // 突入時点で不足していたHP量（初回分と試行内最大値）
      staminaKeepEntered: r.staminaKeepEntered ?? false,
      staminaKeepDistance: r.staminaKeepDistance ?? 0,
      staminaKeepShortfallFirstHp: r.staminaKeepShortfallFirstHp ?? null,
      staminaKeepShortfallMaxHp: r.staminaKeepShortfallMaxHp ?? 0,
      style: r.styleJp,
      declaredStyle: r.declaredStyleJp ?? r.styleJp,
      styleChange: r.styleChange ?? null,
      team: r.team ?? null,
      visionMeters: r.visionBase ?? V1_PARAMS.visionMeters,
      kakariEpisodes: [...(r.kakariEpisodes ?? [])],
      skills: r.skills.map((s) => ({
        key: s.key,
        name: s.name,
        kind: s.kind,
        outcome: s.outcome,
        activations: s.activations,
        forced: s.forced,
        integralMeters: r.integralBySkill?.get(s.key) ?? 0,
        // バ身収益グラフ用: 10mビン別の積分量（m）。合計は integralMeters と一致する
        integralBins: denseBins(
          r.integralBinsBySkill?.get(s.key),
          Math.ceil(course.distance / INTEGRAL_BIN_M),
        ),
        // vtグラフ用: 0.25秒ビン別の積分量（m）。合計は integralMeters と一致する
        integralTimeBins: denseBins(
          r.integralTimeBinsBySkill?.get(s.key),
          (r.vtSpeedSum ?? []).length,
        ),
      })),
    })),
    unevaluated: [...ctx.unevaluated],
  };
}

// ---------------------------------------------------------------------------
// 複数試行の実行と集計: runTrials(config, { trials, seed })
// 集計の恒等式: 発動 + 賢さ不発 + 条件不発 + 無効 + 強制発動 = 試行数
// （強制発動は発動率の分子に含める）
// ---------------------------------------------------------------------------
export function runTrials(config, options = {}) {
  const trials = options.trials ?? 80;
  const seed = options.seed ?? 1;
  // 反実仮想用: 指定スキルを対象個体から除外した構成で回す。
  // 乱数はスキル別ストリーム分離のため、除外しても他の乱数はずれない
  let raceConfig = config;
  if (options.excludeSkill) {
    const { runnerIndex, skillKey } = options.excludeSkill;
    raceConfig = {
      ...config,
      runners: config.runners.map((raw, i) =>
        i === runnerIndex
          ? { ...raw, skills: (raw.skills ?? []).filter((d) => d.key !== skillKey) }
          : raw,
      ),
    };
  }
  // RACE-005（正式定義）: options で明示された場合のみレース設定へ
  // 伝播させる。未指定時はエンジン既定（有効）がそのまま効く
  if (options.staminaKeepModel != null || options.spurtFallbackSlowest != null) {
    raceConfig = {
      ...raceConfig,
      staminaKeepModel: options.staminaKeepModel,
      spurtFallbackSlowest: options.spurtFallbackSlowest,
    };
  }
  const rawRunners = raceConfig.runners;
  const n = rawRunners.length;
  const runners = rawRunners.map((raw, i) => ({
    index: i,
    name: raw.name ?? `Runner${i + 1}`,
    team: raw.team ?? null,
    wins: 0,
    winRate: 0,
    avgRank: 0,
    avgFinishTimeSec: null,
    avgGoalSpeed: null,
    rankCounts: new Array(n).fill(0),
    winnerShareWhenNotWon: [],
    kakariStats: null,
    styleCounts: null,
    // 脚質変更（styleChange、v5）: 変更が起きた試行数と変更記録
    styleChangedTrials: 0,
    styleChange: null,
    skills: [],
  }));
  const skillAgg = rawRunners.map((raw) => {
    const map = new Map();
    for (const def of raw.skills ?? []) {
      map.set(def.key, {
        key: def.key,
        name: def.name,
        kind: def.kind,
        activated: 0,
        wisdomFail: 0,
        conditionFail: 0,
        disabled: 0,
        forceActivated: 0,
        totalActivations: 0,
        // 不発（賢さ不発＋条件不発）の着順別内訳（サイト結果表示用）
        // 1着 / 2〜3着 / 4着以下 の3区分
        failRank1: 0,
        failRank23: 0,
        failRank4Plus: 0,
        // 不発の着順区分×原因の6カウンタ（サイトのスキル発動表3段化用、
        // 観測専用）。賢さ側3つの合計 = wisdomFail、条件側3つの合計 =
        // conditionFail、区分ごとの合計 = failRank* と一致する
        failRank1Wisdom: 0,
        failRank1Condition: 0,
        failRank23Wisdom: 0,
        failRank23Condition: 0,
        failRank4PlusWisdom: 0,
        failRank4PlusCondition: 0,
        // 発動（activated + forceActivated）の着順区分別カウンタ
        // （観測専用、サイトのスキル表の発動表示用）。区分ごとの合計は
        // activated + forceActivated と一致し、区分ごとに
        // 発動 + 賢さ不発 + 条件不発 + 無効 = 区分試行数 が成り立つ
        actRank1: 0,
        actRank23: 0,
        actRank4Plus: 0,
        contributionClass: classifySkillContribution(def),
        intSum: 0,
        intActCount: 0,
        intMax: null,
        intMin: null,
        // バ身収益グラフ用: 10mビン × 着順区分の積分量合計（m）。
        // 区分は不発の着順別内訳と同じ 全体 / 1着 / 2〜3着 / 4着以下
        binAll: [],
        binRank1: [],
        binRank23: [],
        binRank4Plus: [],
        // vtグラフ用: 0.25秒ビン別の積分量合計（m、全試行分）
        timeBinAll: [],
      });
    }
    return map;
  });
  const rankSums = new Array(n).fill(0);
  const timeSums = new Array(n).fill(0);
  const finishCounts = new Array(n).fill(0);
  const goalSpeedSums = new Array(n).fill(0);
  const goalSpeedCounts = new Array(n).fill(0);
  // 掛かり統計（v3）と脚質抽選の内訳（v3）
  const kakariTrialsWith = new Array(n).fill(0);
  const kakariEpisodeCounts = new Array(n).fill(0);
  const kakariDurationSums = new Array(n).fill(0);
  const kakariDurationMax = new Array(n).fill(0);
  // スタミナ観測の集計（サイト結果表示用）:
  // 消費割合 = (初期HP - ゴール時HP) / 初期HP（回復スキルで増えた分は
  // 差し引かれる正味の消費割合）、温存 = 終盤に judgeSpurt が
  // 1回以上不成立だった試行、HP切れ = ゴール時HPが0の試行
  const staminaConsumptionSums = new Array(n).fill(0);
  const conserveTrials = new Array(n).fill(0);
  const hpDepletedTrials = new Array(n).fill(0);
  // 推奨回復量（サイト結果表示用）: 温存した試行の初回スパート判定で
  // 不足していたHP量（初期HP比%）の最大値
  const recommendedRecoveryMax = new Array(n).fill(0);
  // RACE-005（中盤温存、正式定義）の集計（サイト結果表示用）:
  // 突入した試行数、温存距離の合計、必要回復量（初回突入時点で不足
  // していたHP量を初期HP比%で表したものの最大値）
  const staminaKeepTrials = new Array(n).fill(0);
  const staminaKeepDistanceSums = new Array(n).fill(0);
  const staminaKeepRecoveryMax = new Array(n).fill(0);
  // 試行ごとの着順（個体index順）。サイトのリプレイ選択肢の表示用
  const trialRanks = [];
  // vtグラフ用（観測専用）: 個体ごと・着順区分ごとのビン別
  // 「試行ごとのビン平均速度」の合計と寄与試行数
  const vtAgg = rawRunners.map(() => ({
    sumAll: [], cntAll: [], sumRank1: [], cntRank1: [],
    sumRank23: [], cntRank23: [], sumRank4Plus: [], cntRank4Plus: [],
  }));
  const hasStyleWeights = rawRunners.some((raw) => raw.styleWeights);
  const styleCountMaps = rawRunners.map(() => ({}));
  // notWonWinner[i][j] = 個体 i が勝てなかった試行で個体 j が勝った回数
  const notWonWinner = rawRunners.map(() => new Array(n).fill(0));
  const unevaluated = new Set();
  for (let t = 0; t < trials; t++) {
    const { results, unevaluated: un } = runRace(raceConfig, t, seed);
    for (const u of un) unevaluated.add(u);
    trialRanks.push(results.map((r) => r.rank));
    // 進捗通知（任意のコールバック。観測専用で挙動には影響しない）
    if (options.onProgress) options.onProgress(t + 1, trials);
    const winner = results.find((r) => r.rank === 1);
    for (const rr of results) {
      const agg = runners[rr.index];
      agg.rankCounts[rr.rank - 1]++;
      if (rr.rank === 1) agg.wins++;
      else if (winner) notWonWinner[rr.index][winner.index]++;
      rankSums[rr.index] += rr.rank;
      if (rr.finishTimeSec != null) {
        timeSums[rr.index] += rr.finishTimeSec;
        finishCounts[rr.index]++;
      }
      if (rr.goalSpeed != null) {
        goalSpeedSums[rr.index] += rr.goalSpeed;
        goalSpeedCounts[rr.index]++;
      }
      if (rr.initialHp > 0) {
        staminaConsumptionSums[rr.index] += (rr.initialHp - rr.finalHp) / rr.initialHp;
      }
      if (rr.conserved) conserveTrials[rr.index]++;
      if (rr.conserved && rr.conserveShortfallFirstHp != null && rr.initialHp > 0) {
        const pct = (rr.conserveShortfallFirstHp / rr.initialHp) * 100;
        if (pct > recommendedRecoveryMax[rr.index]) {
          recommendedRecoveryMax[rr.index] = pct;
        }
      }
      if (rr.finalHp <= 0) hpDepletedTrials[rr.index]++;
      if (rr.staminaKeepEntered) {
        staminaKeepTrials[rr.index]++;
        if (rr.staminaKeepShortfallFirstHp != null && rr.initialHp > 0) {
          const pct = (rr.staminaKeepShortfallFirstHp / rr.initialHp) * 100;
          if (pct > staminaKeepRecoveryMax[rr.index]) {
            staminaKeepRecoveryMax[rr.index] = pct;
          }
        }
      }
      staminaKeepDistanceSums[rr.index] += rr.staminaKeepDistance ?? 0;
      const episodes = rr.kakariEpisodes ?? [];
      if (episodes.length) kakariTrialsWith[rr.index]++;
      kakariEpisodeCounts[rr.index] += episodes.length;
      for (const dur of episodes) {
        kakariDurationSums[rr.index] += dur;
        if (dur > kakariDurationMax[rr.index]) kakariDurationMax[rr.index] = dur;
      }
      if (hasStyleWeights && rr.style) {
        styleCountMaps[rr.index][rr.style] = (styleCountMaps[rr.index][rr.style] ?? 0) + 1;
      }
      if (rr.styleChange) {
        agg.styleChangedTrials++;
        agg.styleChange ??= rr.styleChange;
      }
      // vtグラフ用: この試行のビン別平均速度を着順区分へ加算する。
      // ゴール済みの試行は vtSpeedBins 自体がゴール時点で終わっている
      // ため、ビンごとの寄与試行数（分母）は走行中だった試行だけになる
      const va = vtAgg[rr.index];
      const vb = rr.vtSpeedBins ?? [];
      for (let b = 0; b < vb.length; b++) {
        va.sumAll[b] = (va.sumAll[b] ?? 0) + vb[b];
        va.cntAll[b] = (va.cntAll[b] ?? 0) + 1;
        if (rr.rank === 1) {
          va.sumRank1[b] = (va.sumRank1[b] ?? 0) + vb[b];
          va.cntRank1[b] = (va.cntRank1[b] ?? 0) + 1;
        } else if (rr.rank <= 3) {
          va.sumRank23[b] = (va.sumRank23[b] ?? 0) + vb[b];
          va.cntRank23[b] = (va.cntRank23[b] ?? 0) + 1;
        } else {
          va.sumRank4Plus[b] = (va.sumRank4Plus[b] ?? 0) + vb[b];
          va.cntRank4Plus[b] = (va.cntRank4Plus[b] ?? 0) + 1;
        }
      }
      const map = skillAgg[rr.index];
      for (const s of rr.skills) {
        const a = map.get(s.key);
        if (!a) continue;
        if (s.outcome === "activated") a.activated++;
        else if (s.outcome === "wisdomFail") a.wisdomFail++;
        else if (s.outcome === "conditionFail") a.conditionFail++;
        else if (s.outcome === "disabled") a.disabled++;
        else if (s.outcome === "forceActivated") a.forceActivated++;
        if (s.outcome === "wisdomFail" || s.outcome === "conditionFail") {
          const wis = s.outcome === "wisdomFail";
          if (rr.rank === 1) {
            a.failRank1++;
            if (wis) a.failRank1Wisdom++; else a.failRank1Condition++;
          } else if (rr.rank <= 3) {
            a.failRank23++;
            if (wis) a.failRank23Wisdom++; else a.failRank23Condition++;
          } else {
            a.failRank4Plus++;
            if (wis) a.failRank4PlusWisdom++; else a.failRank4PlusCondition++;
          }
        }
        if (s.outcome === "activated" || s.outcome === "forceActivated") {
          if (rr.rank === 1) a.actRank1++;
          else if (rr.rank <= 3) a.actRank23++;
          else a.actRank4Plus++;
        }
        a.totalActivations += s.activations;
        // 積分型の集計: 最大/最小/発動あたり平均は「発動した試行」を母集団にする
        if (a.contributionClass.type === "integral") {
          a.intSum += s.integralMeters ?? 0;
          // バ身収益グラフ用: この試行のビン別積分量を着順区分へ加算する
          if (s.integralBins && s.integralBins.length) {
            addBinsInto(a.binAll, s.integralBins);
            if (rr.rank === 1) addBinsInto(a.binRank1, s.integralBins);
            else if (rr.rank <= 3) addBinsInto(a.binRank23, s.integralBins);
            else addBinsInto(a.binRank4Plus, s.integralBins);
          }
          // vtグラフ用: この試行の時間ビン別積分量を加算する
          if (s.integralTimeBins && s.integralTimeBins.length) {
            addBinsInto(a.timeBinAll, s.integralTimeBins);
          }
          if (s.outcome === "activated" || s.outcome === "forceActivated") {
            a.intActCount++;
            const v = s.integralMeters ?? 0;
            a.intMax = a.intMax == null ? v : Math.max(a.intMax, v);
            a.intMin = a.intMin == null ? v : Math.min(a.intMin, v);
          }
        }
      }
    }
  }
  runners.forEach((agg, i) => {
    agg.winRate = trials ? agg.wins / trials : 0;
    agg.avgRank = trials ? rankSums[i] / trials : 0;
    // 平均タイムは完走した試行だけで平均する（未完走を 0 として薄めない）
    agg.avgFinishTimeSec = finishCounts[i] ? timeSums[i] / finishCounts[i] : null;
    agg.avgGoalSpeed = goalSpeedCounts[i] ? goalSpeedSums[i] / goalSpeedCounts[i] : null;
    agg.finishCount = finishCounts[i];
    // 掛かり統計: 発生した試行数・回数と、掛かった場合の継続秒数の分布
    agg.kakariStats = {
      trialsWithKakari: kakariTrialsWith[i],
      kakariTrialRate: trials ? kakariTrialsWith[i] / trials : 0,
      totalEpisodes: kakariEpisodeCounts[i],
      episodesPerTrial: trials ? kakariEpisodeCounts[i] / trials : 0,
      totalDurationSec: kakariDurationSums[i],
      avgDurationSec: kakariEpisodeCounts[i]
        ? kakariDurationSums[i] / kakariEpisodeCounts[i]
        : null,
      maxDurationSec: kakariEpisodeCounts[i] ? kakariDurationMax[i] : null,
      avgDurationPerTrialSec: trials ? kakariDurationSums[i] / trials : 0,
    };
    agg.staminaStats = {
      // 平均スタミナ消費（%）: 試行ごとの正味消費割合の平均 ×100
      avgConsumptionPct: trials ? (staminaConsumptionSums[i] / trials) * 100 : 0,
      // 持久力温存の発生率（%）: 終盤に温存が1回以上起きた試行の割合
      conserveRate: trials ? conserveTrials[i] / trials : 0,
      conserveTrials: conserveTrials[i],
      // 参考値（HP切れ＝ゴール時HP 0 の試行の割合）
      hpDepletedRate: trials ? hpDepletedTrials[i] / trials : 0,
      hpDepletedTrials: hpDepletedTrials[i],
      // 推奨回復量（%）: 温存した試行の初回スパート判定時点で、スパート
      // 速度のままゴール手前まで持ち切るのに不足していたHP量を初期HP比
      // で表したものの最大値。その量の回復（初期HP比%）が判定時点までに
      // あれば、全試行で温存を回避できた計算になる。温存が一度も発生
      // しなかった個体は 0
      recommendedRecoveryPct: recommendedRecoveryMax[i],
      // RACE-005（中盤温存、正式定義）: 1回以上温存に突入した試行の
      // 割合と回数、平均温存距離、必要回復量（%）。必要回復量は初回
      // 突入時点で不足していたHP量（初期HP比%）の全試行最大値で、
      // その量が突入判定時点までに回復済みであれば全試行で突入を
      // 回避できた計算になる（突入が一度も無かった個体は 0）
      staminaKeepRate: trials ? staminaKeepTrials[i] / trials : 0,
      staminaKeepTrials: staminaKeepTrials[i],
      avgStaminaKeepDistanceM: trials ? staminaKeepDistanceSums[i] / trials : 0,
      staminaKeepRecoveryPct: staminaKeepRecoveryMax[i],
    };
    agg.styleCounts = rawRunners[i].styleWeights ? styleCountMaps[i] : null;
    const notWon = trials - agg.wins;
    agg.winnerShareWhenNotWon =
      notWon > 0
        ? notWonWinner[i]
            .map((count, j) => ({ index: j, name: runners[j].name, count, rate: count / notWon }))
            .filter((x) => x.count > 0)
            .sort((a, b) => b.count - a.count || a.index - b.index)
        : [];
    // バ身収益グラフ用: 着順区分の試行数（n）とビン数の共通長
    const nRank1 = agg.rankCounts[0] ?? 0;
    const nRank23 = (agg.rankCounts[1] ?? 0) + (agg.rankCounts[2] ?? 0);
    const nRank4Plus = trials - nRank1 - nRank23;
    let binCount = Math.ceil((raceConfig.course?.distance ?? 0) / INTEGRAL_BIN_M);
    let timeBinCount = 0;
    for (const a of skillAgg[i].values()) {
      binCount = Math.max(
        binCount,
        a.binAll.length,
        a.binRank1.length,
        a.binRank23.length,
        a.binRank4Plus.length,
      );
      timeBinCount = Math.max(timeBinCount, a.timeBinAll.length);
    }
    // vtグラフ用: 着順区分ごとのビン別平均速度（m/s）と走行中試行数。
    // counts は区分ごとの試行数（n）で、ビンごとの分母は classes.*.n
    // （ゴール済みの試行はゴール時点以降のビンに寄与しない）
    const va = vtAgg[i];
    const vtLen = Math.max(
      va.sumAll.length,
      va.sumRank1.length,
      va.sumRank23.length,
      va.sumRank4Plus.length,
    );
    agg.vtGraph = {
      binWidthSec: VT_BIN_SEC,
      counts: { all: trials, rank1: nRank1, rank23: nRank23, rank4plus: nRank4Plus },
      classes: {
        all: vtClassSeries(va.sumAll, va.cntAll, vtLen),
        rank1: vtClassSeries(va.sumRank1, va.cntRank1, vtLen),
        rank23: vtClassSeries(va.sumRank23, va.cntRank23, vtLen),
        rank4plus: vtClassSeries(va.sumRank4Plus, va.cntRank4Plus, vtLen),
      },
    };
    agg.skills = [...skillAgg[i].values()].map((a) => {
      const isInt = a.contributionClass.type === "integral";
      const avgPerAct = isInt && a.intActCount > 0 ? a.intSum / a.intActCount : null;
      const expectation = isInt && trials > 0 ? a.intSum / trials : null;
      return {
        key: a.key,
        name: a.name,
        kind: a.kind,
        activated: a.activated,
        wisdomFail: a.wisdomFail,
        conditionFail: a.conditionFail,
        disabled: a.disabled,
        forceActivated: a.forceActivated,
        totalActivations: a.totalActivations,
        failRank1: a.failRank1,
        failRank23: a.failRank23,
        failRank4Plus: a.failRank4Plus,
        failRank1Wisdom: a.failRank1Wisdom,
        failRank1Condition: a.failRank1Condition,
        failRank23Wisdom: a.failRank23Wisdom,
        failRank23Condition: a.failRank23Condition,
        failRank4PlusWisdom: a.failRank4PlusWisdom,
        failRank4PlusCondition: a.failRank4PlusCondition,
        actRank1: a.actRank1,
        actRank23: a.actRank23,
        actRank4Plus: a.actRank4Plus,
        activationRateAll: trials ? (a.activated + a.forceActivated) / trials : 0,
        activationRateExcludingWisdomFail:
          trials - a.wisdomFail > 0
            ? (a.activated + a.forceActivated) / (trials - a.wisdomFail)
            : null,
        contribution: {
          type: a.contributionClass.type,
          label: a.contributionClass.label,
          avgPerActivationM: avgPerAct,
          expectationM: expectation,
          maxM: isInt && a.intActCount > 0 ? a.intMax : null,
          minM: isInt && a.intActCount > 0 ? a.intMin : null,
          avgPerActivationBodies: avgPerAct != null ? avgPerAct / BODY_LENGTH_M : null,
          expectationBodies: expectation != null ? expectation / BODY_LENGTH_M : null,
        },
        // バ身収益グラフ用（積分型のみ）: 10mビン × 着順区分の積分量
        // 合計（m）と区分ごとの試行数。平均化とバ身換算は表示側で行う。
        // binSumsM.all の総和は contribution.expectationM × 試行数 と一致し、
        // 各ビンで all = rank1 + rank23 + rank4plus が成り立つ
        revenue: isInt
          ? {
              binWidthM: INTEGRAL_BIN_M,
              counts: { all: trials, rank1: nRank1, rank23: nRank23, rank4plus: nRank4Plus },
              binSumsM: {
                all: denseBins(a.binAll, binCount),
                rank1: denseBins(a.binRank1, binCount),
                rank23: denseBins(a.binRank23, binCount),
                rank4plus: denseBins(a.binRank4Plus, binCount),
              },
            }
          : null,
        // vtグラフ用（積分型のみ）: 0.25秒ビン別の積分量合計（m）。
        // 総和は contribution.expectationM × 試行数 と一致する。
        // 表示側は任意の1秒窓（4ビン）の合計を試行数で割って
        // 「窓内貢献度（試行平均 m）」として使う
        timeBins: isInt
          ? {
              binWidthSec: VT_BIN_SEC,
              sumsM: denseBins(a.timeBinAll, timeBinCount),
            }
          : null,
      };
    });
    // 初期ソートは獲得距離の期待値順（積分型が先、対象外は元の並びを維持）
    agg.skills = agg.skills
      .map((s, idx) => ({ s, idx }))
      .sort((x, y) => {
        const xi = x.s.contribution.type === "integral";
        const yi = y.s.contribution.type === "integral";
        if (xi && yi) {
          return (
            (y.s.contribution.expectationM ?? 0) - (x.s.contribution.expectationM ?? 0) ||
            x.idx - y.idx
          );
        }
        if (xi) return -1;
        if (yi) return 1;
        return x.idx - y.idx;
      })
      .map(({ s }) => s);
  });
  return { trials, seed, runners, unevaluated: [...unevaluated].sort(), trialRanks };
}

// ---------------------------------------------------------------------------
// 反実仮想型（詳細検証モード、v2）
// 同一シード・同一条件で「対象スキルだけを抜いたレース」を回し、差分を取る。
// 符号の約束:
// - timeSavedSec > 0: スキルがあることで対象個体が速くなった
// - distanceM > 0: スキルが稼いだ距離（タイム差 × 本人のゴール時点速度）
// - avgRankDelta > 0: スキルがあることで対象個体の着順が良くなった
// - opponents[].slowedBySkillSec > 0: スキルがあることで相手が遅くなった
// ---------------------------------------------------------------------------
export function runCounterfactual(config, options = {}) {
  const { runnerIndex, skillKey } = options;
  const trials = options.trials ?? 80;
  const seed = options.seed ?? 1;
  const def = config.runners[runnerIndex]?.skills?.find((d) => d.key === skillKey);
  if (!def) {
    throw new Error(
      `反実仮想の対象スキルが見つかりません: runnerIndex=${runnerIndex} skillKey=${skillKey}`,
    );
  }
  const withSkill = runTrials(config, { trials, seed });
  const withoutSkill = runTrials(config, {
    trials,
    seed,
    excludeSkill: { runnerIndex, skillKey },
  });
  const b = withSkill.runners[runnerIndex];
  const w = withoutSkill.runners[runnerIndex];
  const timeSavedSec =
    b.avgFinishTimeSec != null && w.avgFinishTimeSec != null
      ? w.avgFinishTimeSec - b.avgFinishTimeSec
      : null;
  const distanceM =
    timeSavedSec != null && b.avgGoalSpeed ? timeSavedSec * b.avgGoalSpeed : null;
  return {
    runnerIndex,
    runnerName: b.name,
    skillKey,
    skillName: def.name,
    skillKind: def.kind,
    contributionClass: classifySkillContribution(def),
    trials,
    seed,
    withSkill: {
      wins: b.wins,
      winRate: b.winRate,
      avgRank: b.avgRank,
      avgFinishTimeSec: b.avgFinishTimeSec,
      avgGoalSpeed: b.avgGoalSpeed,
      skill: b.skills.find((s) => s.key === skillKey) ?? null,
    },
    withoutSkill: {
      wins: w.wins,
      winRate: w.winRate,
      avgRank: w.avgRank,
      avgFinishTimeSec: w.avgFinishTimeSec,
      avgGoalSpeed: w.avgGoalSpeed,
    },
    timeSavedSec,
    distanceM,
    distanceBodies: distanceM != null ? distanceM / BODY_LENGTH_M : null,
    winRateDelta: b.winRate - w.winRate,
    avgRankDelta: w.avgRank - b.avgRank,
    opponents: withSkill.runners
      .filter((r) => r.index !== runnerIndex)
      .map((r) => {
        const wo = withoutSkill.runners[r.index];
        return {
          index: r.index,
          name: r.name,
          avgFinishTimeWithSec: r.avgFinishTimeSec,
          avgFinishTimeWithoutSec: wo.avgFinishTimeSec,
          slowedBySkillSec:
            r.avgFinishTimeSec != null && wo.avgFinishTimeSec != null
              ? r.avgFinishTimeSec - wo.avgFinishTimeSec
              : null,
        };
      }),
  };
}
