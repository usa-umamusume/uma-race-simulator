// タブ2「育成設計／サポート」の画面ロジック。
// 仕様: files/tab2-training-design-requirements-2026-12-28.md（確定版）
// データ: files/tab2-design/*.json（タブ2用DB）と files/skill-db/*.json。
//
// 進め方: 画面1（基本設定・育成方針・継承・サポカ・シナリオ金）→
// 「取得スキルをリストアップ！」で画面2（進化選択＋取得スキル一覧）へ。
// SP計算: スキルごとに区分別（白／継承／金・進化）の倍率を掛けて
// 小数点以下を切り捨ててから合算する。倍率はヒントLv換算込み。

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
    stats: { "スピード": 1200, "スタミナ": 1200, "パワー": 1200, "根性": 1200, "賢さ": 1200 },
    apt: { surface: "A", distance: "A", style: "A" },
    policies: new Set(),
    inherit: [null, null, null, null, null, null],
    supports: Array.from({ length: 6 }, () => ({ name: null, golds: [] })),
    scenario: null,
    scenarioGold: null,
    listed: false,
    entries: [],
    evoSelected: new Set(),
    registerName: "",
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
  const [unique, general, umaEvo, scenEvo, awakening, racePassives, condPassives, policy, supports, scenarioGold, linkage] =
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
  D = {
    generalById,
    uniqueById,
    uniqueByName,
    evoByKey,
    linkageByGold,
    linkageByEvo,
    awakening: awakening.data,
    racePassives: racePassives.data,
    condPassives: condPassives.data,
    policy: policy.data,
    supports: supports.data,
    scenarioGold: scenarioGold.data,
  };
  return D;
}

// ---------------------------------------------------------------------------
// SP（基礎SP）の内訳: [{pt, cls}]。cls は white / inherited / gold
// ---------------------------------------------------------------------------
function partsForGeneral(rec) {
  const id = String(rec.utoolsId);
  const isGold = rec.rarity === "SR" || rec.rarity === "UR";
  if (!isGold) {
    return { parts: [{ pt: rec.pt ?? 0, cls: "white" }], display: rec.pt, known: rec.pt != null };
  }
  const parts = [{ pt: rec.pt ?? 0, cls: "gold" }];
  let display = rec.pt ?? 0;
  const link = D.linkageByGold.get(id);
  if (link) {
    if (link.lower) {
      parts.push({ pt: link.lower.pt ?? 0, cls: "white" });
      display += link.lower.pt ?? 0;
    }
    if (link.upper) {
      parts.push({ pt: link.upper.pt ?? 0, cls: "white" });
      display += link.upper.pt ?? 0;
    }
  }
  return { parts, display, known: rec.pt != null };
}

function computeSp(entries) {
  let kire = 0;
  let benkyou = 0;
  let count = 0;
  for (const e of entries) {
    if (!e.on) continue;
    count++;
    for (const p of e.parts) {
      kire += Math.floor(p.pt * RATES.kire[p.cls]);
      benkyou += Math.floor(p.pt * RATES.benkyou[p.cls]);
    }
  }
  return { kire, benkyou, count };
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
    // コンディション条件パッシブ
    const key = `${S.season}｜${S.weather}｜${GROUND_KEY[S.track]}`;
    for (const s of D.condPassives[key]?.skills ?? []) addGeneral(s.ref.utoolsId, false);
  }

  const base = [...map.values()];
  // 進化スキル（選択済みのものをエントリ化）
  const evoEntries = [];
  for (const key of S.evoSelected) {
    const info = D.evoByKey.get(key.slice(4));
    if (!info) continue;
    const link = D.linkageByEvo.get(key.slice(4));
    const goldRec = link?.gold ? D.generalById.get(String(link.gold.utoolsId)) : null;
    const { parts, display, known } = goldRec
      ? partsForGeneral(goldRec)
      : { parts: [{ pt: 0, cls: "gold" }], display: null, known: false };
    evoEntries.push({
      key,
      cat: "evolution",
      name: info.rec.name,
      label: "",
      colorCls: "evo",
      parts,
      spDisplay: known ? display : null,
      thick: false,
      on: matchesConditions(info.rec.blocks, env),
      eff: effectSummary(info.rec.blocks),
      sortId: Number(String(info.rec.utoolsId).replace(/\D/g, "")) || 0,
      ref: { kind: "pool", source: info.source, utoolsId: String(info.rec.utoolsId), name: info.rec.name },
      evoUmaName: info.rec.umaName ?? null,
    });
  }
  // 進化ラベル（育成ウマ娘進化N／進化N／シナリオ進化N）を表示順に振る
  evoEntries.sort((a, b) => a.sortId - b.sortId);
  const counters = { uma: 0, other: 0, scen: 0 };
  for (const e of evoEntries) {
    if (e.ref.source === "scenarioEvolution") e.label = `シナリオ進化${++counters.scen}`;
    else if (e.evoUmaName && e.evoUmaName === S.umaName) e.label = `育成ウマ娘進化${++counters.uma}`;
    else e.label = `進化${++counters.other}`;
  }

  const inherited = base.filter((e) => e.cat === "inherited").sort((a, b) => a.sortId - b.sortId);
  const general = base.filter((e) => e.cat === "general").sort((a, b) => a.sortId - b.sortId);
  return [...inherited, ...evoEntries, ...general];
}

// 進化の選択肢（リストアップされた金スキルに紐づく進化先）
function evolutionChoices() {
  const out = [];
  for (const e of S.entries) {
    if (e.cat !== "general" || !e.goldId) continue;
    const link = D.linkageByGold.get(e.goldId);
    if (!link) continue;
    const evos = (link.gold.evolutions ?? []).filter((ev) => ev.matched);
    if (evos.length) out.push({ goldName: e.name, evos });
  }
  return out;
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
  const umaNames = [...D.uniqueByName.keys()];
  const cardNames = D.supports.map((c) => c.name);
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
      <input type="text" id="t2Uma" list="t2UmaList" value="${esc(S.umaName)}" placeholder="名前で検索">
      <datalist id="t2UmaList">${umaNames.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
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
  html += `<section class="panel t2-form"><h2>継承ウマ娘</h2>
  <div class="t2-grid2">
    ${SLOT_LABELS.map(
      (l, i) => `<label>${l}<input type="text" data-t2-inherit="${i}" list="t2UmaList" value="${esc(S.inherit[i] ?? "")}" placeholder="名前で検索"></label>`,
    ).join("")}
  </div>
  <div class="note">継承進化固有を持つウマ娘（エピファネイア、ステイゴールド、ラインクラフト(白)）は、親では進化版、祖父母では通常版で自動登録されます。</div>
  </section>`;

  // ---- サポカ ----
  html += `<section class="panel t2-form"><h2>サポートカード（6枠）</h2>
  <datalist id="t2CardList">${cardNames.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>`;
  S.supports.forEach((sup, i) => {
    html += `<label>サポカ${i + 1}<input type="text" data-t2-support="${i}" list="t2CardList" value="${esc(sup.name ?? "")}" placeholder="名前で検索"></label>`;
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
    <div class="note">太枠は育成ウマ娘・サポカ・シナリオ金で選択したスキルから取得可能なもの。カードのSPは基礎SP（金は下位白と合算、進化は元の金＋下位白と合算、◎を含む金は○・◎・金すべての合算）です。</div>
    <p>
      <label style="font-size:14px">個体名 <input type="text" id="t2RegisterName" value="${esc(S.registerName)}" placeholder="${esc(S.umaName)}（育成設計）" style="width:220px"></label>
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
  const active = deps?.isActive?.() && S.listed;
  if (!active) {
    bar.style.display = "none";
    return;
  }
  const { kire, benkyou, count } = computeSp(S.entries);
  bar.innerHTML = `切れ者 <b>${kire}</b> SP ｜ 勉強家 <b>${benkyou}</b> SP ｜ スキル数 <b>${count}</b>`;
  bar.style.display = "";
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

  on("#t2Uma", "change", (e) => {
    S.umaName = e.target.value.trim();
  });
  on("#t2Style", "change", (e) => (S.style = e.target.value));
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
  on("[data-t2-inherit]", "change", (e) => {
    S.inherit[Number(e.target.dataset.t2Inherit)] = e.target.value.trim() || null;
  });
  on("[data-t2-support]", "change", (e) => {
    const i = Number(e.target.dataset.t2Support);
    const name = e.target.value.trim() || null;
    if (S.supports[i].name !== name) S.supports[i] = { name, golds: [] };
    render();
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
    else S.evoSelected.add(key);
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
    const inheritedUniques = [];
    const inheritedEvolvedUniques = [];
    const skills = [];
    for (const e of S.entries) {
      if (!e.on) continue;
      if (e.ref.kind === "inh") inheritedUniques.push({ name: e.ref.name, uniqueId: e.ref.uniqueId });
      else if (e.ref.kind === "inhEvo") inheritedEvolvedUniques.push({ name: e.ref.name, uniqueId: e.ref.uniqueId });
      else skills.push({ name: e.ref.name, source: e.ref.source, utoolsId: e.ref.utoolsId });
    }
    const custom = {
      presetName: S.registerName.trim() || `${S.umaName}（育成設計）`,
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
      umaName: S.umaName,
      style: S.style,
      stats: { ...S.stats },
      aptitudes: { ...S.apt },
      skills: S.entries.filter((e) => e.on).map((e) => e.name),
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
    supports: Array.isArray(st.supports) ? st.supports.slice(0, 6) : S.supports,
    scenario: st.scenario ?? null,
    scenarioGold: st.scenarioGold ?? null,
    evoSelected: new Set(st.evoSelected ?? []),
    registerName: st.registerName ?? "",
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
// 初期化
// ---------------------------------------------------------------------------
export function initTab2(d) {
  deps = d;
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
