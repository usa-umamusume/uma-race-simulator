// レースシミュレーター HTMLサイト（第2段階）用 Web Worker
//
// エンジン（../race-simulator.mjs）をブラウザ内で実行する。
// スキル解決（buildSkillResolver）とプリセット変換（presetToRunner）は
// CLI版 run.mjs と同一のロジック（サイト側経路でも CLI と同じ結果になる
// ことを検証するため、解決方法は変えない）。
// 第2段階: カスタム個体（プリセットと同一形式）も members 経由で受け取り、
// 同じ presetToRunner で変換する。スキル選択UI用のカタログも init で渡す。
//
// データは同一オリジンから fetch する（ローカルサーバー経由で開く前提。
// serve.mjs 参照）。

import { toModuleCourse } from "../../stamina-prototype/courses-adapter.mjs";
import {
  runRace,
  runTrials,
  SIM_VERSION,
  DT,
  TRACE_PK_CODES,
  TRACE_FLAG_BITS,
} from "../race-simulator.mjs";

const DATA_BASE = "../../"; // files/ ルート（courses.json 等の置き場所）

let cache = null;

async function loadJson(rel) {
  const r = await fetch(new URL(rel, import.meta.url));
  if (!r.ok) throw new Error(`データの読み込みに失敗しました: ${rel} (${r.status})`);
  return r.json();
}

// run.mjs の buildSkillResolver と同一
function buildSkillResolver(dbs) {
  const unique = dbs.unique.records;
  const byId = new Map(unique.map((r) => [r.id, r]));
  const pools = {
    general: dbs.general.records,
    scenarioEvolution: dbs.scenarioEvolution.records,
    umaEvolution: dbs.umaEvolution.records,
  };
  const byUtools = {};
  for (const [source, records] of Object.entries(pools)) {
    byUtools[source] = new Map(records.map((r) => [String(r.utoolsId), r]));
  }
  const fromRecord = (rec, key, kind) => ({
    key,
    name: rec.name ?? rec.skillName,
    kind,
    rarity: rec.rarity ?? null,
    wisdomCheck: !!rec.wisdomCheck,
    cooldownSec: rec.cooldownSec ?? 500,
    blocks: rec.blocks ?? [],
  });
  return {
    mainUnique(ref) {
      const rec = byId.get(ref.uniqueId);
      if (!rec?.mainUnique) throw new Error(`本体固有が見つかりません: ${JSON.stringify(ref)}`);
      return fromRecord(rec.mainUnique, `unique:${ref.uniqueId}:main`, "mainUnique");
    },
    inheritedUnique(ref) {
      const rec = byId.get(ref.uniqueId);
      if (!rec?.inheritedUnique) throw new Error(`継承固有が見つかりません: ${JSON.stringify(ref)}`);
      return fromRecord(rec.inheritedUnique, `unique:${ref.uniqueId}:inherited`, "inheritedUnique");
    },
    inheritedEvolved(ref) {
      const rec = byId.get(ref.uniqueId);
      if (!rec?.inheritedEvolvedUnique) throw new Error(`継承進化固有が見つかりません: ${JSON.stringify(ref)}`);
      return fromRecord(rec.inheritedEvolvedUnique, `unique:${ref.uniqueId}:inheritedEvolved`, "inheritedEvolvedUnique");
    },
    normal(ref) {
      const rec = byUtools[ref.source]?.get(String(ref.utoolsId));
      if (!rec) throw new Error(`通常スキルが見つかりません: ${JSON.stringify(ref)}`);
      return fromRecord(rec, `${ref.source}:${ref.utoolsId}`, ref.source);
    },
  };
}

// run.mjs の presetToRunner と同一
function presetToRunner(preset, resolver) {
  const skills = [];
  if (preset.mainUnique) skills.push(resolver.mainUnique(preset.mainUnique));
  for (const ref of preset.inheritedEvolvedUniques ?? []) skills.push(resolver.inheritedEvolved(ref));
  for (const ref of preset.inheritedUniques ?? []) skills.push(resolver.inheritedUnique(ref));
  for (const ref of preset.skills ?? []) skills.push(resolver.normal(ref));
  return {
    name: preset.presetName,
    umaName: preset.umaName,
    style: preset.style,
    stats: {
      speed: preset.stats["スピード"],
      stamina: preset.stats["スタミナ"],
      power: preset.stats["パワー"],
      guts: preset.stats["根性"],
      wisdom: preset.stats["賢さ"],
    },
    aptitudes: preset.aptitudes,
    motivation: preset.motivation,
    inheritedCount:
      (preset.inheritedUniques?.length ?? 0) + (preset.inheritedEvolvedUniques?.length ?? 0),
    team: preset.team ?? null,
    gatePreference: preset.gatePreference ?? "random",
    styleWeights: preset.styleWeights ?? null,
    skills,
  };
}

// LoH 用の既定モブ（第6段階）。本人のモブ用プリセットが用意されるまで
// の仮の既定値: ステータスは全て1200、適性はオールA、やる気は普通、
// スキルなし。脚質は指定があれば固定、"ランダム" の場合は styleWeights
// の等重みで試行ごとに抽選する（エンジンの既存の仕組み）
const MOB_STYLES = ["逃げ", "先行", "差し", "追込"];
function makeMob(index, mobStyle) {
  const random = !MOB_STYLES.includes(mobStyle);
  return {
    name: `モブ${index + 1}`,
    umaName: "モブ",
    style: random ? "先行" : mobStyle,
    stats: { speed: 1200, stamina: 1200, power: 1200, guts: 1200, wisdom: 1200 },
    aptitudes: { surface: "A", distance: "A", style: "A" },
    motivation: "普通",
    inheritedCount: 0,
    team: null,
    gatePreference: "random",
    styleWeights: random
      ? { "逃げ": 1, "先行": 1, "差し": 1, "追込": 1 }
      : null,
    skills: [],
  };
}

// スキル選択UI用のカタログ（第2段階）。解決は resolver 側が担うため、
// ここでは表示・検索に必要な最小限の項目だけを画面へ渡す。
function buildCatalog(dbs) {
  const umas = [];
  const inheritedUniques = [];
  const inheritedEvolved = [];
  for (const r of dbs.unique.records) {
    umas.push({
      id: r.id,
      umaName: r.umaName,
      mainUniqueName: r.mainUnique?.skillName ?? null,
    });
    if (r.inheritedUnique) {
      inheritedUniques.push({
        uniqueId: r.id,
        name: r.inheritedUnique.skillName,
        umaName: r.umaName,
      });
    }
    if (r.inheritedEvolvedUnique) {
      inheritedEvolved.push({
        uniqueId: r.id,
        name: r.inheritedEvolvedUnique.skillName,
        umaName: r.umaName,
      });
    }
  }
  const pool = [];
  for (const [source, records] of Object.entries({
    general: dbs.general.records,
    scenarioEvolution: dbs.scenarioEvolution.records,
    umaEvolution: dbs.umaEvolution.records,
  })) {
    for (const r of records) {
      pool.push({
        source,
        utoolsId: String(r.utoolsId),
        name: r.name ?? r.skillName,
        rarity: r.rarity ?? null,
        category: r.category ?? null,
        umaName: r.umaName ?? null,
      });
    }
  }
  return { umas, inheritedUniques, inheritedEvolved, pool };
}

async function init() {
  if (cache) return cache;
  const [coursesJson, unique, general, scenarioEvolution, umaEvolution, presetsJson] =
    await Promise.all([
      loadJson(`${DATA_BASE}courses.json`),
      loadJson(`${DATA_BASE}skill-db/unique-skills.json`),
      loadJson(`${DATA_BASE}skill-db/general-skills.json`),
      loadJson(`${DATA_BASE}skill-db/scenario-evolution-skills.json`),
      loadJson(`${DATA_BASE}skill-db/uma-evolution-skills.json`),
      loadJson(`${DATA_BASE}presets/samples-9.json`),
    ]);
  const dbs = { unique, general, scenarioEvolution, umaEvolution };
  const resolver = buildSkillResolver(dbs);
  cache = {
    coursesJson,
    presets: presetsJson.presets,
    resolver,
    catalog: buildCatalog(dbs),
  };
  return cache;
}

// カスタム個体はプリセットと同一形式（samples-9.json の1件分）で受け取り、
// 同じ presetToRunner で変換する。最低限の形だけをここで検証する。
function validateCustom(c) {
  if (!c || typeof c !== "object") throw new Error("カスタム個体の形式が不正です");
  if (!c.presetName) throw new Error("カスタム個体に名前がありません");
  if (!c.stats || typeof c.stats !== "object") {
    throw new Error(`カスタム個体「${c.presetName}」にステータスがありません`);
  }
  return c;
}

// レース形式（第6段階）: チャンミ = 9頭立て・3グループまで、
// LoH = 12頭立て・2グループまで＋モブが残り枠を埋める、自由 = 制限なし
const FORMATS = {
  champions: { fieldSize: 9, maxTeams: 3, teamSize: 3, mobs: false },
  loh: { fieldSize: 12, maxTeams: 2, teamSize: 3, mobs: true },
  free: { fieldSize: Infinity, maxTeams: 3, teamSize: Infinity, mobs: false },
};

function buildConfig(msg) {
  const { coursesJson, presets, resolver } = cache;
  const rawCourse = coursesJson.courses.find((c) => c.sourceRow === msg.courseSourceRow);
  if (!rawCourse) throw new Error(`コースが見つかりません: sourceRow ${msg.courseSourceRow}`);
  const course = toModuleCourse(rawCourse);
  const format = FORMATS[msg.format?.kind] ? msg.format : { kind: "free" };
  const fmt = FORMATS[format.kind];
  // members: [{ preset: プリセット名, team?, gate? } |
  //           { custom: プリセット形式の個体, team?, gate? }] を
  // 送られた順に解決する。旧形式（presetNames のみ）も互換のため受ける。
  // team / gate はメンバー選択画面での指定で、プリセット側の値より優先する
  let selected;
  let memberOpts = [];
  if (Array.isArray(msg.members)) {
    selected = msg.members.map((m) => {
      if (m.preset != null) {
        const p = presets.find((x) => x.presetName === m.preset);
        if (!p) throw new Error(`プリセットが見つかりません: ${m.preset}`);
        return p;
      }
      if (m.custom != null) return validateCustom(m.custom);
      throw new Error("出走メンバーの形式が不正です");
    });
    memberOpts = msg.members.map((m) => ({ team: m.team ?? null, gate: m.gate ?? null }));
  } else {
    selected = presets.filter((p) => msg.presetNames.includes(p.presetName));
    memberOpts = selected.map(() => ({ team: null, gate: null }));
  }
  if (selected.length === 0) throw new Error("出走メンバーが選択されていません");
  const names = selected.map((p) => p.presetName);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new Error(`同名の個体は同時に出走できません: ${dup}`);
  if (selected.length > fmt.fieldSize) {
    throw new Error(`このレース形式では出走は最大 ${fmt.fieldSize} 頭までです（現在 ${selected.length} 頭）`);
  }
  // チーム編成の検証: グループ数とグループあたり人数の上限
  const teamCounts = new Map();
  for (const o of memberOpts) {
    if (o.team) teamCounts.set(o.team, (teamCounts.get(o.team) ?? 0) + 1);
  }
  if (teamCounts.size > fmt.maxTeams) {
    throw new Error(`このレース形式ではチームは最大 ${fmt.maxTeams} グループまでです`);
  }
  for (const [team, count] of teamCounts) {
    if (count > fmt.teamSize) {
      throw new Error(`チーム ${team} は最大 ${fmt.teamSize} 人までです（現在 ${count} 人）`);
    }
  }
  const runners = selected.map((p, i) => {
    const r = presetToRunner(p, resolver);
    if (memberOpts[i].team != null) r.team = memberOpts[i].team || null;
    if (memberOpts[i].gate != null) r.gatePreference = memberOpts[i].gate;
    return r;
  });
  // LoH: 残り枠をモブで埋める（モブはデフォルトで出走メンバーに入る）
  if (fmt.mobs) {
    const mobCount = fmt.fieldSize - runners.length;
    for (let i = 0; i < mobCount; i++) runners.push(makeMob(i, format.mobStyle));
  }
  const setup = {
    trackCondition: msg.settings.trackCondition,
    season: msg.settings.season,
    weather: msg.settings.weather,
    // 回り方向はコースDB（rotation）から自動で渡す。直線コースは "straight"
    direction: rawCourse.rotation ?? null,
    isG1: !!msg.settings.g1,
  };
  return { course, setup, runners, rawCourse };
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === "init") {
      const { coursesJson, presets, catalog } = await init();
      self.postMessage({
        type: "ready",
        simVersion: SIM_VERSION,
        courses: coursesJson.courses.map((c) => ({
          sourceRow: c.sourceRow,
          venue: c.venue,
          surface: c.surface,
          distanceM: c.distanceM,
          variant: c.variant ?? null,
          rotation: c.rotation ?? null,
        })),
        presets: presets.map((p) => ({
          presetName: p.presetName,
          umaName: p.umaName,
          style: p.style,
        })),
        catalog,
      });
      return;
    }
    await init();
    if (msg.type === "run") {
      const { course, setup, runners } = buildConfig(msg);
      let lastPct = -1;
      const result = runTrials(
        { course, setup, runners },
        {
          trials: msg.settings.trials,
          seed: msg.settings.seed,
          // 進捗は発走ボタンの表示用。5% 刻みで通知する
          onProgress: (done, total) => {
            const pct = Math.floor((done / total) * 100);
            if (pct >= lastPct + 5 || done === total) {
              lastPct = pct;
              self.postMessage({ type: "progress", pct });
            }
          },
        },
      );
      self.postMessage({ type: "result", result });
      return;
    }
    if (msg.type === "counterfactual") {
      // 反実仮想（テスト版）: 対象個体から指定スキルだけを外し、
      // 通常実行と同一のレース設定・試行回数・シードで再計算する。
      // ベースラインは画面側が通常実行の結果を持っているため、ここでは
      // 外した側の対象個体の集計だけを返す（差分は cf-format.mjs で取る）
      const { course, setup, runners } = buildConfig(msg);
      let lastPct = -1;
      const result = runTrials(
        { course, setup, runners },
        {
          trials: msg.settings.trials,
          seed: msg.settings.seed,
          excludeSkill: { runnerIndex: msg.runnerIndex, skillKey: msg.skillKey },
          onProgress: (done, total) => {
            const pct = Math.floor((done / total) * 100);
            if (pct >= lastPct + 5 || done === total) {
              lastPct = pct;
              self.postMessage({
                type: "cfProgress",
                runnerIndex: msg.runnerIndex,
                skillKey: msg.skillKey,
                pct,
              });
            }
          },
        },
      );
      const agg = result.runners.find((r) => r.index === msg.runnerIndex);
      if (!agg) throw new Error(`反実仮想の対象個体が見つかりません: ${msg.runnerIndex}`);
      self.postMessage({
        type: "cfResult",
        runnerIndex: msg.runnerIndex,
        skillKey: msg.skillKey,
        without: {
          wins: agg.wins,
          winRate: agg.winRate,
          avgRank: agg.avgRank,
          avgFinishTimeSec: agg.avgFinishTimeSec,
          avgGoalSpeed: agg.avgGoalSpeed,
        },
      });
      return;
    }
    if (msg.type === "replay") {
      const { course, setup, runners, rawCourse } = buildConfig(msg);
      const trace = [];
      const { results, unevaluated } = runRace(
        { course, setup, runners, trace },
        msg.trial,
        msg.settings.seed,
      );
      const d = course.distance;
      const meta = {
        simVersion: SIM_VERSION,
        courseLabel: `${rawCourse.venue}・${rawCourse.surface}${rawCourse.distanceM}m`,
        courseId: course.id,
        distance: d,
        seed: msg.settings.seed,
        trialCount: 1,
        setup,
        dt: DT,
        frameStride: 1,
        laneUnitM: 1,
        courseWidthM: 18,
        shapeSegments: course.shapeSegments,
        slopeSegments: course.slopeSegments,
        finalCornerStartM: course.finalCornerStartM,
        finalStraightStartM: course.finalStraightStartM,
        phases: [
          { name: "序盤", fromM: 0, toM: (d * 4) / 24 },
          { name: "中盤", fromM: (d * 4) / 24, toM: (d * 16) / 24 },
          { name: "終盤", fromM: (d * 16) / 24, toM: d },
        ],
        pkCodes: Object.fromEntries(
          Object.entries(TRACE_PK_CODES).map(([name, code]) => [code, name]),
        ),
        flagBits: TRACE_FLAG_BITS,
      };
      const data = {
        meta,
        trials: [
          {
            trial: msg.trial,
            unevaluated,
            runners: results.map((r) => ({
              index: r.index,
              name: r.name,
              style: r.style,
              gate: r.gate,
              rank: r.rank,
              finishTimeSec: r.finishTimeSec,
            })),
            frames: trace,
          },
        ],
      };
      self.postMessage({ type: "trace", data });
      return;
    }
    throw new Error(`未知のメッセージ種別: ${msg.type}`);
  } catch (e) {
    self.postMessage({ type: "error", message: e?.message ?? String(e) });
  }
};
