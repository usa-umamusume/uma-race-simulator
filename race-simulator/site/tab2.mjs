// タブ2「育成設計／サポート」の画面ロジック。
// 仕様: files/tab2-training-design-requirements-2026-12-28.md（確定版）
// データ: files/tab2-design/*.json（タブ2用DB）と files/skill-db/*.json。
//
// 進め方: 画面1（基本設定・育成方針・継承・サポカ・シナリオ金）→
// 「取得スキルをリストアップ！」で画面2（進化選択＋取得スキル一覧）へ。
// SP計算（2026-12-29 要件Pで変更）: カードのSP表示は単体SP（金の合算
// 表示はしない。進化は元の金の単体SP）。合算は ON のカードごとに
// 単体SP×区分倍率（白／継承／金・進化）を掛けて小数点以下を切り捨てて
// から合計する。倍率はヒントLv換算込み。

const DATA_BASE = "../../";
const INHERITED_PT = 200; // 継承固有の基礎SPは200で統一（本人回答）
const SLOT_LABELS = ["親1", "親2", "祖父1", "祖母1", "祖父2", "祖母2"];
const RATES = {
  benkyou: { white: 0.56, inherited: 0.66, gold: 0.86 }, // 勉強家
  kire: { white: 0.5, inherited: 0.6, gold: 0.8 }, // 切れ者
};
const GROUND_LABEL = { firm: "良", good: "稍重", soft: "重", heavy: "不良" };
const GROUND_KEY = { firm: "良", good: "良", soft: "重", heavy: "悪" };
const STAT_KEYS = ["スピード", "スタミナ", "パワー", "根性", "賢さ"];
const EFF_JP = {
  targetSpeed: "目標速度",
  currentSpeed: "現在速度",
  acceleration: "加速力",
  recovery: "回復",
  lateralSpeed: "レーン速度",
  stretch: "伸び",
};
const STAT_JP = { speed: "スピ", stamina: "スタ", power: "パワ", guts: "根性", wisdom: "賢さ" };
// 登録名の固定リスト（要件A、18件）
const MEMBER_NAMES = [
  "へろへろ", "おに子", "雨湯月蓮", "りとを", "キズキ", "マル", "のぉす", "きゅむ",
  "ハシルトブ", "むふり", "たこ", "ゆまる", "カネル", "ぎあす", "たき", "わかたけ", "KD", "※サ外",
];
// コンディションDBのキー（晴／曇）へ寄せるための天候表記変換（要件R）
const WEATHER_KEY = { "晴れ": "晴", "曇り": "曇", "雨": "雨", "雪": "雪" };
// サポカのデフォルト選択（要件M）: 1枠目は脚質連動、6枠目は友人・吾妻で全共通。
// 名前は新命名規則（種別＋ウマ娘名＋[レアリティ]＋（正式名称））で持つ
const STYLE_DEFAULT_CARD = {
  "逃げ": "スピタップダンスシチー[SSR]（[刀光散らしてClash！] タップダンスシチー）",
  "先行": "スピエフフォーリア[SSR]（[As if Guided] エフフォーリア）",
  "差し": "スピマチカネタンホイザ[SSR]（[行き先はあたたかな場所] マチカネタンホイザ）",
  "追込": "スピミスターシービー[SSR]（[時に交わる海と空] ミスターシービー）",
};
const FRIEND_DEFAULT_CARD = "友人吾妻[SSR]（[いとどめでたき、まつりかな] 吾妻）";
function defaultSupports(style) {
  const arr = Array.from({ length: 6 }, () => ({ name: null, golds: [] }));
  arr[0] = { name: STYLE_DEFAULT_CARD[style] ?? null, golds: [] };
  arr[5] = { name: FRIEND_DEFAULT_CARD, golds: [] };
  return arr;
}

let D = null; // 読み込んだデータと索引
let deps = null;
let S = null;

function freshState() {
  return {
    umaName: "",
    style: "先行",
    courseRow: null,
    season: "冬",
    weather: "晴れ",
    track: "firm",
    stats: { "スピード": 2100, "スタミナ": 1800, "パワー": 1800, "根性": 1200, "賢さ": 1600 },
    apt: { surface: "A", distance: "A", style: "A" },
    policies: new Set(),
    inherit: [null, null, null, null, null, null],
    supports: defaultSupports("先行"),
    scenario: null,
    scenarioGold: null,
    listed: false,
    entries: [],
    evoSelected: new Set(),
    registerName: "",
    memberName: "※サ外",
    freeNote: "",
  };
}
S = freshState();

async function loadJson(rel) {
  const r = await fetch(new URL(rel, import.meta.url));
  if (!r.ok) throw new Error(`データの読み込みに失敗しました: ${rel} (${r.status})`);
  return r.json();
}

async function loadData() {
  if (D) return D;
  const [unique, general, umaEvo, scenEvo, awakening, racePassives, condPassives, policy, supports, scenarioGold, linkage, aptitudes] =
    await Promise.all([
      loadJson(`${DATA_BASE}skill-db/unique-skills.json`),
      loadJson(`${DATA_BASE}skill-db/general-skills.json`),
      loadJson(`${DATA_BASE}skill-db/uma-evolution-skills.json`),
      loadJson(`${DATA_BASE}skill-db/scenario-evolution-skills.json`),
      loadJson(`${DATA_BASE}tab2-design/uma-awakening.json`),
      loadJson(`${DATA_BASE}tab2-design/race-passives.json`),
      loadJson(`${DATA_BASE}tab2-design/condition-passives.json`),
      loadJson(`${DATA_BASE}tab2-design/policy-skills.json`),
      loadJson(`${DATA_BASE}tab2-design/support-cards.json`),
      loadJson(`${DATA_BASE}tab2-design/scenario-gold.json`),
      loadJson(`${DATA_BASE}tab2-design/skill-linkage.json`),
      loadJson(`${DATA_BASE}tab2-design/uma-aptitudes.json`),
    ]);
  const generalById = new Map(general.records.map((r) => [String(r.utoolsId), r]));
  const uniqueById = new Map(unique.records.map((r) => [r.id, r]));
  const uniqueByName = new Map(unique.records.map((r) => [r.umaName, r]));
  const evoByKey = new Map();
  for (const r of umaEvo.records) evoByKey.set(`umaEvolution:${r.utoolsId}`, { rec: r, source: "umaEvolution" });
  for (const r of scenEvo.records) evoByKey.set(`scenarioEvolution:${r.utoolsId}`, { rec: r, source: "scenarioEvolution" });
  const linkageByGold = new Map();
  const linkageByEvo = new Map();
  for (const e of linkage.data) {
    if (e.gold) {
      linkageByGold.set(String(e.gold.utoolsId), e);
      for (const ev of e.gold.evolutions ?? []) {
        if (ev.matched) linkageByEvo.set(`${ev.matched.source}:${ev.matched.utoolsId}`, e);
      }
    }
  }
  // 紐づけの系: 一般スキルの utoolsId -> { series, tier }（tier: ○0/◎1/金2）
  const linkageByMember = new Map();
  linkage.data.forEach((e, i) => {
    if (e.lower) linkageByMember.set(String(e.lower.utoolsId), { series: i, tier: 0 });
    if (e.upper) linkageByMember.set(String(e.upper.utoolsId), { series: i, tier: 1 });
    if (e.gold) linkageByMember.set(String(e.gold.utoolsId), { series: i, tier: 2 });
  });
  // 条件ピックアップの索引（要件U→X・Y）: 軸ごとの 条件値 -> [utoolsId]
  // 対象は白スキル＋◎スキル（レアリティR）のみで、金（SR/UR）は含まない
  // （要件X）。例外として大逃げ（SR）は buildEntries 側で脚質=逃げの
  // ときだけ候補へ追加する。static な条件にその値を含むブロックが1つでもあれば対象
  // （「中距離・差し」のような複合条件も含む。tab2Excluded は除く）。
  // 軸は3つ: 脚質（runningStyle）・バ場（surface）・距離区分（raceDistance）。
  const styleSkillIds = new Map();
  const surfaceSkillIds = new Map();
  const distanceSkillIds = new Map();
  const pushPickup = (map, v, id) => {
    if (!map.has(v)) map.set(v, []);
    map.get(v).push(id);
  };
  for (const r of general.records) {
    if (r.tab2Excluded) continue;
    if (r.rarity === "SR" || r.rarity === "UR") continue; // 要件X: 金はピックアップ対象外
    const styles = new Set();
    const surfaces = new Set();
    const categories = new Set();
    for (const b of r.blocks ?? []) {
      for (const nc of b.normalizedConditions ?? []) {
        if (nc.role !== "static") continue;
        if (nc.type === "runningStyle") for (const s of nc.styles ?? []) styles.add(s);
        else if (nc.type === "surface") for (const s of nc.surfaces ?? []) surfaces.add(s);
        else if (nc.type === "raceDistance") for (const s of nc.categories ?? []) categories.add(s);
      }
    }
    const id = String(r.utoolsId);
    for (const s of styles) pushPickup(styleSkillIds, s, id);
    for (const s of surfaces) pushPickup(surfaceSkillIds, s, id);
    for (const s of categories) pushPickup(distanceSkillIds, s, id);
  }
  // サポカ名の旧表記→新表記の読み替え（要件L。保存済み設計・セーブURL用）
  const supportNameMigration = new Map();
  for (const c of supports.data) {
    const m = String(c.name).match(/^(スピ|スタ|パワ|根性|賢さ|友人|グル)(.+?)\[(SSR|SR|R)\](（.*）)$/);
    if (m) supportNameMigration.set(`${m[1]}${m[3]}${m[2]}${m[4]}`, c.name);
  }
  D = {
    generalById,
    uniqueById,
    uniqueByName,
    evoByKey,
    linkageByGold,
    linkageByEvo,
    linkageByMember,
    styleSkillIds,
    surfaceSkillIds,
    distanceSkillIds,
    supportNameMigration,
    awakening: awakening.data,
    racePassives: racePassives.data,
    condPassives: condPassives.data,
    policy: policy.data,
    supports: supports.data,
    scenarioGold: scenarioGold.data,
    aptitudes: aptitudes.data,
  };
  return D;
}

// ---------------------------------------------------------------------------
// SP（基礎SP）の内訳: [{pt, cls}]。cls は white / inherited / gold
// ---------------------------------------------------------------------------
function partsForGeneral(rec) {
  // 要件P: SPは単体表示・単体計算（金の合算はしない）
  const isGold = rec.rarity === "SR" || rec.rarity === "UR";
  return {
    parts: [{ pt: rec.pt ?? 0, cls: isGold ? "gold" : "white" }],
    display: rec.pt,
    known: rec.pt != null,
  };
}

function computeSp(entries) {
  // ON のカードごとに単体SP×区分倍率→切り捨て→合算（要件Pの確定解釈）
  let kire = 0;
  let benkyou = 0;
  for (const e of entries) {
    if (!e.on) continue;
    for (const p of e.parts) {
      kire += Math.floor(p.pt * RATES.kire[p.cls]);
      benkyou += Math.floor(p.pt * RATES.benkyou[p.cls]);
    }
  }
  return { kire, benkyou };
}

// 系（紐づけDB）の最上位だけを残すフィルタ（要件P）:
// 進化（差し替え済み）＞金＞◎＞○。系に属さないスキルと継承固有はそのまま。
// 並び順は元のエントリ順を保ち、上位が下位の位置へ入るのではなく、
// 下位を落として上位の元の位置に残す。
function seriesInfoOf(e) {
  if (e.cat !== "general") return null;
  if (e.isEvolution) {
    const info = D.linkageByMember.get(e.goldId ?? "");
    return info ? { series: info.series, tier: 3 } : null;
  }
  if (e.ref?.source !== "general") return null;
  return D.linkageByMember.get(String(e.ref.utoolsId)) ?? null;
}
function topmostEntries(entries) {
  const best = new Map(); // series -> { tier, pos }
  const out = [];
  for (const e of entries) {
    const info = seriesInfoOf(e);
    if (!info) {
      out.push(e);
      continue;
    }
    const cur = best.get(info.series);
    if (!cur) {
      best.set(info.series, { tier: info.tier, pos: out.length });
      out.push(e);
    } else if (info.tier > cur.tier) {
      out[cur.pos] = e;
      best.set(info.series, { tier: info.tier, pos: cur.pos });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 条件の初期OFF判定: 脚質・距離区分・芝ダートのみが対象。
// ブロック（ORの選択肢）のうち1つでも、対象条件が全て合えば採用。
// 同種別の複数値は OR、異種別同士は AND（正規化条件の構造どおり）
// ---------------------------------------------------------------------------
function distanceCategoryOf(m) {
  if (m <= 1400) return "短距離";
  if (m <= 1800) return "マイル";
  if (m <= 2500) return "中距離";
  return "長距離";
}

function matchesConditions(blocks, env) {
  if (!blocks?.length) return true;
  return blocks.some((b) =>
    (b.normalizedConditions ?? []).every((nc) => {
      if (nc.role !== "static") return true;
      if (nc.type === "runningStyle") return (nc.styles ?? []).includes(env.style);
      if (nc.type === "raceDistance") return (nc.categories ?? []).includes(env.category);
      if (nc.type === "surface") return (nc.surfaces ?? []).includes(env.surface);
      return true;
    }),
  );
}

// 要件Z: 速度効果が全て「弱い」かどうか。
// 全ブロックの目標速度（targetSpeed）・現在速度（currentSpeed）効果を調べ、
// 1つでも速度効果があり、かつ全ての速度効果が次のどちらかに当てはまる場合に
// true を返す:
//   - 持続時間 ≤2.4s かつ 効果量 ≤0.15
//   - 効果量 ≤0.05 かつ 持続時間 ≤4s
// 効果量・持続時間（ブロックの durationSec）のどちらかが不明な効果は
// 「弱い」と判定しない（false を返す）。速度効果を持たないスキルは対象外。
function allSpeedEffectsWeak(blocks) {
  let found = false;
  for (const b of blocks ?? []) {
    for (const e of b.effects ?? []) {
      if (e.type !== "targetSpeed" && e.type !== "currentSpeed") continue;
      found = true;
      const v = e.value;
      const d = b.durationSec;
      if (typeof v !== "number" || typeof d !== "number") return false;
      const weak = (d <= 2.4 && v <= 0.15) || (v <= 0.05 && d <= 4);
      if (!weak) return false;
    }
  }
  return found;
}

function effectSummary(blocks) {
  const b = (blocks ?? [])[0];
  if (!b) return "";
  const parts = [];
  for (const e of b.effects ?? []) {
    if (e.type === "status") parts.push(`${STAT_JP[e.stat] ?? e.stat}+${e.value}`);
    else if (e.type === "recovery") parts.push(`回復${e.value}%`);
    else if (EFF_JP[e.type]) parts.push(`${EFF_JP[e.type]}+${e.value}`);
    else parts.push(e.type);
    if (parts.length >= 2) break;
  }
  if (b.durationSec) parts.push(`${b.durationSec}秒`);
  return parts.join(" / ");
}

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---------------------------------------------------------------------------
// リストアップ
// ---------------------------------------------------------------------------
function currentCourse() {
  return deps.courses.find((c) => c.sourceRow === S.courseRow) ?? deps.courses[0] ?? null;
}

function currentEnv() {
  const c = currentCourse();
  return {
    style: S.style,
    category: c ? distanceCategoryOf(c.distanceM) : "中距離",
    surface: c ? (c.surface === "芝" ? "turf" : "dirt") : "turf",
  };
}

function buildEntries() {
  const env = currentEnv();
  const map = new Map();
  const addGeneral = (utoolsId, thick) => {
    const rec = D.generalById.get(String(utoolsId));
    if (!rec || rec.tab2Excluded) return;
    const key = `g:${rec.utoolsId}`;
    const ex = map.get(key);
    if (ex) {
      ex.thick = ex.thick || thick;
      return;
    }
    const { parts, display, known } = partsForGeneral(rec);
    const isGold = rec.rarity === "SR" || rec.rarity === "UR";
    map.set(key, {
      key,
      cat: "general",
      name: rec.name,
      label: isGold ? "金" : rec.name.endsWith("◎") ? "◎" : rec.name.endsWith("○") ? "○" : "白",
      colorCls: isGold ? "gold" : "",
      parts,
      spDisplay: known ? display : null,
      thick,
      on: matchesConditions(rec.blocks, env),
      eff: effectSummary(rec.blocks),
      sortId: Number(rec.utoolsId) || 0,
      ref: { kind: "pool", source: "general", utoolsId: String(rec.utoolsId), name: rec.name },
      goldId: isGold ? String(rec.utoolsId) : null,
    });
  };
  const addInherited = (umaName, slotIdx) => {
    const rec = D.uniqueByName.get(umaName);
    if (!rec) return;
    const isParent = slotIdx < 2;
    const evolved = isParent && !!rec.inheritedEvolvedUnique;
    const sub = evolved ? rec.inheritedEvolvedUnique : rec.inheritedUnique;
    if (!sub) return;
    const key = `inh:${rec.id}:${evolved ? "e" : "n"}`;
    if (map.has(key)) return;
    const colorCls = isParent ? "inh-parent" : slotIdx % 2 === 0 ? "inh-gfather" : "inh-gmother";
    map.set(key, {
      key,
      cat: "inherited",
      name: sub.skillName,
      label: SLOT_LABELS[slotIdx],
      colorCls,
      parts: [{ pt: INHERITED_PT, cls: "inherited" }],
      spDisplay: INHERITED_PT,
      thick: false,
      on: matchesConditions(sub.blocks, env),
      eff: effectSummary(sub.blocks),
      sortId: rec.id,
      ref: { kind: evolved ? "inhEvo" : "inh", uniqueId: rec.id, name: sub.skillName },
    });
  };

  // 育成ウマ娘の所持・覚醒スキル（太枠）
  const uma = D.uniqueByName.get(S.umaName);
  if (uma) {
    for (const s of D.awakening[S.umaName] ?? []) addGeneral(s.ref.utoolsId, true);
  }
  // 継承（親は進化固有があれば進化版、祖父母は通常版）
  S.inherit.forEach((name, i) => {
    if (name) addInherited(name, i);
  });
  // サポカ（金スキルは選択した最大2つまで、他は全て。太枠）
  for (const sup of S.supports) {
    if (!sup.name) continue;
    const card = D.supports.find((c) => c.name === sup.name);
    if (!card) continue;
    for (const s of card.skills) {
      const rec = D.generalById.get(String(s.ref.utoolsId));
      if (!rec || rec.tab2Excluded) continue;
      const isGold = rec.rarity === "SR" || rec.rarity === "UR";
      if (isGold && !sup.golds.includes(String(rec.utoolsId))) continue;
      addGeneral(rec.utoolsId, true);
    }
  }
  // シナリオ金（太枠）
  if (S.scenarioGold) addGeneral(S.scenarioGold, true);
  // 育成方針
  for (const p of S.policies) {
    for (const s of D.policy[p] ?? []) addGeneral(s.ref.utoolsId, false);
  }
  // レース条件パッシブ
  const course = currentCourse();
  if (course) {
    const rp = D.racePassives.find(
      (x) => x.racecourse === course.venue && x.surface === course.surface && x.distanceM === course.distanceM,
    );
    if (rp) {
      for (const group of Object.values(rp.groups)) {
        for (const s of group) addGeneral(s.ref.utoolsId, false);
      }
    }
    // コンディション条件パッシブ（DBキーは 晴／曇 表記。要件R: 選択肢の
    // 晴れ／曇り を正規化してから照合する）
    const key = `${S.season}｜${WEATHER_KEY[S.weather] ?? S.weather}｜${GROUND_KEY[S.track]}`;
    for (const s of D.condPassives[key]?.skills ?? []) addGeneral(s.ref.utoolsId, false);
  }
  // 条件ピックアップ（要件U→X・Y）: 選択中の脚質・バ場・距離区分を static な
  // 条件に含む白＋◎スキルを3軸の和集合として全て追加する（金は対象外）。
  // 既存の取得元と重なる場合は addGeneral 側で1件に統合され、
  // 太枠は既存取得元側が優先される（後から来た false では落とさない）。
  // 初期 ON/OFF は addGeneral 内の matchesConditions（距離・バ場・脚質の複合判定）。
  for (const id of D.styleSkillIds.get(env.style) ?? []) addGeneral(id, false);
  for (const id of D.surfaceSkillIds.get(env.surface) ?? []) addGeneral(id, false);
  for (const id of D.distanceSkillIds.get(env.category) ?? []) addGeneral(id, false);
  // 大逃げ（例外）: 一般スキルだが金（SR）のため、要件Xのピックアップ索引
  // （白＋◎のみ）には含まれず、脚質ピックアップでも拾えない。脚質が「逃げ」
  // の場合に限り候補へ追加し、初期状態は必ずOFFにする（条件判定でONに
  // なる場合でもOFFを優先）。覚醒・サポカ・シナリオ金で太枠として出ている
  // 場合は太枠側を優先し、初期状態も太枠側の判定のままにする。
  if (env.style === "逃げ") {
    addGeneral("202051", false); // 大逃げ（utoolsId 202051）
    const oonige = map.get("g:202051");
    if (oonige && !oonige.thick) oonige.on = false;
  }

  const base = [...map.values()];
  // 要件Z: 太枠でない一般スキル（方針・パッシブ・各ピックアップ由来を含む）の
  // うち、速度効果が全て弱いものは、条件判定で ON になる場合でも初期OFFにする。
  // 継承固有（cat=inherited）は対象外。進化はこの後の差し替えで元の金の
  // ON/OFF を引き継ぐ従来仕様どおりとし、進化自体は判定対象にしない。
  // リストアップ後の手動 ON/OFF は従来どおり可能（初期状態の制御のみ）。
  for (const e of base) {
    if (e.cat !== "general" || e.thick || !e.on) continue;
    const rec = D.generalById.get(e.ref.utoolsId);
    if (rec && allSpeedEffectsWeak(rec.blocks)) e.on = false;
  }
  // 進化スキル（要件P）: 別エントリとして追加せず、元の金のエントリを
  // その場で差し替える。キー・ON/OFF は金のエントリのまま引き継がれ、
  // SP は元の金の単体SP、選択を外せば金の表示に戻る。
  const evoSwaps = [];
  for (const key of S.evoSelected) {
    const info = D.evoByKey.get(key.slice(4));
    if (!info) continue;
    const link = D.linkageByEvo.get(key.slice(4));
    const goldEntry = link?.gold ? map.get(`g:${link.gold.utoolsId}`) : null;
    if (!goldEntry || goldEntry.isEvolution) continue;
    evoSwaps.push({ goldEntry, info });
  }
  evoSwaps.sort(
    (a, b) =>
      (Number(String(a.info.rec.utoolsId).replace(/\D/g, "")) || 0) -
      (Number(String(b.info.rec.utoolsId).replace(/\D/g, "")) || 0),
  );
  const counters = { uma: 0, other: 0, scen: 0 };
  for (const { goldEntry, info } of evoSwaps) {
    const goldPt = goldEntry.spDisplay;
    goldEntry.isEvolution = true;
    goldEntry.name = info.rec.name;
    goldEntry.colorCls = "evo";
    goldEntry.parts = [{ pt: goldPt ?? 0, cls: "gold" }];
    goldEntry.spDisplay = goldPt;
    goldEntry.eff = effectSummary(info.rec.blocks);
    goldEntry.ref = {
      kind: "pool",
      source: info.source,
      utoolsId: String(info.rec.utoolsId),
      name: info.rec.name,
    };
    goldEntry.label =
      info.source === "scenarioEvolution"
        ? `シナリオ進化${++counters.scen}`
        : info.rec.umaName && info.rec.umaName === S.umaName
          ? `育成ウマ娘進化${++counters.uma}`
          : `進化${++counters.other}`;
  }

  const inherited = base.filter((e) => e.cat === "inherited").sort((a, b) => a.sortId - b.sortId);
  const general = base.filter((e) => e.cat === "general").sort((a, b) => a.sortId - b.sortId);
  return [...inherited, ...general];
}

// 進化の選択肢（リストアップされた金スキルに紐づく進化先）
// 要件O: 育成進化は選択中の育成ウマ娘に紐づくものだけ、シナリオ進化は
// 選択中のシナリオに紐づくものだけに絞る
function evolutionChoices() {
  const out = [];
  for (const e of S.entries) {
    if (e.cat !== "general" || !e.goldId) continue;
    const link = D.linkageByGold.get(e.goldId);
    if (!link) continue;
    const evos = (link.gold.evolutions ?? []).filter((ev) => {
      if (!ev.matched) return false;
      const rec = D.evoByKey.get(`${ev.matched.source}:${ev.matched.utoolsId}`)?.rec;
      if (!rec) return false;
      if (ev.matched.source === "scenarioEvolution") return rec.scenario === S.scenario;
      return rec.umaName === S.umaName;
    });
    if (evos.length) out.push({ goldName: link.gold.name, evos });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 検索つきドロップダウン（要件I）: iOS の datalist は候補が最大2件しか
// 出ないため自前実装にする。入力で絞り込み、▼ボタンで全候補を開ける。
// 候補はスクロール可能なパネルに全件出す（3着目以降も選択可能）。
// ---------------------------------------------------------------------------
function comboHtml(kind, value) {
  return (
    `<div class="combo" data-combo="${esc(kind)}">` +
    `<input type="text" data-combo-input="${esc(kind)}" value="${esc(value ?? "")}" placeholder="名前で検索" autocomplete="off">` +
    `<button type="button" class="combo-btn" data-combo-toggle="${esc(kind)}" tabindex="-1" title="候補を開く">▼</button>` +
    `<div class="combo-list" data-combo-list="${esc(kind)}" style="display:none"></div></div>`
  );
}
function comboOptions(kind) {
  if (kind === "uma" || kind.startsWith("inherit:")) {
    return [...D.uniqueByName.keys()].map((n) => ({ value: n, label: n }));
  }
  if (kind.startsWith("support:")) {
    // ★付きを上位に並べる（要件M）。検索は★なしの名前でも当たる
    const cards = [...D.supports].sort((a, b) => (b.star ? 1 : 0) - (a.star ? 1 : 0));
    return cards.map((c) => ({ value: c.name, label: (c.star ? "★" : "") + c.name }));
  }
  return [];
}
function comboListEl(kind) {
  return document.getElementById("t2Root")?.querySelector(`[data-combo-list="${CSS.escape(kind)}"]`);
}
function comboInputEl(kind) {
  return document.getElementById("t2Root")?.querySelector(`[data-combo-input="${CSS.escape(kind)}"]`);
}
function openComboList(kind) {
  const list = comboListEl(kind);
  const input = comboInputEl(kind);
  if (!list || !input) return;
  const filter = input.value.trim().replace(/^★/, "");
  const opts = comboOptions(kind).filter(
    (o) => !filter || o.value.includes(filter) || o.label.includes(filter),
  );
  list.innerHTML = opts.length
    ? opts
        .map(
          (o) =>
            `<button type="button" class="combo-item" data-combo-item="${esc(kind)}" data-value="${esc(o.value)}">${esc(o.label)}</button>`,
        )
        .join("")
    : `<div class="combo-empty">候補がありません</div>`;
  list.style.display = "";
}
function closeComboLists() {
  document
    .getElementById("t2Root")
    ?.querySelectorAll(".combo-list")
    .forEach((el) => (el.style.display = "none"));
}
// 入力値を「確定できる値」へ解決する。空欄は確定値 ""（クリア）。
// 候補に実在する名前（サポカは旧表記の読み替え後）だけを確定対象とし、
// 部分入力のような中途半端な文字列は null（確定しない）を返す（要件T）。
function comboKnownValue(kind, rawValue) {
  const value = (rawValue ?? "").trim().replace(/^★/, "");
  if (!value) return "";
  if (kind === "uma" || kind.startsWith("inherit:")) {
    return D.uniqueByName.has(value) ? value : null;
  }
  if (kind.startsWith("support:")) {
    // 旧表記の名前が保存・入力されていたら新表記へ読み替える（要件L）
    const name = D.supportNameMigration.get(value) ?? value;
    return D.supports.some((c) => c.name === name) ? name : null;
  }
  return value;
}
function applyComboValue(kind, rawValue) {
  const value = comboKnownValue(kind, rawValue);
  // 部分入力は確定しない（要件T: blur 由来の change が候補タップより先に
  // 走っても、部分文字列で状態を上書きしたり再描画で候補を消したりしない）
  if (value === null) return;
  if (kind === "uma") {
    S.umaName = value;
    return;
  }
  if (kind.startsWith("inherit:")) {
    S.inherit[Number(kind.slice(8))] = value || null;
    return;
  }
  if (kind.startsWith("support:")) {
    const i = Number(kind.slice(8));
    const name = value || null;
    if (S.supports[i].name !== name) {
      S.supports[i] = { name, golds: [] };
      render();
    }
  }
}
// 候補の選択を確定させる。pointerdown で処理済みの場合は、後続の click で
// 二重に処理しないための記録（kind + value + 時刻）。
let comboLastPick = null;
function pickComboItem(item) {
  const kind = item.dataset.comboItem;
  const input = comboInputEl(kind);
  if (input) input.value = item.dataset.value;
  closeComboLists();
  applyComboValue(kind, item.dataset.value);
  comboLastPick = { kind, value: item.dataset.value, at: Date.now() };
}
function wireCombos(root) {
  root.querySelectorAll("[data-combo-input]").forEach((input) => {
    const kind = input.dataset.comboInput;
    input.addEventListener("input", () => openComboList(kind));
    input.addEventListener("change", () => applyComboValue(kind, input.value));
  });
  root.querySelectorAll("[data-combo-toggle]").forEach((btn) => {
    const kind = btn.dataset.comboToggle;
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      const list = comboListEl(kind);
      if (!list) return;
      const opening = list.style.display === "none";
      closeComboLists();
      if (opening) openComboList(kind);
    });
  });
  root.querySelectorAll("[data-combo-list]").forEach((list) => {
    // 要件T: 候補の選択は pointerdown で確定させる。実ブラウザでは候補への
    // タップ/マウス押下で pointerdown が入力欄の blur（→ change）より先に
    // 発火する。ここで preventDefault して blur 自体も抑え、確定処理まで
    // 済ませることで、change 由来の再描画で候補要素が消えて click が
    // 届かなくなる競合を断つ。click はフォールバックとして残し、
    // pointerdown 処理済みのものは二重処理しない。
    list.addEventListener("pointerdown", (ev) => {
      const item = ev.target.closest("[data-combo-item]");
      if (!item) return;
      ev.preventDefault();
      pickComboItem(item);
    });
    list.addEventListener("click", (ev) => {
      const item = ev.target.closest("[data-combo-item]");
      if (!item) return;
      if (
        comboLastPick &&
        comboLastPick.kind === item.dataset.comboItem &&
        comboLastPick.value === item.dataset.value &&
        Date.now() - comboLastPick.at < 700
      ) {
        return;
      }
      pickComboItem(item);
    });
  });
}

// ---------------------------------------------------------------------------
// 描画
// ---------------------------------------------------------------------------
function render() {
  const root = document.getElementById("t2Root");
  if (!D) {
    root.innerHTML = `<span class="note">データを読み込み中…</span>`;
    return;
  }
  const venues = [...new Set(deps.courses.map((c) => c.venue))];
  const course = currentCourse();
  const courseList = deps.courses.filter((c) => c.venue === (course?.venue ?? venues[0]));
  const scenarioNames = Object.keys(D.scenarioGold);
  S.scenario ??= scenarioNames[0] ?? null;
  const scenarioGolds = S.scenario ? (D.scenarioGold[S.scenario] ?? []) : [];

  const opt = (v, cur, label) => `<option value="${esc(v)}" ${String(v) === String(cur) ? "selected" : ""}>${esc(label ?? v)}</option>`;
  const aptOpts = (cur) => ["S", "A", "B", "C", "D", "E", "F", "G"].map((a) => opt(a, cur)).join("");

  let html = "";
  // ---- 画面1: 基本設定 ----
  html += `<section class="panel t2-form"><h2>基本設定</h2>
  <div class="t2-grid2">
    <label>育成ウマ娘
      ${comboHtml("uma", S.umaName)}
    </label>
    <label>脚質
      <select id="t2Style">${["逃げ", "先行", "差し", "追込"].map((s) => opt(s, S.style)).join("")}</select>
    </label>
    <label>レース場
      <select id="t2Venue">${venues.map((v) => opt(v, course?.venue)).join("")}</select>
    </label>
    <label>コース
      <select id="t2Course">${courseList
        .map((c) => opt(c.sourceRow, S.courseRow, `${c.surface}${c.distanceM}m${c.variant ? `（${c.variant}）` : ""}`))
        .join("")}</select>
    </label>
  </div>
  <div class="note">コースの向き: ${course ? esc(course.rotation === "right" ? "右回り" : course.rotation === "left" ? "左回り" : course.rotation === "straight" ? "直線" : "未指定") : "-"}（コースから自動）</div>
  <div class="t2-grid3">
    <label>季節
      <select id="t2Season">${["春", "夏", "秋", "冬"].map((s) => opt(s, S.season)).join("")}</select>
    </label>
    <label>バ場
      <select id="t2Track">${Object.entries(GROUND_LABEL).map(([v, l]) => opt(v, S.track, l)).join("")}</select>
    </label>
    <label>天候
      <select id="t2Weather">${["晴れ", "曇り", "雨", "雪"].map((s) => opt(s, S.weather)).join("")}</select>
    </label>
  </div>
  <div class="t2-grid5">
    ${STAT_KEYS.map(
      (k) => `<label>${k}<input type="number" data-t2-stat="${k}" value="${S.stats[k]}" min="1" max="3000"></label>`,
    ).join("")}
  </div>
  <div class="t2-grid3">
    <label>馬場適性
      <select data-t2-apt="surface">${aptOpts(S.apt.surface)}</select>
    </label>
    <label>距離適性
      <select data-t2-apt="distance">${aptOpts(S.apt.distance)}</select>
    </label>
    <label>脚質適性
      <select data-t2-apt="style">${aptOpts(S.apt.style)}</select>
    </label>
  </div></section>`;

  // ---- 育成方針 ----
  html += `<section class="panel"><h2>取り組む育成方針（複数選択可）</h2>
  <div class="policy-row">
    ${[
      ["ace", "エース"],
      ["collaborator", "協力者"],
      ["skillTest", "技能試験"],
    ]
      .map(
        ([v, l]) =>
          `<label class="${S.policies.has(v) ? "on" : ""}"><input type="checkbox" data-t2-policy="${v}" ${S.policies.has(v) ? "checked" : ""}>${l}</label>`,
      )
      .join("")}
  </div>
  <div class="note">方針に応じて、サポカから取得できない・しにくい有力スキルや方針専用スキルがリストへ追加されます（協力者はコースに有効なパッシブ・デバフ、技能試験は対象の高効率スキルのみ）。</div>
  </section>`;

  // ---- 継承 ----
  // 要件K: 4行構成（親1／祖父1・祖母1／親2／祖父2・祖母2）
  const inheritField = (i) =>
    `<label>${SLOT_LABELS[i]}${comboHtml(`inherit:${i}`, S.inherit[i] ?? "")}</label>`;
  html += `<section class="panel t2-form"><h2>継承ウマ娘</h2>
  <div class="t2-grid1">${inheritField(0)}</div>
  <div class="t2-grid2">${inheritField(2)}${inheritField(3)}</div>
  <div class="t2-grid1">${inheritField(1)}</div>
  <div class="t2-grid2">${inheritField(4)}${inheritField(5)}</div>
  <div class="note">継承進化固有を持つウマ娘（エピファネイア、ステイゴールド、ラインクラフト(白)）は、親では進化版、祖父母では通常版で自動登録されます。</div>
  </section>`;

  // ---- サポカ ----
  html += `<section class="panel t2-form"><h2>サポートカード（6枠）</h2>
  <div class="note">★は使用頻度の高いカードです（候補では上位に表示されます）。1枠目は脚質に連動した初期選択で、脚質を変えると常に差し替わります。6枠目は友人・吾妻が初期選択です。</div>`;
  S.supports.forEach((sup, i) => {
    html += `<label>サポカ${i + 1}${comboHtml(`support:${i}`, sup.name ?? "")}</label>`;
    if (sup.name) {
      const card = D.supports.find((c) => c.name === sup.name);
      const golds = (card?.skills ?? [])
        .map((s) => D.generalById.get(String(s.ref.utoolsId)))
        .filter((r) => r && !r.tab2Excluded && (r.rarity === "SR" || r.rarity === "UR"));
      const seen = new Set();
      const uniqGolds = golds.filter((r) => (seen.has(String(r.utoolsId)) ? false : seen.add(String(r.utoolsId))));
      if (uniqGolds.length) {
        html += `<div class="gold-picks"><span class="note">金スキル（最大2つ）:</span>${uniqGolds
          .map((r) => {
            const id = String(r.utoolsId);
            const sel = sup.golds.includes(id);
            const dis = !sel && sup.golds.length >= 2;
            return `<button data-t2-gold="${i}:${id}" class="${sel ? "selected" : ""}" ${dis ? "disabled" : ""}>${esc(r.name)}</button>`;
          })
          .join("")}</div>`;
      }
    }
  });
  html += `</section>`;

  // ---- シナリオ金 ----
  html += `<section class="panel t2-form" id="t2ScenarioSection" style="scroll-margin-top:60px"><h2>シナリオ金スキル</h2>
  <div class="t2-grid2">
    <label>育成シナリオ
      <select id="t2Scenario">${scenarioNames.map((n) => opt(n, S.scenario)).join("")}</select>
    </label>
    <label>金スキル（1つ）
      <select id="t2ScenarioGold">
        <option value="">選択しない</option>
        ${scenarioGolds.map((s) => opt(s.ref.utoolsId, S.scenarioGold, s.name)).join("")}
      </select>
    </label>
  </div></section>`;

  html += `<p><button id="t2ListupBtn" class="listup-btn">取得スキルをリストアップ！</button></p>
  <div id="t2Error" class="error"></div>`;

  // ---- 画面2 ----
  if (S.listed) {
    const choices = evolutionChoices();
    html += `<section class="panel" id="t2EvoSection"><h2>進化スキルの選択</h2>`;
    if (choices.length === 0) {
      html += `<div class="note">進化先のある金スキルはリストアップされていません。</div>`;
    } else {
      for (const ch of choices) {
        html += `<div class="evo-row">${esc(ch.goldName)} → ${ch.evos
          .map((ev) => {
            const key = `evo:${ev.matched.source}:${ev.matched.utoolsId}`;
            return `<button data-t2-evo="${esc(key)}" class="${S.evoSelected.has(key) ? "selected" : ""}">${esc(ev.name)}${ev.label ? `（${esc(ev.label)}）` : ""}</button>`;
          })
          .join("")}</div>`;
      }
    }
    html += `</section>`;

    html += `<section class="panel"><h2>取得スキル一覧（タップで ON / OFF）</h2>
    <div class="t2-skill-grid">
    ${S.entries
      .map(
        (e) => `<div class="t2-card ${e.colorCls} ${e.thick ? "thick" : ""} ${e.on ? "" : "off"}" data-t2-card="${esc(e.key)}">
        <span class="c-label">${esc(e.label)}</span>
        <span class="c-sp">${e.spDisplay != null ? `${e.spDisplay} SP` : "—"}</span>
        <div class="c-name">${esc(e.name)}</div>
        <div class="c-eff">${esc(e.eff)}</div>
      </div>`,
      )
      .join("")}
    </div>
    <div class="note">太枠は育成ウマ娘・サポカ・シナリオ金で選択したスキルから取得可能なもの。カードのSPは基礎SPの単体表示です（進化は元の金と同じSP）。シミュ個体・因子設計への登録では、上位スキルがある系列は最上位だけが登録されます。</div>
    <p>
      <label style="font-size:14px">個体名 <input type="text" id="t2RegisterName" value="${esc(S.registerName)}" placeholder="${esc(S.umaName)}（育成設計）" style="width:220px"></label>
      <label style="font-size:14px">登録名
        <select id="t2MemberName">${MEMBER_NAMES.map((n) => opt(n, S.memberName)).join("")}</select>
      </label>
    </p>
    <p>
      <label style="font-size:14px">自由記述（必須） <input type="text" id="t2FreeNote" value="${esc(S.freeNote)}" placeholder="この個体のメモ（登録時に必須）" style="width:100%"></label>
    </p>
    <p>
      <button id="t2RegisterSimBtn">シミュ個体に登録</button>
      <button id="t2RegisterFactorBtn">因子設計に登録</button>
      <span id="t2RegisterStatus"></span>
    </p>
    </section>`;
  }

  root.innerHTML = html;
  bindEvents();
  updateSpBar();
}

function updateSpBar() {
  const bar = document.getElementById("t2SpBar");
  if (!bar) return;
  const active = deps?.isActive?.() && S.listed;
  if (!active) {
    bar.style.display = "none";
    return;
  }
  // 要件Q: 左端に出力ボタン、値は白箱＋カンマ区切り＋pt表記。スキル数は出さない
  const { kire, benkyou } = computeSp(S.entries);
  const kireEl = document.getElementById("t2SpKire");
  const benkyouEl = document.getElementById("t2SpBenkyou");
  if (kireEl) kireEl.textContent = kire.toLocaleString("ja-JP");
  if (benkyouEl) benkyouEl.textContent = benkyou.toLocaleString("ja-JP");
  bar.style.display = "flex";
}

function setError(msg) {
  const el = document.getElementById("t2Error");
  if (el) el.textContent = msg;
}

// ---------------------------------------------------------------------------
// イベント
// ---------------------------------------------------------------------------
function bindEvents() {
  const root = document.getElementById("t2Root");
  const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach((el) => el.addEventListener(ev, fn));

  wireCombos(root);
  on("#t2Style", "change", (e) => {
    S.style = e.target.value;
    // 要件M: 脚質を変えたら1枠目は常に脚質デフォルトへ差し替える
    S.supports[0] = { name: STYLE_DEFAULT_CARD[S.style] ?? null, golds: [] };
    render();
  });
  on("#t2Venue", "change", (e) => {
    const first = deps.courses.find((c) => c.venue === e.target.value);
    if (first) S.courseRow = first.sourceRow;
    render();
  });
  on("#t2Course", "change", (e) => (S.courseRow = Number(e.target.value)));
  on("#t2Season", "change", (e) => (S.season = e.target.value));
  on("#t2Track", "change", (e) => (S.track = e.target.value));
  on("#t2Weather", "change", (e) => (S.weather = e.target.value));
  on("[data-t2-stat]", "change", (e) => {
    const v = Number(e.target.value);
    S.stats[e.target.dataset.t2Stat] = Number.isFinite(v) && v > 0 ? Math.round(v) : 1200;
  });
  on("[data-t2-apt]", "change", (e) => (S.apt[e.target.dataset.t2Apt] = e.target.value));
  on("[data-t2-policy]", "change", (e) => {
    const v = e.target.dataset.t2Policy;
    if (e.target.checked) S.policies.add(v);
    else S.policies.delete(v);
    e.target.closest("label")?.classList.toggle("on", e.target.checked);
  });
  on("[data-t2-gold]", "click", (e) => {
    const [i, id] = e.target.dataset.t2Gold.split(":");
    const sup = S.supports[Number(i)];
    const idx = sup.golds.indexOf(id);
    if (idx >= 0) sup.golds.splice(idx, 1);
    else if (sup.golds.length < 2) sup.golds.push(id);
    render();
  });
  on("#t2Scenario", "change", (e) => {
    S.scenario = e.target.value;
    S.scenarioGold = null;
    render();
  });
  on("#t2ScenarioGold", "change", (e) => (S.scenarioGold = e.target.value || null));
  on("#t2ListupBtn", "click", () => {
    setError("");
    if (!S.umaName || !D.uniqueByName.has(S.umaName)) {
      setError("育成ウマ娘を選択してください（名前で検索して候補から選んでください）");
      return;
    }
    if (S.policies.size === 0) {
      setError("育成方針を1つ以上選択してください");
      return;
    }
    S.listed = true;
    S.entries = buildEntries();
    render();
    document.getElementById("t2ScenarioSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  on("[data-t2-evo]", "click", (e) => {
    const key = e.target.dataset.t2Evo;
    if (S.evoSelected.has(key)) S.evoSelected.delete(key);
    else {
      // 要件P: 進化は金のカードへの差し替えなので、同じ金の進化は1つだけ
      const link = D.linkageByEvo.get(key.slice(4));
      if (link?.gold) {
        for (const k of [...S.evoSelected]) {
          if (k === key) continue;
          const l2 = D.linkageByEvo.get(k.slice(4));
          if (l2?.gold && String(l2.gold.utoolsId) === String(link.gold.utoolsId)) {
            S.evoSelected.delete(k);
          }
        }
      }
      S.evoSelected.add(key);
    }
    // 進化エントリだけ再構築し、既存エントリの ON/OFF は保持する
    const prev = new Map(S.entries.map((x) => [x.key, x.on]));
    S.entries = buildEntries();
    for (const x of S.entries) if (prev.has(x.key)) x.on = prev.get(x.key);
    render();
  });
  on("[data-t2-card]", "click", (e) => {
    const card = e.target.closest("[data-t2-card]");
    const entry = S.entries.find((x) => x.key === card.dataset.t2Card);
    if (!entry) return;
    entry.on = !entry.on;
    card.classList.toggle("off", !entry.on);
    updateSpBar();
  });
  on("#t2RegisterName", "change", (e) => (S.registerName = e.target.value));
  on("#t2MemberName", "change", (e) => (S.memberName = e.target.value));
  on("#t2FreeNote", "change", (e) => (S.freeNote = e.target.value));
  on("#t2RegisterSimBtn", "click", registerSim);
  on("#t2RegisterFactorBtn", "click", registerFactor);
}

function selectedUmaRec() {
  return D.uniqueByName.get(S.umaName) ?? null;
}

function registerSim() {
  const status = document.getElementById("t2RegisterStatus");
  try {
    const uma = selectedUmaRec();
    if (!uma) throw new Error("育成ウマ娘を選択してください");
    if (!S.freeNote.trim()) throw new Error("自由記述を入力してください（登録時の必須項目です）");
    const inheritedUniques = [];
    const inheritedEvolvedUniques = [];
    const skills = [];
    for (const e of topmostEntries(S.entries.filter((x) => x.on))) {
      if (e.ref.kind === "inh") inheritedUniques.push({ name: e.ref.name, uniqueId: e.ref.uniqueId });
      else if (e.ref.kind === "inhEvo") inheritedEvolvedUniques.push({ name: e.ref.name, uniqueId: e.ref.uniqueId });
      else skills.push({ name: e.ref.name, source: e.ref.source, utoolsId: e.ref.utoolsId });
    }
    const custom = {
      presetName: S.registerName.trim() || `${S.umaName}（育成設計）`,
      registerName: S.memberName,
      freeNote: S.freeNote.trim(),
      umaName: S.umaName,
      style: S.style,
      stats: { ...S.stats },
      aptitudes: { surface: S.apt.surface, distance: S.apt.distance, style: S.apt.style },
      motivation: "絶好調",
      gate: "ランダム",
      mainUnique: { name: uma.mainUnique?.skillName ?? null, uniqueId: uma.id },
      inheritedEvolvedUniques,
      inheritedUniques,
      skills,
    };
    const saved = deps.onRegisterSim(custom);
    status.textContent = `カスタム個体「${saved}」を登録し、タブ1の出走枠にセットしました`;
  } catch (e) {
    status.innerHTML = `<span class="error">${esc(e.message)}</span>`;
  }
}

function registerFactor() {
  const status = document.getElementById("t2RegisterStatus");
  try {
    const key = "vamosmeFactorDesignsV1";
    let arr = [];
    try {
      arr = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (!Array.isArray(arr)) arr = [];
    } catch {
      arr = [];
    }
    const name = S.registerName.trim() || `${S.umaName}（育成設計）`;
    arr.push({
      name,
      registerName: S.memberName,
      freeNote: S.freeNote.trim(),
      umaName: S.umaName,
      style: S.style,
      stats: { ...S.stats },
      aptitudes: { ...S.apt },
      skills: topmostEntries(S.entries.filter((e) => e.on)).map((e) => e.name),
      savedAt: new Date().toISOString(),
    });
    localStorage.setItem(key, JSON.stringify(arr));
    status.textContent = `因子設計用に「${name}」を登録しました（タブ3は準備中のため、ブラウザ内へ保存のみ行いました）`;
    deps.onFactorRegistered?.();
  } catch (e) {
    status.innerHTML = `<span class="error">${esc(e.message)}</span>`;
  }
}

// ---------------------------------------------------------------------------
// セーブ（URL化）
// ---------------------------------------------------------------------------
export function getTab2SaveData() {
  return {
    v: 1,
    tab: "tab2",
    state: {
      umaName: S.umaName,
      style: S.style,
      courseRow: S.courseRow,
      season: S.season,
      weather: S.weather,
      track: S.track,
      stats: S.stats,
      apt: S.apt,
      policies: [...S.policies],
      inherit: S.inherit,
      supports: S.supports,
      scenario: S.scenario,
      scenarioGold: S.scenarioGold,
      listed: S.listed,
      evoSelected: [...S.evoSelected],
      onMap: Object.fromEntries(S.entries.map((e) => [e.key, e.on])),
      registerName: S.registerName,
      memberName: S.memberName,
      freeNote: S.freeNote,
    },
  };
}

export async function applyTab2SaveData(data) {
  await loadData();
  const st = data?.state ?? {};
  S = freshState();
  Object.assign(S, {
    umaName: st.umaName ?? "",
    style: st.style ?? "先行",
    courseRow: st.courseRow ?? null,
    season: st.season ?? "冬",
    weather: st.weather ?? "晴れ",
    track: st.track ?? "firm",
    stats: { ...S.stats, ...(st.stats ?? {}) },
    apt: { ...S.apt, ...(st.apt ?? {}) },
    policies: new Set(st.policies ?? []),
    inherit: Array.isArray(st.inherit) ? st.inherit.slice(0, 6) : S.inherit,
    supports: (Array.isArray(st.supports) ? st.supports.slice(0, 6) : S.supports).map((sup) => ({
      // 旧表記で保存されたサポカ名は新表記へ読み替える（要件L）
      name: sup?.name ? (D.supportNameMigration.get(sup.name) ?? sup.name) : null,
      golds: sup?.golds ?? [],
    })),
    scenario: st.scenario ?? null,
    scenarioGold: st.scenarioGold ?? null,
    evoSelected: new Set(st.evoSelected ?? []),
    registerName: st.registerName ?? "",
    memberName: MEMBER_NAMES.includes(st.memberName) ? st.memberName : "※サ外",
    freeNote: st.freeNote ?? "",
  });
  while (S.inherit.length < 6) S.inherit.push(null);
  while (S.supports.length < 6) S.supports.push({ name: null, golds: [] });
  if (st.listed) {
    S.listed = true;
    S.entries = buildEntries();
    const onMap = st.onMap ?? {};
    for (const e of S.entries) if (e.key in onMap) e.on = !!onMap[e.key];
  }
  render();
}

// ---------------------------------------------------------------------------
// スキル一覧出力（要件Q）: SPバーのボタンからモーダルを開き、個体情報を
// 指定フォーマットで表示する。画像保存は Canvas 直接描画（外部ライブラリ
// なし）で、プレビューと同じレイアウト・配色を再現する。
// ---------------------------------------------------------------------------
function outputSkillList() {
  const uma = selectedUmaRec();
  const list = [];
  if (uma?.mainUnique?.skillName) list.push({ name: uma.mainUnique.skillName, cls: "unique" });
  for (const e of topmostEntries(S.entries.filter((x) => x.on))) {
    if (e.cat === "inherited") list.push({ name: e.name, cls: "normal" });
    else if (e.isEvolution) list.push({ name: e.name, cls: "evo" });
    else if (e.colorCls === "gold") list.push({ name: e.name, cls: "gold" });
    else list.push({ name: e.name, cls: "normal" });
  }
  return list;
}

function outputData() {
  return {
    umaName: S.umaName,
    stats: { ...S.stats },
    apt: D.aptitudes[S.umaName] ?? null,
    skills: outputSkillList(),
  };
}

function renderOutputPreview() {
  const box = document.getElementById("t2OutputPreview");
  if (!box) return;
  const d = outputData();
  const statHtml = STAT_KEYS.map(
    (k) => `<div class="out-stat"><span>${esc(k)}</span><b>${esc(d.stats[k])}</b></div>`,
  ).join("");
  const aptRow = (label, obj, keys) =>
    `<div class="out-apt"><span class="out-apt-label">${label}</span>${keys
      .map(
        (k) =>
          `<span class="out-apt-item">${esc(k)} <b class="${obj?.[k] === "S" ? "apt-s" : ""}">${esc(obj?.[k] ?? "-")}</b></span>`,
      )
      .join("")}</div>`;
  box.innerHTML =
    `<div class="out-card">` +
    `<div class="out-header"><span class="out-uma">${esc(d.umaName)}</span>` +
    `<span class="out-credit"><span class="out-credit-small">created by</span><span class="out-credit-name">Vamos-me!</span></span></div>` +
    `<div class="out-stats">${statHtml}</div>` +
    aptRow("バ場適性", d.apt?.surface, ["芝", "ダート"]) +
    aptRow("距離適性", d.apt?.distance, ["短距離", "マイル", "中距離", "長距離"]) +
    aptRow("脚質適性", d.apt?.style, ["逃げ", "先行", "差し", "追込"]) +
    `<div class="out-skills">${d.skills
      .map((sk) => `<div class="out-skill ${sk.cls}">${esc(sk.name)}</div>`)
      .join("")}</div>` +
    `</div>`;
}

function fitText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}

function saveOutputPng() {
  const d = outputData();
  const W = 750;
  const pad = 20;
  const headerH = 58;
  const statsH = 56;
  const aptH = 30 * 3;
  const cols = 2;
  const chipH = 38;
  const gap = 8;
  const rows = Math.max(1, Math.ceil(d.skills.length / cols));
  const H = pad + headerH + 10 + statsH + 8 + aptH + 12 + rows * (chipH + gap) - gap + pad;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "#ccc";
  ctx.strokeRect(0.5, 0.5, W - 1, H - 1);
  let y = pad;
  // ヘッダー
  ctx.fillStyle = "#B82720";
  ctx.fillRect(pad, y, W - pad * 2, headerH);
  ctx.fillStyle = "#fff";
  ctx.font = "bold 24px sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(fitText(ctx, d.umaName, W - pad * 2 - 190), pad + 14, y + headerH / 2);
  ctx.textAlign = "right";
  ctx.font = "11px sans-serif";
  ctx.fillText("created by", W - pad - 14, y + 18);
  ctx.font = "bold 19px sans-serif";
  ctx.fillText("Vamos-me!", W - pad - 14, y + 40);
  ctx.textAlign = "left";
  y += headerH + 10;
  // ステータス（数値のみ大きく、項目名は小さく添える）
  const colW = (W - pad * 2) / STAT_KEYS.length;
  STAT_KEYS.forEach((k, i) => {
    const x = pad + i * colW;
    ctx.fillStyle = "#666";
    ctx.font = "11px sans-serif";
    ctx.fillText(k, x + 4, y + 10);
    ctx.fillStyle = "#222";
    ctx.font = "bold 23px sans-serif";
    ctx.fillText(String(d.stats[k] ?? "-"), x + 4, y + 36);
  });
  y += statsH + 8;
  // 適性（Sだけ金色）
  const aptRows = [
    ["バ場適性", d.apt?.surface, ["芝", "ダート"]],
    ["距離適性", d.apt?.distance, ["短距離", "マイル", "中距離", "長距離"]],
    ["脚質適性", d.apt?.style, ["逃げ", "先行", "差し", "追込"]],
  ];
  ctx.font = "14px sans-serif";
  for (const [label, obj, keys] of aptRows) {
    ctx.fillStyle = "#666";
    ctx.fillText(label, pad + 4, y + 15);
    let x = pad + 92;
    for (const k of keys) {
      ctx.fillStyle = "#222";
      const labelText = `${k} `;
      ctx.fillText(labelText, x, y + 15);
      x += ctx.measureText(labelText).width;
      const v = obj?.[k] ?? "-";
      ctx.fillStyle = v === "S" ? "#c9a227" : "#222";
      ctx.font = "bold 15px sans-serif";
      ctx.fillText(v, x, y + 15);
      x += ctx.measureText(v).width + 18;
      ctx.font = "14px sans-serif";
    }
    y += 30;
  }
  y += 12;
  // スキル一覧（2列・行方向）
  const chipW = (W - pad * 2 - gap) / cols;
  const fills = { evo: "#fbe9f3", gold: "#fff6d8", normal: "#f5f5f5" };
  d.skills.forEach((sk, i) => {
    const cx = pad + (i % cols) * (chipW + gap);
    const cy = y + Math.floor(i / cols) * (chipH + gap);
    ctx.beginPath();
    if (sk.cls === "unique") {
      const g = ctx.createLinearGradient(cx, 0, cx + chipW, 0);
      g.addColorStop(0, "#fde2e4");
      g.addColorStop(0.35, "#fff1c9");
      g.addColorStop(0.6, "#e2f7e2");
      g.addColorStop(0.82, "#dbeafe");
      g.addColorStop(1, "#ece2fb");
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = fills[sk.cls] ?? fills.normal;
    }
    ctx.strokeStyle = "#bbb";
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(cx, cy, chipW, chipH, 6);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(cx, cy, chipW, chipH);
      ctx.strokeRect(cx, cy, chipW, chipH);
    }
    ctx.fillStyle = "#222";
    ctx.font = "bold 14px sans-serif";
    ctx.fillText(fitText(ctx, sk.name, chipW - 18), cx + 9, cy + chipH / 2);
  });
  canvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${d.umaName}_スキル一覧.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
}

function openOutputModal() {
  renderOutputPreview();
  const m = document.getElementById("t2OutputModal");
  if (m) m.style.display = "";
}
function closeOutputModal() {
  const m = document.getElementById("t2OutputModal");
  if (m) m.style.display = "none";
}

// ---------------------------------------------------------------------------
// 初期化
// ---------------------------------------------------------------------------
export function initTab2(d) {
  deps = d;
  document.getElementById("t2OutputBtn")?.addEventListener("click", openOutputModal);
  document.getElementById("t2OutputCloseBtn")?.addEventListener("click", closeOutputModal);
  document.getElementById("t2OutputSaveBtn")?.addEventListener("click", saveOutputPng);
  const modal = document.getElementById("t2OutputModal");
  modal?.addEventListener("click", (ev) => {
    if (ev.target === modal) closeOutputModal();
  });
  // コンボの外側クリックで候補パネルを閉じる
  document.addEventListener("click", (ev) => {
    if (!ev.target.closest?.(".combo")) closeComboLists();
  });
  if (S.courseRow == null && d.courses.length) {
    const tokyo2400 = d.courses.find((c) => c.venue === "東京" && c.surface === "芝" && c.distanceM === 2400);
    S.courseRow = (tokyo2400 ?? d.courses[0]).sourceRow;
  }
  render();
}

export async function activateTab2() {
  await loadData();
  render();
}

export function refreshTab2Bar() {
  updateSpBar();
}
