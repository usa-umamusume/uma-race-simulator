// レースシミュレーター HTMLサイト（第5段階）の画面ロジック。
// 計算は worker.mjs（Web Worker）側でエンジンを回し、画面は固まらない。
// カスタム個体はプリセット（samples-9.json）と同一形式で保持し、
// worker 側でも同じ変換（presetToRunner）を通す。
// 第5段階: 「シミュレーション」「ウマ娘プリセット登録」の2タブ構成にし、
// カスタム個体の管理・書き出し/読み込み・スキル一括登録を後者へ集約した。
// スキル一括登録の解決ロジックは bulk-register.mjs（純粋関数）。

import {
  resolveLines,
  applyOrganization,
  sortForPreview,
  toSkillRefs,
} from "./bulk-register.mjs";

const $ = (id) => document.getElementById(id);
const worker = new Worker(new URL("worker.mjs", import.meta.url), { type: "module" });

let courses = [];
let catalog = null; // { umas, inheritedUniques, inheritedEvolved, pool }
let lastRun = null; // { settings, courseSourceRow, members }

const ROTATION_JP = { right: "右回り", left: "左回り", straight: "直線" };
const LS_KEY = "raceSimCustomsV1";

// ---------------------------------------------------------------------------
// カスタム個体の保存（localStorage）
// ---------------------------------------------------------------------------
function loadCustoms() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((c) => c && c.id && c.presetName) : [];
  } catch {
    return [];
  }
}

function saveCustoms() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(customs));
  } catch (e) {
    $("status").innerHTML = `<span class="error">カスタム個体の保存に失敗しました: ${e.message}</span>`;
  }
}

let customs = loadCustoms();
let idCounter = 0;
function newId() {
  idCounter += 1;
  return `c${Date.now().toString(36)}${idCounter}`;
}

// worker へ送る形（内部 id を落としたプリセット形式）
function toPresetForm(c) {
  const { id, ...rest } = c;
  return rest;
}

function uniqueCustomName(base) {
  const names = new Set(customs.map((c) => c.presetName));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) {
    const cand = `${base}（${i}）`;
    if (!names.has(cand)) return cand;
  }
}

// ---------------------------------------------------------------------------
// レース設定・メンバー選択（第1段階から継続）
// 第6段階: レース形式（チャンミ／LoH／自由）、チーム振り分け、
// 枠番希望（内枠／外枠／ランダム）をメンバーごとに指定できる
// ---------------------------------------------------------------------------
// 形式ごとの制約（worker 側でも同じ内容を検証する）
const FORMAT_RULES = {
  champions: { fieldSize: 9, maxTeams: 3, teamSize: 3, label: "チャンミ（9頭立て・3人×3グループまで）" },
  loh: { fieldSize: 12, maxTeams: 2, teamSize: 3, mobs: true, label: "LoH（12頭立て・3人×2グループ＋モブ）" },
  free: { fieldSize: Infinity, maxTeams: 3, teamSize: Infinity, label: "自由（頭数制限なし）" },
};
// メンバーごとの指定（キー: "preset:<名前>" / "custom:<id>"）
const memberOptions = new Map();
function memberOpt(key) {
  if (!memberOptions.has(key)) memberOptions.set(key, { team: "", gate: "random" });
  return memberOptions.get(key);
}
function teamOptionsHtml(selected) {
  const maxTeams = FORMAT_RULES[$("formatSel").value]?.maxTeams ?? 3;
  const labels = ["A", "B", "C"].slice(0, maxTeams);
  const opts = [`<option value="">チームなし</option>`]
    .concat(labels.map((t) => `<option value="${t}" ${selected === t ? "selected" : ""}>チーム ${t}</option>`))
    .join("");
  return `<select data-opt="team">${opts}</select>`;
}
function gateOptionsHtml(selected) {
  const defs = [["random", "枠: ランダム"], ["inner", "枠: 内枠"], ["outer", "枠: 外枠"]];
  return `<select data-opt="gate">${defs
    .map(([v, l]) => `<option value="${v}" ${selected === v ? "selected" : ""}>${l}</option>`)
    .join("")}</select>`;
}
function memberControlsHtml(key) {
  const o = memberOpt(key);
  return `<span class="memberOpts" data-key="${escapeHtml(key)}">${teamOptionsHtml(o.team)} ${gateOptionsHtml(o.gate)}</span>`;
}
// チーム／枠番セレクトの変更を memberOptions へ反映する（再描画しても保持）
document.addEventListener("change", (ev) => {
  const sel = ev.target.closest?.("select[data-opt]");
  if (!sel) return;
  const wrap = sel.closest(".memberOpts");
  if (!wrap) return;
  const o = memberOpt(wrap.dataset.key);
  o[sel.dataset.opt] = sel.value;
});

function currentFormat() {
  return {
    kind: $("formatSel").value,
    mobStyle: $("mobStyleSel").value,
  };
}

function refreshFormat() {
  const kind = $("formatSel").value;
  $("mobSettings").style.display = kind === "loh" ? "" : "none";
  $("formatNote").textContent =
    kind === "loh"
      ? "LoH: 選択したメンバー（最大6人・2グループまで）の残り枠はモブが自動で入ります。モブの脚質は下で選べます（ランダムは試行ごとに抽選）。"
      : kind === "champions"
        ? "チャンミ: 出走は最大9頭、チームは3人×3グループまでです。"
        : "自由: 頭数制限はありません（チームはA〜Cの3グループまで）。";
  // 形式で使えるチーム数が変わるため、メンバー行のコントロールを描き直す
  // （LoH で使えなくなるチーム C はチームなしへ戻す）
  document.querySelectorAll(".memberOpts").forEach((wrap) => {
    const o = memberOpt(wrap.dataset.key);
    if (kind === "loh" && o.team === "C") o.team = "";
    wrap.innerHTML = `${teamOptionsHtml(o.team)} ${gateOptionsHtml(o.gate)}`;
  });
}

function currentSettings() {
  return {
    trackCondition: $("trackConditionSel").value,
    season: $("seasonSel").value,
    weather: $("weatherSel").value,
    trials: Math.max(1, Number($("trialsInput").value) || 1),
    seed: Number($("seedInput").value) || 0,
    g1: $("g1Check").checked,
  };
}

function selectedMembers() {
  const members = [];
  for (const el of document.querySelectorAll("#presetList input[type=checkbox]:checked")) {
    const o = memberOpt(`preset:${el.value}`);
    members.push({ preset: el.value, team: o.team || null, gate: o.gate });
  }
  for (const el of document.querySelectorAll("#customMemberList input[type=checkbox]:checked")) {
    const c = customs.find((x) => x.id === el.value);
    if (!c) continue;
    const o = memberOpt(`custom:${c.id}`);
    members.push({ custom: toPresetForm(c), team: o.team || null, gate: o.gate });
  }
  return members;
}

// 形式の制約（頭数・チーム数・チーム人数）を画面側でも検証する
function validateFormat(members) {
  const rules = FORMAT_RULES[$("formatSel").value] ?? FORMAT_RULES.free;
  if (members.length > rules.fieldSize) {
    return `このレース形式では出走は最大 ${rules.fieldSize} 頭までです（現在 ${members.length} 頭選択中）`;
  }
  if (rules.mobs) {
    // LoH はモブが残り枠を埋めるため、選択メンバーは 12 - モブ分。
    // 実質の上限は teamSize × maxTeams
    const maxSelected = rules.teamSize * rules.maxTeams;
    if (members.length > maxSelected) {
      return `LoH では選択できるメンバーは最大 ${maxSelected} 人までです（残りはモブが入ります）`;
    }
  }
  const counts = new Map();
  for (const m of members) if (m.team) counts.set(m.team, (counts.get(m.team) ?? 0) + 1);
  if (counts.size > rules.maxTeams) return `チームは最大 ${rules.maxTeams} グループまでです`;
  for (const [t, n] of counts) {
    if (n > rules.teamSize) return `チーム ${t} は最大 ${rules.teamSize} 人までです（現在 ${n} 人）`;
  }
  return null;
}

function refreshCourses() {
  const venue = $("venueSel").value;
  const list = courses.filter((c) => c.venue === venue);
  $("courseSel").innerHTML = list
    .map(
      (c) =>
        `<option value="${c.sourceRow}">${c.surface}${c.distanceM}m${c.variant ? `（${c.variant}）` : ""}</option>`,
    )
    .join("");
  refreshRotation();
}

function refreshRotation() {
  const c = courses.find((x) => x.sourceRow === Number($("courseSel").value));
  $("rotationLabel").textContent = c
    ? `回り方向: ${ROTATION_JP[c.rotation] ?? "未指定"}（コースDBから自動）`
    : "";
}

// ---------------------------------------------------------------------------
// カスタム個体の一覧・メンバー表示
// ---------------------------------------------------------------------------
function renderCustoms() {
  const list = $("customList");
  if (customs.length === 0) {
    list.innerHTML = `<span class="note">保存済みのカスタム個体はありません。「新規作成」から作れます。</span>`;
  } else {
    list.innerHTML = customs
      .map((c) => {
        const nSkills =
          (c.mainUnique ? 1 : 0) +
          (c.inheritedEvolvedUniques?.length ?? 0) +
          (c.inheritedUniques?.length ?? 0) +
          (c.skills?.length ?? 0);
        return (
          `<div class="customRow"><strong>${escapeHtml(c.presetName)}</strong>` +
          `（${escapeHtml(c.umaName ?? "")} / ${escapeHtml(c.style ?? "")} / スキル${nSkills}件） ` +
          `<button class="small" data-act="edit" data-id="${c.id}">編集</button> ` +
          `<button class="small" data-act="copy" data-id="${c.id}">複製</button> ` +
          `<button class="small" data-act="export" data-id="${c.id}">書き出し</button> ` +
          `<button class="small" data-act="delete" data-id="${c.id}">削除</button></div>`
        );
      })
      .join("");
  }
  const mem = $("customMemberList");
  if (customs.length === 0) {
    mem.innerHTML = `<span class="note">保存済みのカスタム個体がここに並びます</span>`;
  } else {
    mem.innerHTML = customs
      .map(
        (c) =>
          `<label style="display:inline-block;margin:2px 10px 2px 0">` +
          `<input type="checkbox" value="${c.id}"> ${escapeHtml(c.presetName)}（${escapeHtml(c.umaName ?? "")} / ${escapeHtml(c.style ?? "")}）</label>` +
          memberControlsHtml(`custom:${c.id}`),
      )
      .join("");
  }
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---------------------------------------------------------------------------
// 個体エディタ
// ---------------------------------------------------------------------------
let editingId = null; // null = 新規作成
let edInheritedEvolved = [];
let edInherited = [];
let edPool = [];

function baseUma() {
  const id = Number($("edBaseUma").value);
  return catalog?.umas.find((u) => u.id === id) ?? null;
}

function refreshMainUniqueLabel() {
  const u = baseUma();
  $("edMainUniqueName").textContent = u ? `${u.mainUniqueName ?? "（なし）"}` : "-";
}

function openEditor(custom) {
  editingId = custom?.id ?? null;
  $("editorTitle").textContent = custom ? `個体を編集: ${custom.presetName}` : "個体を作成";
  $("editorError").textContent = "";
  $("edName").value = custom?.presetName ?? "";
  if (custom?.mainUnique?.uniqueId != null) {
    $("edBaseUma").value = String(custom.mainUnique.uniqueId);
  }
  $("edStyle").value = custom?.style ?? "差し";
  $("edMotivation").value = custom?.motivation ?? "絶好調";
  const st = custom?.stats ?? {};
  $("edSpeed").value = st["スピード"] ?? 1200;
  $("edStamina").value = st["スタミナ"] ?? 1200;
  $("edPower").value = st["パワー"] ?? 1200;
  $("edGuts").value = st["根性"] ?? 1200;
  $("edWisdom").value = st["賢さ"] ?? 1200;
  const ap = custom?.aptitudes ?? {};
  $("edAptSurface").value = ap.surface ?? "A";
  $("edAptDistance").value = ap.distance ?? "A";
  $("edAptStyle").value = ap.style ?? "A";
  edInheritedEvolved = [...(custom?.inheritedEvolvedUniques ?? [])];
  edInherited = [...(custom?.inheritedUniques ?? [])];
  edPool = [...(custom?.skills ?? [])];
  refreshMainUniqueLabel();
  renderSelectedSkills();
  renderSkillResults();
  $("editorArea").style.display = "";
  $("editorArea").scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeEditor() {
  editingId = null;
  $("editorArea").style.display = "none";
}

function collectEditor() {
  const u = baseUma();
  if (!u) throw new Error("ベースの育成ウマ娘を選択してください");
  const name = $("edName").value.trim();
  if (!name) throw new Error("名前を入力してください");
  const num = (id, label) => {
    const v = Number($(id).value);
    if (!Number.isFinite(v) || v <= 0) throw new Error(`${label}には正の数値を入力してください`);
    return Math.round(v);
  };
  return {
    presetName: name,
    umaName: u.umaName,
    style: $("edStyle").value,
    stats: {
      "スピード": num("edSpeed", "スピード"),
      "スタミナ": num("edStamina", "スタミナ"),
      "パワー": num("edPower", "パワー"),
      "根性": num("edGuts", "根性"),
      "賢さ": num("edWisdom", "賢さ"),
    },
    aptitudes: {
      surface: $("edAptSurface").value,
      distance: $("edAptDistance").value,
      style: $("edAptStyle").value,
    },
    motivation: $("edMotivation").value,
    gate: "ランダム",
    mainUnique: { name: u.mainUniqueName, uniqueId: u.id },
    inheritedEvolvedUniques: edInheritedEvolved.map((s) => ({ name: s.name, uniqueId: s.uniqueId })),
    inheritedUniques: edInherited.map((s) => ({ name: s.name, uniqueId: s.uniqueId })),
    skills: edPool.map((s) => {
      const o = { name: s.name, source: s.source, utoolsId: s.utoolsId };
      if (s.umaName) o.umaName = s.umaName;
      return o;
    }),
  };
}

// ---------------------------------------------------------------------------
// スキル選択UI
// ---------------------------------------------------------------------------
const CAT_LABEL = {
  inheritedUnique: "継承固有",
  inheritedEvolved: "継承進化固有",
  general: "一般",
  umaEvolution: "育成進化",
  scenarioEvolution: "シナリオ進化",
};

// 検索候補を { cat, key, name, meta, add } の形にそろえる
function skillCandidates() {
  if (!catalog) return [];
  const out = [];
  for (const s of catalog.inheritedUniques) {
    out.push({
      cat: "inheritedUnique",
      key: `inh:${s.uniqueId}`,
      name: s.name,
      meta: `継承元: ${s.umaName}`,
      add: () => edInherited.push({ name: s.name, uniqueId: s.uniqueId }),
      has: () => edInherited.some((x) => x.uniqueId === s.uniqueId),
    });
  }
  for (const s of catalog.inheritedEvolved) {
    out.push({
      cat: "inheritedEvolved",
      key: `inhEvo:${s.uniqueId}`,
      name: s.name,
      meta: `継承元: ${s.umaName}`,
      add: () => edInheritedEvolved.push({ name: s.name, uniqueId: s.uniqueId }),
      has: () => edInheritedEvolved.some((x) => x.uniqueId === s.uniqueId),
    });
  }
  for (const s of catalog.pool) {
    out.push({
      cat: s.source,
      key: `${s.source}:${s.utoolsId}`,
      name: s.name,
      meta: [s.rarity, s.category, s.umaName ? `対応: ${s.umaName}` : null]
        .filter(Boolean)
        .join(" / "),
      add: () =>
        edPool.push({
          name: s.name,
          source: s.source,
          utoolsId: s.utoolsId,
          ...(s.umaName ? { umaName: s.umaName } : {}),
        }),
      has: () => edPool.some((x) => x.source === s.source && String(x.utoolsId) === s.utoolsId),
    });
  }
  return out;
}

let candidatesCache = null;
function renderSkillResults() {
  const box = $("skillResults");
  if (!catalog) {
    box.innerHTML = `<span class="note">スキルDBを読み込み中…</span>`;
    return;
  }
  if (!candidatesCache) candidatesCache = skillCandidates();
  const cat = $("skillCatSel").value;
  const q = $("skillSearchInput").value.trim();
  const matched = candidatesCache.filter(
    (c) => (cat === "all" || c.cat === cat) && (q === "" || c.name.includes(q)),
  );
  $("skillCountLabel").textContent = `該当 ${matched.length} 件（先頭80件まで表示）`;
  if (matched.length === 0) {
    box.innerHTML = `<span class="note">該当するスキルがありません</span>`;
    return;
  }
  box.innerHTML = matched
    .slice(0, 80)
    .map((c, i) => {
      const added = c.has();
      return (
        `<div class="row"><span>[${CAT_LABEL[c.cat]}] ${escapeHtml(c.name)}</span>` +
        `<span class="meta">${escapeHtml(c.meta)}</span>` +
        `<button class="small" data-add="${i}" ${added ? "disabled" : ""}>${added ? "追加済み" : "追加"}</button></div>`
      );
    })
    .join("");
  // 表示中の候補をボタンから引けるように保持する
  box._shown = matched.slice(0, 80);
}

function renderSelectedSkills() {
  const area = $("selectedSkills");
  const u = baseUma();
  area.innerHTML = "";
  if (u?.mainUniqueName) {
    const d = document.createElement("div");
    d.innerHTML = `本体固有（自動）: <span class="selSkill">${escapeHtml(u.mainUniqueName)}</span>`;
    area.appendChild(d);
  }
  const addGroup = (title, items, renderLabel, removeAt) => {
    if (items.length === 0) return;
    const d = document.createElement("div");
    d.appendChild(document.createTextNode(`${title}: `));
    items.forEach((s, i) => {
      const span = document.createElement("span");
      span.className = "selSkill";
      span.appendChild(document.createTextNode(renderLabel(s)));
      const b = document.createElement("button");
      b.textContent = "×";
      b.title = "削除";
      b.addEventListener("click", () => {
        removeAt(i);
        renderSelectedSkills();
        renderSkillResults();
      });
      span.appendChild(b);
      d.appendChild(span);
    });
    area.appendChild(d);
  };
  addGroup("継承進化固有", edInheritedEvolved, (s) => s.name, (i) => edInheritedEvolved.splice(i, 1));
  addGroup("継承固有", edInherited, (s) => s.name, (i) => edInherited.splice(i, 1));
  addGroup(
    "一般・進化",
    edPool,
    (s) => `${s.name}［${CAT_LABEL[s.source] ?? s.source}］`,
    (i) => edPool.splice(i, 1),
  );
  if (edInheritedEvolved.length + edInherited.length + edPool.length === 0) {
    const d = document.createElement("div");
    d.innerHTML = `<span class="note">継承・一般・進化スキルはまだ選択されていません</span>`;
    area.appendChild(d);
  }
}

// ---------------------------------------------------------------------------
// 書き出し・読み込み（要約＋JSONコードブロック形式）
// ---------------------------------------------------------------------------
function exportText(objOrArr) {
  const arr = Array.isArray(objOrArr) ? objOrArr : [objOrArr];
  const lines = arr.map((c) => {
    const skillNames = [
      c.mainUnique?.name,
      ...(c.inheritedEvolvedUniques ?? []).map((s) => s.name),
      ...(c.inheritedUniques ?? []).map((s) => s.name),
      ...(c.skills ?? []).map((s) => s.name),
    ].filter(Boolean);
    const st = c.stats ?? {};
    return (
      `【カスタム個体】${c.presetName}（${c.umaName ?? ""} / ${c.style ?? ""} / やる気 ${c.motivation ?? ""}）\n` +
      `ステータス: スピード${st["スピード"]} スタミナ${st["スタミナ"]} パワー${st["パワー"]} 根性${st["根性"]} 賢さ${st["賢さ"]}` +
      ` / 適性: 馬場${c.aptitudes?.surface ?? ""} 距離${c.aptitudes?.distance ?? ""} 脚質${c.aptitudes?.style ?? ""}\n` +
      `スキル: ${skillNames.join("、") || "なし"}`
    );
  });
  const json = JSON.stringify(arr.map((c) => toPresetForm(c)), null, 1);
  return `${lines.join("\n")}\n\n\`\`\`json\n${json}\n\`\`\``;
}

function parseImport(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = (m ? m[1] : text).trim();
  const data = JSON.parse(raw);
  const arr = Array.isArray(data) ? data : [data];
  return arr.map((c) => normalizeImported(c));
}

function normalizeImported(c) {
  if (!c || typeof c !== "object" || !c.presetName) {
    throw new Error("個体の形式が不正です（presetName がありません）");
  }
  const st = c.stats ?? {};
  const numOr = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    presetName: String(c.presetName),
    umaName: c.umaName ?? "",
    style: c.style ?? "差し",
    stats: {
      "スピード": numOr(st["スピード"], 1200),
      "スタミナ": numOr(st["スタミナ"], 1200),
      "パワー": numOr(st["パワー"], 1200),
      "根性": numOr(st["根性"], 1200),
      "賢さ": numOr(st["賢さ"], 1200),
    },
    aptitudes: {
      surface: c.aptitudes?.surface ?? "A",
      distance: c.aptitudes?.distance ?? "A",
      style: c.aptitudes?.style ?? "A",
    },
    motivation: c.motivation ?? "絶好調",
    gate: c.gate ?? "ランダム",
    mainUnique: c.mainUnique ?? null,
    inheritedEvolvedUniques: c.inheritedEvolvedUniques ?? [],
    inheritedUniques: c.inheritedUniques ?? [],
    skills: (c.skills ?? []).map((s) => ({
      name: s.name,
      source: s.source,
      utoolsId: String(s.utoolsId),
      ...(s.umaName ? { umaName: s.umaName } : {}),
    })),
  };
}

// ---------------------------------------------------------------------------
// 結果表示（第1段階から継続、第3段階で着順9列化・スタミナ列・
// スキル並び替え・不発の着順別内訳を追加）
// ---------------------------------------------------------------------------
// スキルの表示順: カテゴリ順（本体固有 → 継承進化固有 → 継承固有 →
// 一般＋進化）× カテゴリ内はID順。IDはスキルキーの2要素目
// （unique:<育成ウマ娘ID>:... / <source>:<utoolsId>）から取る
const SKILL_CAT_ORDER = {
  mainUnique: 0,
  inheritedEvolvedUnique: 1,
  inheritedUnique: 2,
  general: 3,
  scenarioEvolution: 3,
  umaEvolution: 3,
};
function skillOrderKey(s) {
  const cat = SKILL_CAT_ORDER[s.kind] ?? 3;
  const id = Number(String(s.key ?? "").split(":")[1]) || 0;
  return [cat, id];
}
function sortSkillsForDisplay(skills) {
  return skills
    .map((s, idx) => ({ s, idx }))
    .sort((x, y) => {
      const [xc, xi] = skillOrderKey(x.s);
      const [yc, yi] = skillOrderKey(y.s);
      return xc - yc || xi - yi || x.idx - y.idx;
    })
    .map(({ s }) => s);
}

// 不発率（着順区分別）: 分母はそのスキルの不発総数（賢さ不発＋条件不発）。
// 不発総数が0のスキルは「—」と表示する
function failRatePct(s, count) {
  const total = (s.wisdomFail ?? 0) + (s.conditionFail ?? 0);
  if (!total) return "—";
  return ((count / total) * 100).toFixed(1) + "%";
}

// 着順セルの背景色: その行の最大値を最も濃い黄色、0は白、中間は比例
function rankCellColor(count, rowMax) {
  if (!count || !rowMax) return "#ffffff";
  const t = count / rowMax; // 0 < t <= 1
  // 白 (255,255,255) → 濃い黄色 (255,193,7) を線形補間
  const g = Math.round(255 - (255 - 193) * t);
  const b = Math.round(255 - (255 - 7) * t);
  return `rgb(255, ${g}, ${b})`;
}

function renderResult(result) {
  const area = $("resultArea");
  // 着順列は最低9列（1位〜9位）。出走数が9を超える場合はその数まで
  const rankCols = Math.max(9, ...result.runners.map((r) => r.rankCounts.length));
  const rankHead = Array.from({ length: rankCols }, (_, i) => `<th>${i + 1}位</th>`).join("");
  const rows = result.runners
    .map((r) => {
      const rowMax = Math.max(0, ...r.rankCounts);
      const cells = Array.from({ length: rankCols }, (_, i) => {
        const n = r.rankCounts[i] ?? 0;
        return `<td style="background:${rankCellColor(n, rowMax)}">${n}</td>`;
      }).join("");
      const st = r.staminaStats;
      return (
        `<tr><td class="name">${escapeHtml(r.name)}${r.team ? `（チーム ${escapeHtml(r.team)}）` : ""}</td>` +
        `<td>${(r.winRate * 100).toFixed(1)}%（${r.wins}勝）</td>` +
        `<td>${r.avgRank.toFixed(2)}</td>` +
        `<td>${r.avgFinishTimeSec != null ? r.avgFinishTimeSec.toFixed(2) + "s" : "-"}</td>` +
        cells +
        `<td>${st ? st.avgConsumptionPct.toFixed(1) + "%" : "-"}</td>` +
        `<td>${st ? (st.staminaKeepRate * 100).toFixed(1) + "%" : "-"}</td>` +
        `<td>${st ? (st.hpDepletedRate * 100).toFixed(1) + "%" : "-"}</td>` +
        `<td>${st ? st.staminaKeepRecoveryPct.toFixed(1) + "%" : "-"}</td></tr>`
      );
    })
    .join("");
  const skillSections = result.runners
    .map((r) => {
      const lines = sortSkillsForDisplay(r.skills)
        .map((s) =>
          s.disabled === result.trials
            ? `<tr><td class="name">${escapeHtml(s.name)}</td><td colspan="8">無効 ${s.disabled}回</td></tr>`
            : `<tr><td class="name">${escapeHtml(s.name)} [${escapeHtml(s.kind)}]</td>` +
              `<td>${s.activated}</td><td>${s.wisdomFail}</td><td>${s.conditionFail}</td>` +
              `<td>${failRatePct(s, s.failRank1 ?? 0)}</td><td>${failRatePct(s, s.failRank23 ?? 0)}</td><td>${failRatePct(s, s.failRank4Plus ?? 0)}</td>` +
              `<td>${s.forceActivated}</td><td>${s.totalActivations}</td></tr>`,
        )
        .join("");
      return (
        `<h3>${escapeHtml(r.name)}</h3><table><tr><th class="name">スキル</th><th>発動</th>` +
        `<th>賢さ不発</th><th>条件不発</th><th>1着勝利：不発率</th><th>2〜3着：不発率</th><th>4着以下：不発率</th><th>強制発動</th><th>総発動回数</th></tr>${lines}</table>`
      );
    })
    .join("");
  area.innerHTML =
    `<h2>結果（${result.trials}試行 / シード ${result.seed}）</h2>` +
    `<table><tr><th class="name">個体</th><th>勝率</th><th>平均着順</th><th>平均タイム</th>${rankHead}<th>平均スタミナ消費</th><th>持久力温存突入率</th><th>HP切れ率</th><th>必要回復量</th></tr>${rows}</table>` +
    `<div class="note">平均スタミナ消費: 試行ごとに (初期HP − ゴール時HP) ÷ 初期HP を計算し平均した正味の消費割合（回復スキルで回復した分は差し引かれます）。持久力温存突入率: 中盤（セクション11〜15）で持久力温存に1回以上突入した試行の割合です。温存は、残りHPが「中盤の残り＋終盤をフルスパートで走り切るのに必要な量 ×1.035〜1.04」を下回ると判定され、温存中は位置取り調整（中盤の加速イベント）が止まります（RACE-005、umasim ベースの推定仕様）。HP切れ率: ゴール時のHPが0だった試行の割合です。必要回復量: 温存に突入した試行について、初回突入時点で不足していたHP量を初期HP比（%）で表し、全試行の最大値を取ったものです。その量の回復が突入判定時点までにあれば、全試行で温存を回避できた計算になります（温存が一度も発生しなかった個体は 0%）。回復スキルの効果量も初期HP比（%）なので、そのまま比べられます。着順列の背景色は行ごとの最大値を最も濃い黄色としたグラデーションです。</div>` +
    `<div class="note">未評価・未適用として記録された項目: ${result.unevaluated.length ? escapeHtml(result.unevaluated.join(", ")) : "なし"}</div>` +
    `<h2>スキル発動集計</h2>${skillSections}`;
  $("replayTrialSel").innerHTML = Array.from({ length: result.trials }, (_, i) =>
    `<option value="${i}">試行 ${i + 1}</option>`,
  ).join("");
  $("replayField").style.display = "";
}

// ---------------------------------------------------------------------------
// worker とのやり取り
// ---------------------------------------------------------------------------
worker.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === "ready") {
    $("simVersion").textContent = msg.simVersion;
    courses = msg.courses;
    catalog = msg.catalog;
    candidatesCache = null;
    const venues = [...new Set(courses.map((c) => c.venue))];
    $("venueSel").innerHTML = venues.map((v) => `<option>${escapeHtml(v)}</option>`).join("");
    $("venueSel").value = venues.includes("東京") ? "東京" : venues[0];
    refreshCourses();
    const tokyo2400 = courses.find(
      (c) => c.venue === "東京" && c.surface === "芝" && c.distanceM === 2400,
    );
    if (tokyo2400) $("courseSel").value = String(tokyo2400.sourceRow);
    refreshRotation();
    $("presetList").innerHTML = msg.presets
      .map(
        (p) =>
          `<label><input type="checkbox" value="${escapeHtml(p.presetName)}" checked> ${escapeHtml(p.presetName)}（${escapeHtml(p.umaName)} / ${escapeHtml(p.style)}）</label>` +
          memberControlsHtml(`preset:${p.presetName}`),
      )
      .join("");
    $("edBaseUma").innerHTML = catalog.umas
      .map((u) => `<option value="${u.id}">${escapeHtml(u.umaName)}</option>`)
      .join("");
    renderCustoms();
    refreshFormat();
    $("runBtn").disabled = false;
    $("status").textContent = "";
    return;
  }
  if (msg.type === "result") {
    $("runBtn").disabled = false;
    $("status").textContent = "完了";
    renderResult(msg.result);
    return;
  }
  if (msg.type === "trace") {
    try {
      sessionStorage.setItem("raceSiteTraceData", JSON.stringify(msg.data));
    } catch (e) {
      $("status").innerHTML = `<span class="error">リプレイ用データの保存に失敗しました: ${e.message}</span>`;
      return;
    }
    $("status").textContent = "リプレイを開きます";
    window.open("replay.html", "_blank");
    return;
  }
  if (msg.type === "error") {
    $("runBtn").disabled = false;
    $("replayBtn").disabled = false;
    $("status").innerHTML = `<span class="error">エラー: ${escapeHtml(msg.message)}</span>`;
  }
};

// ---------------------------------------------------------------------------
// タブ切り替え（シミュレーション / ウマ娘プリセット登録）
// ---------------------------------------------------------------------------
function showTab(which) {
  const sim = which === "sim";
  $("tabSim").style.display = sim ? "" : "none";
  $("tabPreset").style.display = sim ? "none" : "";
  $("tabBtnSim").classList.toggle("active", sim);
  $("tabBtnPreset").classList.toggle("active", !sim);
}
$("tabBtnSim").addEventListener("click", () => showTab("sim"));
$("tabBtnPreset").addEventListener("click", () => showTab("preset"));

$("venueSel").addEventListener("change", refreshCourses);
$("courseSel").addEventListener("change", refreshRotation);

$("formatSel").addEventListener("change", refreshFormat);

$("runBtn").addEventListener("click", () => {
  const members = selectedMembers();
  if (members.length === 0) {
    $("status").innerHTML = `<span class="error">出走メンバーを1人以上選択してください</span>`;
    return;
  }
  const names = members.map((m) => m.preset ?? m.custom.presetName);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) {
    $("status").innerHTML = `<span class="error">同名の個体は同時に出走できません: ${escapeHtml(dup)}</span>`;
    return;
  }
  const formatError = validateFormat(members);
  if (formatError) {
    $("status").innerHTML = `<span class="error">${escapeHtml(formatError)}</span>`;
    return;
  }
  const settings = currentSettings();
  lastRun = {
    settings,
    courseSourceRow: Number($("courseSel").value),
    members,
    format: currentFormat(),
  };
  $("runBtn").disabled = true;
  $("status").textContent = `実行中…（${settings.trials}試行）`;
  $("resultArea").innerHTML = "";
  $("replayField").style.display = "none";
  worker.postMessage({ type: "run", ...lastRun });
});

$("replayBtn").addEventListener("click", () => {
  if (!lastRun) return;
  $("replayBtn").disabled = true;
  $("status").textContent = "リプレイ用に再実行中…";
  worker.postMessage({
    type: "replay",
    ...lastRun,
    trial: Number($("replayTrialSel").value),
  });
  setTimeout(() => { $("replayBtn").disabled = false; }, 3000);
});

// ---------------------------------------------------------------------------
// カスタム個体の管理イベント
// ---------------------------------------------------------------------------
$("newCustomBtn").addEventListener("click", () => openEditor(null));

$("customList").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-act]");
  if (!btn) return;
  const c = customs.find((x) => x.id === btn.dataset.id);
  if (!c) return;
  const act = btn.dataset.act;
  if (act === "edit") openEditor(c);
  if (act === "copy") {
    const copy = JSON.parse(JSON.stringify(c));
    copy.id = newId();
    copy.presetName = uniqueCustomName(`${c.presetName} のコピー`);
    customs.push(copy);
    saveCustoms();
    renderCustoms();
  }
  if (act === "export") {
    $("ioText").value = exportText(c);
    $("ioStatus").textContent = `「${c.presetName}」を書き出しました`;
  }
  if (act === "delete") {
    if (!confirm(`カスタム個体「${c.presetName}」を削除しますか？`)) return;
    customs = customs.filter((x) => x.id !== c.id);
    if (editingId === c.id) closeEditor();
    saveCustoms();
    renderCustoms();
  }
});

$("edBaseUma").addEventListener("change", () => {
  refreshMainUniqueLabel();
  renderSelectedSkills();
});
$("skillCatSel").addEventListener("change", renderSkillResults);
$("skillSearchInput").addEventListener("input", renderSkillResults);
$("skillResults").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-add]");
  if (!btn || btn.disabled) return;
  const cand = $("skillResults")._shown?.[Number(btn.dataset.add)];
  if (!cand || cand.has()) return;
  cand.add();
  renderSelectedSkills();
  renderSkillResults();
});

$("saveCustomBtn").addEventListener("click", () => {
  try {
    const data = collectEditor();
    if (editingId) {
      const idx = customs.findIndex((c) => c.id === editingId);
      if (idx < 0) throw new Error("編集対象の個体が見つかりません");
      // 他の個体と名前が重なる場合は連番を付ける
      const clash = customs.some((c) => c.id !== editingId && c.presetName === data.presetName);
      if (clash) data.presetName = uniqueCustomName(data.presetName);
      customs[idx] = { id: editingId, ...data };
    } else {
      data.presetName = uniqueCustomName(data.presetName);
      customs.push({ id: newId(), ...data });
    }
    saveCustoms();
    renderCustoms();
    closeEditor();
    $("status").textContent = `カスタム個体「${data.presetName}」を保存しました`;
    $("customStatus").textContent = `「${data.presetName}」を保存しました`;
  } catch (e) {
    $("editorError").textContent = e.message;
  }
});
$("cancelEditBtn").addEventListener("click", closeEditor);

$("exportAllBtn").addEventListener("click", () => {
  if (customs.length === 0) {
    $("ioStatus").textContent = "保存済みのカスタム個体がありません";
    return;
  }
  $("ioText").value = exportText(customs);
  $("ioStatus").textContent = `${customs.length}件を書き出しました`;
});

$("importBtn").addEventListener("click", () => {
  try {
    const arr = parseImport($("ioText").value);
    if (arr.length === 0) throw new Error("読み込める個体がありませんでした");
    for (const c of arr) {
      c.presetName = uniqueCustomName(c.presetName);
      customs.push({ id: newId(), ...c });
    }
    saveCustoms();
    renderCustoms();
    $("ioStatus").textContent = `${arr.length}件のカスタム個体を読み込みました`;
  } catch (e) {
    $("ioStatus").innerHTML = `<span class="error">読み込みに失敗しました: ${escapeHtml(e.message)}</span>`;
  }
});

// ---------------------------------------------------------------------------
// スキル一括登録（ウマ娘プリセット登録タブ）
// ---------------------------------------------------------------------------
let bulkEntries = [];
let bulkDuplicates = 0;
const BULK_KIND_LABEL = {
  inheritedEvolvedUnique: "継承進化固有",
  inheritedUnique: "継承固有",
  pool: "一般＋進化",
};

function bulkRecompute() {
  // 整理済みをいったん採用へ戻してから再計算する（「戻す」指定は保持）
  for (const e of bulkEntries) {
    if (e.status === "organized") {
      e.status = "adopted";
      e.reason = "";
    }
  }
  applyOrganization(bulkEntries);
}

function bulkOptionLabel(opt) {
  if (opt.kind === "pool") return `${opt.name}［${CAT_LABEL[opt.source] ?? opt.source}］`;
  return `${opt.name}（${opt.umaName}）`;
}

function renderBulkPreview() {
  const area = $("bulkPreview");
  if (bulkEntries.length === 0) {
    area.innerHTML = "";
    $("bulkSummary").textContent = "";
    $("bulkRegisterBtn").disabled = true;
    return;
  }
  const adopted = sortForPreview(bulkEntries);
  const organized = bulkEntries.filter((e) => e.status === "organized");
  const unresolved = bulkEntries.filter((e) => e.status === "unresolved");
  const excluded = bulkEntries.filter((e) => e.status === "excluded");
  $("bulkSummary").textContent =
    `採用 ${adopted.length}件 / 整理済み ${organized.length}件 / 要確認 ${unresolved.length}件 / 除外 ${excluded.length}件` +
    (bulkDuplicates ? ` / 重複行 ${bulkDuplicates}件を統合` : "");
  $("bulkRegisterBtn").disabled = adopted.length === 0;

  let html = "";
  if (adopted.length) {
    html += `<h3>採用されるスキル</h3>`;
    for (const { e, opt } of adopted) {
      const idx = bulkEntries.indexOf(e);
      let choice = "";
      if (e.hasChoice && e.options.length > 1) {
        choice = e.options
          .map(
            (o, oi) =>
              `<button class="choice ${oi === e.selected ? "selected" : ""}" data-bulk-choice="${idx}:${oi}">${escapeHtml(bulkOptionLabel(o))}</button>`,
          )
          .join("");
        html += `<div class="bulkRow"><span class="kind">[${BULK_KIND_LABEL[opt.kind]}]</span>${escapeHtml(e.name)}${choice}<span class="reason">${escapeHtml(e.note)}</span></div>`;
      } else {
        html += `<div class="bulkRow"><span class="kind">[${BULK_KIND_LABEL[opt.kind]}]</span>${escapeHtml(opt.name)}${e.note ? `<span class="reason">${escapeHtml(e.note)}</span>` : ""}</div>`;
      }
    }
  }
  if (organized.length) {
    html += `<h3>整理済み（上位スキルがあるため自動で外したもの）</h3>`;
    for (const e of organized) {
      const idx = bulkEntries.indexOf(e);
      html +=
        `<div class="bulkRow organized">${escapeHtml(e.name)}<span class="reason">${escapeHtml(e.reason)}</span>` +
        `<button class="choice" data-bulk-restore="${idx}">戻す</button></div>`;
    }
  }
  if (unresolved.length) {
    html += `<h3>要確認（DBに一致しませんでした）</h3>`;
    for (const e of unresolved) {
      const idx = bulkEntries.indexOf(e);
      html +=
        `<div class="bulkRow unresolved">${escapeHtml(e.name)}<span class="reason">${escapeHtml(e.note)}</span><br>` +
        `<input type="text" data-bulk-search="${idx}" placeholder="スキル名・ウマ娘名で検索して割り当て" style="width:280px">` +
        `<div class="bulkSearchResults" data-bulk-results="${idx}"></div></div>`;
    }
  }
  if (excluded.length) {
    html += `<h3>除外（警告）</h3>`;
    for (const e of excluded) {
      html += `<div class="bulkRow excluded">${escapeHtml(e.name)}<span class="reason">${escapeHtml(e.note)}</span></div>`;
    }
  }
  area.innerHTML = html;
}

// 要確認行の手動割り当て用: 名前の一部で候補を探す
function bulkSearchOptions(query) {
  if (!catalog || !query) return [];
  const out = [];
  for (const u of catalog.umas) {
    if (!u.umaName.includes(query)) continue;
    for (const s of catalog.inheritedUniques) {
      if (s.uniqueId === u.id) out.push({ label: `${s.name}［継承固有 / ${u.umaName}］`, opt: { kind: "inheritedUnique", uniqueId: s.uniqueId, name: s.name, umaName: s.umaName } });
    }
    for (const s of catalog.inheritedEvolved) {
      if (s.uniqueId === u.id) out.push({ label: `${s.name}［継承進化固有 / ${u.umaName}］`, opt: { kind: "inheritedEvolvedUnique", uniqueId: s.uniqueId, name: s.name, umaName: s.umaName } });
    }
  }
  for (const s of catalog.inheritedUniques) {
    if (s.name.includes(query)) out.push({ label: `${s.name}［継承固有 / ${s.umaName}］`, opt: { kind: "inheritedUnique", uniqueId: s.uniqueId, name: s.name, umaName: s.umaName } });
  }
  for (const s of catalog.inheritedEvolved) {
    if (s.name.includes(query)) out.push({ label: `${s.name}［継承進化固有 / ${s.umaName}］`, opt: { kind: "inheritedEvolvedUnique", uniqueId: s.uniqueId, name: s.name, umaName: s.umaName } });
  }
  for (const s of catalog.pool) {
    if (s.name.includes(query)) {
      out.push({
        label: `${s.name}［${CAT_LABEL[s.source] ?? s.source}${s.umaName ? ` / ${s.umaName}` : ""}］`,
        opt: { kind: "pool", source: s.source, utoolsId: s.utoolsId, name: s.name, rarity: s.rarity ?? null, umaName: s.umaName ?? null },
      });
    }
  }
  const seen = new Set();
  return out
    .filter((x) => {
      const k = x.opt.kind === "pool" ? `p:${x.opt.source}:${x.opt.utoolsId}` : `${x.opt.kind}:${x.opt.uniqueId}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 20);
}

$("bulkParseBtn").addEventListener("click", () => {
  if (!catalog) {
    $("bulkStatus").textContent = "スキルDBの読み込み中です。少し待ってからお試しください";
    return;
  }
  const lines = $("bulkText").value.split(/\r?\n/);
  const { entries, duplicateLines } = resolveLines(lines, catalog);
  bulkEntries = entries;
  bulkDuplicates = duplicateLines;
  bulkRecompute();
  renderBulkPreview();
  $("bulkStatus").textContent = entries.length ? "" : "貼り付けられた行がありませんでした";
});

$("bulkPreview").addEventListener("click", (ev) => {
  const choiceBtn = ev.target.closest("button[data-bulk-choice]");
  if (choiceBtn) {
    const [idx, oi] = choiceBtn.dataset.bulkChoice.split(":").map(Number);
    const e = bulkEntries[idx];
    if (e) {
      e.selected = oi;
      bulkRecompute();
      renderBulkPreview();
    }
    return;
  }
  const restoreBtn = ev.target.closest("button[data-bulk-restore]");
  if (restoreBtn) {
    const e = bulkEntries[Number(restoreBtn.dataset.bulkRestore)];
    if (e) {
      e.restored = true;
      e.status = "adopted";
      e.reason = "";
      bulkRecompute();
      renderBulkPreview();
    }
    return;
  }
  const assignBtn = ev.target.closest("button[data-bulk-assign]");
  if (assignBtn) {
    const box = assignBtn.closest(".bulkSearchResults");
    const opt = box?._options?.[Number(assignBtn.dataset.bulkAssign)];
    const e = bulkEntries[Number(box?.dataset.bulkResults)];
    if (e && opt) {
      e.options = [opt];
      e.selected = 0;
      e.hasChoice = false;
      e.status = "adopted";
      e.note = "手動で割り当て";
      bulkRecompute();
      renderBulkPreview();
    }
  }
});

$("bulkPreview").addEventListener("input", (ev) => {
  const input = ev.target.closest("input[data-bulk-search]");
  if (!input) return;
  const idx = Number(input.dataset.bulkSearch);
  const box = document.querySelector(`[data-bulk-results="${idx}"]`);
  if (!box) return;
  const options = bulkSearchOptions(input.value.trim());
  box._options = options.map((x) => x.opt);
  box.innerHTML = options
    .map((x, i) => `<button data-bulk-assign="${i}">${escapeHtml(x.label)}</button>`)
    .join("");
});

$("bulkRegisterBtn").addEventListener("click", () => {
  const adoptedCount = bulkEntries.filter((e) => e.status === "adopted").length;
  if (adoptedCount === 0) return;
  const refs = toSkillRefs(bulkEntries);
  const firstUma = catalog.umas[0];
  const name = uniqueCustomName($("bulkName").value.trim() || "一括登録個体");
  const custom = {
    id: newId(),
    presetName: name,
    umaName: firstUma.umaName,
    style: "差し",
    stats: { "スピード": 1200, "スタミナ": 1200, "パワー": 1200, "根性": 1200, "賢さ": 1200 },
    aptitudes: { surface: "A", distance: "A", style: "A" },
    motivation: "絶好調",
    gate: "ランダム",
    mainUnique: { name: firstUma.mainUniqueName, uniqueId: firstUma.id },
    inheritedEvolvedUniques: refs.inheritedEvolvedUniques,
    inheritedUniques: refs.inheritedUniques,
    skills: refs.skills,
  };
  customs.push(custom);
  saveCustoms();
  renderCustoms();
  const unresolvedCount = bulkEntries.filter((e) => e.status === "unresolved").length;
  $("bulkStatus").textContent =
    `カスタム個体「${name}」を作成しました（スキル${adoptedCount}件）` +
    (unresolvedCount ? `。要確認 ${unresolvedCount}件は登録に含まれていません` : "");
  openEditor(custom);
});

renderCustoms();
$("status").textContent = "データを読み込み中…";
worker.postMessage({ type: "init" });
