// Vamos-me!（バモスメ）サイトの画面ロジック。
// 計算は worker.mjs（Web Worker）側でエンジンを回し、画面は固まらない。
// 構成: 固定ヘッダー（サイト名／タブ名／セーブ）＋ 3タブの固定フッター。
//   タブ1 レース／シミュ（新デザイン。スロット選択・五角形の発走ボタン・
//     結果カード・スキル発動表・vtグラフ・リプレイ導線）
//   タブ2 育成設計／サポート（tab2.mjs。デフォルトで開くタブ）
//   タブ3 因子設計／サマリ（準備中。タブ2の登録内容の一覧のみ）
//   プリセット登録ビュー（カスタム個体の管理・編集のみ。要件Bで
//     一括登録・書き出し/読み込みのUIは削除し、内部処理だけ残している）
// カスタム個体はプリセット（samples-9.json）と同一形式で保持し、
// worker 側でも同じ変換（presetToRunner）を通す。

import {
  resolveLines,
  applyOrganization,
  sortForPreview,
  toSkillRefs,
} from "./bulk-register.mjs";
import { VT_CLASSES, buildSkillTimeSeries, buildVtSeries, drawVtGraph, windowContributionM, vtDurationSec, vtMaxWinStart } from "./vt-graph.mjs";
import { buildSaveUrl, copyTextToClipboard, decodeSave, saveUrlFromHash } from "./save-url.mjs";
import { initTab2, activateTab2, getTab2SaveData, applyTab2SaveData, refreshTab2Bar } from "./tab2.mjs";
import { fetchSharedCustoms, upsertSharedCustom, deleteSharedCustom } from "./shared-customs.mjs";
import { computeCfDiff, formatCfDiff } from "./cf-format.mjs";

const $ = (id) => document.getElementById(id);
const worker = new Worker(new URL("worker.mjs", import.meta.url), { type: "module" });

let courses = [];
let presets = []; // { presetName, umaName, style }
let catalog = null; // { umas, inheritedUniques, inheritedEvolved, pool }
let lastRun = null; // { settings, courseSourceRow, members, format }
let lastResult = null;
let lastDistanceM = 2400;
let numByIndex = new Map();

const ROTATION_JP = { right: "右回り", left: "左回り", straight: "直線" };
const TRACK_JP = { firm: "良", good: "稍重", soft: "重", heavy: "不良" };
const FORMAT_JP = { champions: "チャンミ", loh: "LoH", free: "自由" };
const LS_KEY = "raceSimCustomsV1";
// 登録名の固定リスト（要件A、18件。tab2.mjs と同じリスト）
const MEMBER_NAMES = [
  "へろへろ", "おに子", "雨湯月蓮", "りとを", "キズキ", "マル", "のぉす", "きゅむ",
  "ハシルトブ", "むふり", "たこ", "ゆまる", "カネル", "ぎあす", "たき", "わかたけ", "KD", "※サ外",
];

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---------------------------------------------------------------------------
// カスタム個体の保存（localStorage）
// ---------------------------------------------------------------------------
function loadCustoms() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    // 要件A: 既存個体（登録名なし）は ※サ外 へ移行する。自由記述は空の
    // まま移行し、編集時にあらためて入力を求める（保存時に必須チェック）
    return arr
      .filter((c) => c && c.id && c.presetName)
      .map((c) => ({
        ...c,
        registerName: MEMBER_NAMES.includes(c.registerName) ? c.registerName : "※サ外",
        freeNote: c.freeNote ?? "",
      }));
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

$("edRegName").innerHTML = MEMBER_NAMES.map(
  (m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`,
).join("");

let customs = loadCustoms();

// ---------------------------------------------------------------------------
// カスタム個体の共有（GAS中継、shared-customs.mjs）
// 共有個体は customs へマージして表示する（shared:true が付く）。同一idが
// ローカルにもある場合は共有側を正とする。共有側で削除された個体は、
// ローカルに残っている共有由来のコピーも一覧から落とす。
// ---------------------------------------------------------------------------
let sharedStatus = "pending"; // 'pending' | 'ok' | 'error'
let sharedRefreshSeq = 0;

function mergeSharedItems(items) {
  const ids = new Set(items.map((c) => c.id));
  customs = customs.filter((c) => !c.shared || ids.has(c.id));
  for (const item of items) {
    const norm = {
      ...item,
      registerName: MEMBER_NAMES.includes(item.registerName) ? item.registerName : "※サ外",
      freeNote: item.freeNote ?? "",
      shared: true,
    };
    const idx = customs.findIndex((c) => c.id === norm.id);
    if (idx >= 0) customs[idx] = norm;
    else customs.push(norm);
  }
}

async function refreshSharedCustoms(force = false) {
  const seq = ++sharedRefreshSeq;
  const res = await fetchSharedCustoms({ force });
  if (seq !== sharedRefreshSeq) return; // 古い取得結果は捨てる
  if (res.ok) {
    sharedStatus = "ok";
    mergeSharedItems(res.items);
    saveCustoms();
    renderSlots();
  } else {
    sharedStatus = "error";
  }
  renderCustoms();
  if (modalSlot != null) renderSlotModal();
}

// 保存した個体を共有へも反映する。失敗してもローカル保存は維持し、
// 指定された要素へ小さく失敗を伝える。
function pushSharedUpsert(custom, noteEl) {
  upsertSharedCustom(custom).then((r) => {
    if (r.ok) {
      custom.shared = true;
      saveCustoms();
      renderCustoms();
      if (modalSlot != null) renderSlotModal();
    } else if (noteEl) {
      noteEl.textContent += "（共有への反映に失敗しました。この端末には保存されています）";
    }
  });
}

let idCounter = 0;
function newId() {
  idCounter += 1;
  return `c${Date.now().toString(36)}${idCounter}`;
}

// worker へ送る形（内部 id と共有フラグを落としたプリセット形式）
function toPresetForm(c) {
  const { id, shared, ...rest } = c;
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
// タブ1: 基本設定タイル
// ---------------------------------------------------------------------------
const sim = {
  courseRow: null,
  trackCondition: "firm",
  season: "冬",
  weather: "晴れ",
  g1: false,
  format: "champions",
  trials: 80,
  slots: new Array(9).fill(null), // {kind:'preset',name} | {kind:'custom',id} | null
  gates: new Array(9).fill("random"),
};
let openTile = null;

function curCourse() {
  return courses.find((c) => c.sourceRow === sim.courseRow) ?? null;
}

const TILES = [
  { id: "venue", label: "レース場", value: () => curCourse()?.venue ?? "…" },
  {
    id: "course",
    label: "コース",
    value: () => {
      const c = curCourse();
      return c ? `${c.surface}／${c.distanceM}m${c.variant ? `<br>（${escapeHtml(c.variant)}）` : ""}` : "…";
    },
  },
  { id: "rotation", label: "コースの向き", value: () => ROTATION_JP[curCourse()?.rotation] ?? "未指定" },
  { id: "season", label: "季節", value: () => sim.season },
  { id: "track", label: "バ場", value: () => TRACK_JP[sim.trackCondition] },
  { id: "weather", label: "天候", value: () => sim.weather },
  { id: "g1", label: "G1レース", value: () => (sim.g1 ? "ON" : "OFF") },
  { id: "format", label: "レース形式", value: () => FORMAT_JP[sim.format] },
  { id: "trials", label: "試行回数", value: () => `${sim.trials}回` },
];

function renderTiles() {
  $("tiles").innerHTML = TILES.map(
    (t) =>
      `<button class="tile ${openTile === t.id ? "open" : ""}" data-tile="${t.id}">` +
      `<span class="t-label">${t.label}</span><span class="t-value">${t.value()}</span></button>`,
  ).join("");
}

function chip(label, selected, data) {
  return `<button class="chip ${selected ? "selected" : ""}" data-chip="${escapeHtml(data)}">${escapeHtml(label)}</button>`;
}

function renderTilePicker() {
  const box = $("tilePicker");
  if (!openTile) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }
  box.style.display = "";
  const c = curCourse();
  let html = "";
  if (openTile === "venue") {
    const venues = [...new Set(courses.map((x) => x.venue))];
    html = `<span class="tp-label">レース場を選択</span>` + venues.map((v) => chip(v, v === c?.venue, `venue:${v}`)).join("");
  } else if (openTile === "course") {
    const list = courses.filter((x) => x.venue === c?.venue);
    html =
      `<span class="tp-label">コースを選択</span>` +
      list
        .map((x) => chip(`${x.surface}${x.distanceM}m${x.variant ? `（${x.variant}）` : ""}`, x.sourceRow === sim.courseRow, `course:${x.sourceRow}`))
        .join("");
  } else if (openTile === "rotation") {
    html = `<span class="tp-label">コースの向きはコースDBから自動で決まります（変更できません）</span>`;
  } else if (openTile === "season") {
    html = ["春", "夏", "秋", "冬"].map((s) => chip(s, s === sim.season, `season:${s}`)).join("");
  } else if (openTile === "track") {
    html = Object.entries(TRACK_JP).map(([v, l]) => chip(l, v === sim.trackCondition, `track:${v}`)).join("");
  } else if (openTile === "weather") {
    html = ["晴れ", "曇り", "雨", "雪"].map((s) => chip(s, s === sim.weather, `weather:${s}`)).join("");
  } else if (openTile === "g1") {
    html = chip("OFF", !sim.g1, "g1:off") + chip("ON", sim.g1, "g1:on");
  } else if (openTile === "format") {
    html = Object.entries(FORMAT_JP).map(([v, l]) => chip(l, v === sim.format, `format:${v}`)).join("");
  } else if (openTile === "trials") {
    html =
      [10, 80, 100, 200, 500].map((n) => chip(`${n}回`, n === sim.trials, `trials:${n}`)).join("") +
      `<input type="number" id="trialsCustom" value="${sim.trials}" min="1" max="2000" style="width:90px"> <button class="chip" data-chip="trials:set">設定</button>`;
  }
  box.innerHTML = html;
}

$("tiles").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-tile]");
  if (!btn) return;
  openTile = openTile === btn.dataset.tile ? null : btn.dataset.tile;
  renderTiles();
  renderTilePicker();
});

$("tilePicker").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-chip]");
  if (!btn) return;
  const sep = btn.dataset.chip.indexOf(":");
  const kindVal = btn.dataset.chip.slice(0, sep);
  const value = btn.dataset.chip.slice(sep + 1);
  if (kindVal === "venue") {
    const first = courses.find((x) => x.venue === value);
    if (first) sim.courseRow = first.sourceRow;
  } else if (kindVal === "course") {
    sim.courseRow = Number(value);
  } else if (kindVal === "season") sim.season = value;
  else if (kindVal === "track") sim.trackCondition = value;
  else if (kindVal === "weather") sim.weather = value;
  else if (kindVal === "g1") sim.g1 = value === "on";
  else if (kindVal === "format") {
    sim.format = value;
    renderSlots();
  } else if (kindVal === "trials") {
    if (value === "set") {
      const v = Number($("trialsCustom")?.value);
      if (Number.isFinite(v) && v >= 1) sim.trials = Math.min(2000, Math.round(v));
    } else sim.trials = Number(value);
  }
  renderTiles();
  renderTilePicker();
});

// ---------------------------------------------------------------------------
// タブ1: 出走スロット
// ---------------------------------------------------------------------------
const FORMAT_RULES = {
  champions: { fieldSize: 9, maxTeams: 3, teamSize: 3 },
  loh: { fieldSize: 12, maxTeams: 2, teamSize: 3, mobs: true },
  free: { fieldSize: Infinity, maxTeams: 3, teamSize: Infinity },
};

function teamOfSlot(i) {
  return ["A", "B", "C"][Math.floor(i / 3)];
}

function slotInfo(s) {
  if (!s) return { main: "（未選択）", sub: "タップして選択", empty: true };
  if (s.kind === "preset") {
    const p = presets.find((x) => x.presetName === s.name);
    return { main: s.name, sub: p ? `${p.umaName} / ${p.style}` : "", empty: false };
  }
  const c = customs.find((x) => x.id === s.id);
  if (!c) return { main: "（削除された個体）", sub: "タップして選び直してください", empty: true };
  return {
    main: c.presetName,
    sub: `${c.umaName ?? ""} / ${c.style ?? ""}（カスタム）${c.freeNote ? ` / ${c.freeNote}` : ""}`,
    empty: false,
  };
}

function slotHtml(i) {
  const info = slotInfo(sim.slots[i]);
  const gate = sim.gates[i];
  const gateOpts = [
    ["random", "枠番: ランダム"],
    ["inner", "枠番: 内枠"],
    ["outer", "枠番: 外枠"],
  ]
    .map(([v, l]) => `<option value="${v}" ${gate === v ? "selected" : ""}>${l}</option>`)
    .join("");
  return (
    `<div class="slot"><span class="num-badge">${i + 1}</span>` +
    `<button class="slot-main ${info.empty ? "empty" : ""}" data-slot="${i}">${escapeHtml(info.main)}</button>` +
    `<div class="slot-sub">${escapeHtml(info.sub)}</div>` +
    `<select class="slot-gate" data-gate="${i}">${gateOpts}</select></div>`
  );
}

function countSelected() {
  return sim.slots.filter((s, i) => s && (sim.format !== "loh" || i < 6)).length;
}

function renderSlots() {
  const grid = $("slotGrid");
  const isLoh = sim.format === "loh";
  grid.className = isLoh ? "loh" : "";
  const teams = isLoh ? ["A", "B"] : ["A", "B", "C"];
  let html = "";
  teams.forEach((t, ti) => {
    html += `<div class="team-block"><div class="team-band">TEAM ${t}</div>`;
    for (let k = 0; k < 3; k++) html += slotHtml(ti * 3 + k);
    html += `</div>`;
  });
  if (isLoh) {
    const mobCount = Math.max(0, 12 - countSelected());
    html += `<div class="team-block"><div class="team-band" style="background:#666">モブ</div>`;
    for (let m = 0; m < mobCount; m++) {
      html += `<div class="mob-slot"><span class="num-badge">${7 + m}</span>モブ${m + 1}（脚質: ${escapeHtml($("mobStyleSel").value)}）</div>`;
    }
    html += `</div>`;
  }
  grid.innerHTML = html;
  $("mobSettings").style.display = isLoh ? "" : "none";
}

$("slotGrid").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-slot]");
  if (btn) openSlotModal(Number(btn.dataset.slot));
});
$("slotGrid").addEventListener("change", (ev) => {
  const sel = ev.target.closest("select[data-gate]");
  if (sel) sim.gates[Number(sel.dataset.gate)] = sel.value;
});
$("mobStyleSel").addEventListener("change", renderSlots);

// ---- プリセット選択窓 ----
// 要件A: カスタム登録個体は2階層（メンバー名カード → そのメンバーの個体一覧）
let modalSlot = null;
let modalMember = null; // null = メンバー一覧（初期表示）
function openSlotModal(i) {
  modalSlot = i;
  modalMember = null;
  refreshSharedCustoms(); // 開くたびに共有一覧を取り込む（5分キャッシュ内は即時）
  renderSlotModal();
  $("slotModal").style.display = "";
}
function renderSlotModal() {
  const i = modalSlot;
  const cur = sim.slots[i];
  const row = (data, label, sub, selected) =>
    `<button class="pick-row ${selected ? "selected" : ""}" data-pick="${escapeHtml(data)}">${escapeHtml(label)}${sub ? `<br><span class="note">${escapeHtml(sub)}</span>` : ""}</button>`;
  let html = "";
  if (modalMember == null) {
    $("slotModalTitle").textContent = `出走ウマ娘を選択（${i + 1}番の枠）`;
    html += row("clear", "（空にする）", "", !cur);
    html += `<h3>プリセット</h3>`;
    html += presets
      .map((p) => row(`preset:${p.presetName}`, p.presetName, `${p.umaName} / ${p.style}`, cur?.kind === "preset" && cur.name === p.presetName))
      .join("");
    html += `<h3>カスタム登録個体（メンバー別）</h3>`;
    if (sharedStatus === "error") {
      html += `<div class="note">共有個体を取得できませんでした（この端末の個体のみ表示しています）</div>`;
    }
    if (customs.length) {
      html += MEMBER_NAMES.map((m) => {
        const n = customs.filter((c) => c.registerName === m).length;
        return row(`member:${m}`, m, `登録 ${n}件`, false);
      }).join("");
    } else {
      html += `<div class="note">保存済みのカスタム個体はありません。下のボタンから管理・登録できます。</div>`;
    }
  } else {
    $("slotModalTitle").textContent = `${modalMember} の個体（${i + 1}番の枠）`;
    html += row("back", "← メンバー一覧へ戻る", "", false);
    const list = customs.filter((c) => c.registerName === modalMember);
    html += list.length
      ? list
          .map((c) =>
            row(
              `custom:${c.id}`,
              c.presetName,
              `${c.umaName ?? ""} / ${c.style ?? ""}${c.freeNote ? ` / ${c.freeNote}` : ""}${c.shared ? " / 共有" : ""}`,
              cur?.kind === "custom" && cur.id === c.id,
            ),
          )
          .join("")
      : `<div class="note">このメンバーの登録個体はまだありません。</div>`;
  }
  $("slotModalList").innerHTML = html;
}
function closeSlotModal() {
  modalSlot = null;
  modalMember = null;
  $("slotModal").style.display = "none";
}
$("slotModalList").addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-pick]");
  if (!btn || modalSlot == null) return;
  const data = btn.dataset.pick;
  if (data === "back") {
    modalMember = null;
    renderSlotModal();
    return;
  }
  if (data.startsWith("member:")) {
    modalMember = data.slice(7);
    renderSlotModal();
    return;
  }
  if (data === "clear") sim.slots[modalSlot] = null;
  else if (data.startsWith("preset:")) sim.slots[modalSlot] = { kind: "preset", name: data.slice(7) };
  else if (data.startsWith("custom:")) sim.slots[modalSlot] = { kind: "custom", id: data.slice(7) };
  closeSlotModal();
  renderSlots();
});
$("slotModalClose").addEventListener("click", closeSlotModal);
$("slotModal").addEventListener("click", (ev) => {
  if (ev.target === $("slotModal")) closeSlotModal();
});
$("slotModalManage").addEventListener("click", () => {
  closeSlotModal();
  showView("preset");
});

// ---------------------------------------------------------------------------
// タブ1: 実行と結果
// ---------------------------------------------------------------------------
function currentSettings() {
  return {
    trackCondition: sim.trackCondition,
    season: sim.season,
    weather: sim.weather,
    trials: Math.max(1, sim.trials || 1),
    seed: Number($("seedInput").value) || 0,
    g1: sim.g1,
  };
}

function selectedMembers() {
  const members = [];
  sim.slots.forEach((s, i) => {
    if (!s) return;
    if (sim.format === "loh" && i >= 6) return;
    const team = teamOfSlot(i);
    if (s.kind === "preset") {
      members.push({ preset: s.name, team, gate: sim.gates[i] });
    } else {
      const c = customs.find((x) => x.id === s.id);
      if (c) members.push({ custom: toPresetForm(c), team, gate: sim.gates[i] });
    }
  });
  return members;
}

function validateFormat(members) {
  const rules = FORMAT_RULES[sim.format] ?? FORMAT_RULES.free;
  if (members.length > rules.fieldSize) {
    return `このレース形式では出走は最大 ${rules.fieldSize} 頭までです（現在 ${members.length} 頭選択中）`;
  }
  if (rules.mobs && members.length > rules.teamSize * rules.maxTeams) {
    return `LoH では選択できるメンバーは最大 ${rules.teamSize * rules.maxTeams} 人までです`;
  }
  const counts = new Map();
  for (const m of members) if (m.team) counts.set(m.team, (counts.get(m.team) ?? 0) + 1);
  if (counts.size > rules.maxTeams) return `チームは最大 ${rules.maxTeams} グループまでです`;
  for (const [t, n] of counts) {
    if (n > rules.teamSize) return `チーム ${t} は最大 ${rules.teamSize} 人までです（現在 ${n} 人）`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 結果表示（新デザイン: チーム別カード＋番号ボタンでスキル発動表）
// ---------------------------------------------------------------------------
// スキルの表示順: カテゴリ順（本体固有 → 継承進化固有 → 継承固有 →
// 一般＋進化）× カテゴリ内はID順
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

// 不発率（要件D）: 分母は原因ごとの全区分合計（賢さセルは賢さ不発の
// 合計、条件セルは条件不発の合計）。その原因の不発が0件なら「—」
function failRatePctByCause(total, count) {
  if (!total) return "—";
  return ((count / total) * 100).toFixed(1) + "%";
}

// スキル発動表のコピー用TSV（要件F）: 表示中の1個体分。見出しは1行へ
// 平坦化し、数と率を別列に分ける（全15列。貢献度列はテスト版Bで追加）
const FAIL_RANK_GROUPS = [
  { label: "1着勝利", wis: "failRank1Wisdom", cond: "failRank1Condition" },
  { label: "2〜3着", wis: "failRank23Wisdom", cond: "failRank23Condition" },
  { label: "4着以下", wis: "failRank4PlusWisdom", cond: "failRank4PlusCondition" },
];
function skillTableTsv(r, trials) {
  const header = ["スキル名", "発動", "貢献度（バ身）"];
  for (const g of FAIL_RANK_GROUPS) {
    header.push(`${g.label}・賢さ・数`, `${g.label}・賢さ・率`, `${g.label}・条件・数`, `${g.label}・条件・率`);
  }
  const lines = [header.join("\t")];
  for (const sk of sortSkillsForDisplay(r.skills)) {
    const name = String(sk.name ?? "").replace(/\[[^\]]*\]/g, "").trim();
    if (sk.disabled === trials) {
      lines.push([name, `無効 ${sk.disabled}回`, ...new Array(13).fill("")].join("\t"));
      continue;
    }
    const total = totalContributionBodies(sk);
    const cells = [name, String(sk.activated + (sk.forceActivated ?? 0)), total == null ? "" : total.toFixed(2)];
    for (const g of FAIL_RANK_GROUPS) {
      cells.push(
        String(sk[g.wis] ?? 0),
        failRatePctByCause(sk.wisdomFail ?? 0, sk[g.wis] ?? 0),
        String(sk[g.cond] ?? 0),
        failRatePctByCause(sk.conditionFail ?? 0, sk[g.cond] ?? 0),
      );
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

// 着分布セルの背景色: 行の最大値を最も濃い赤、0は白、中間は比例
function rankCellColorRed(count, rowMax) {
  if (!count || !rowMax) return "#ffffff";
  const t = count / rowMax;
  const r = Math.round(255 - (255 - 184) * t);
  const g = Math.round(255 - (255 - 39) * t);
  const b = Math.round(255 - (255 - 32) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

// スキル名の表示: 16文字目から「…」で省略し、[general] 等の [] つき
// 内部情報は落とす（15文字までの緩和はテスト版で導入）
function skillDisplayName(s) {
  const name = String(s.name ?? "").replace(/\[[^\]]*\]/g, "").trim();
  return name.length > 15 ? `${name.slice(0, 15)}…` : name;
}

// スキルの総貢献度（バ身、試行平均）。積分型でないスキルは null
function totalContributionBodies(s) {
  return s?.contribution?.expectationBodies ?? null;
}
function totalContributionText(s) {
  const v = totalContributionBodies(s);
  return v == null ? "—" : v.toFixed(2);
}

// 詳細表示（番号ボタンで開く）の状態。開いている runner index と、
// 個体ごとの詳細状態 { winStart（秒）, sort（null | 'desc' | 'asc' |
// 'total'）, filterKey（グラフをそのスキルだけに絞る場合のスキル
// キー）, filterMode（フィルター表示の 'dist' | 'cum'）,
// cf（反実仮想の結果。skillKey → { status, pct, text } の Map。
// 詳細を開いている間は保持し、新しいシミュレーションで破棄する） }
let detailIdx = null;
const detailState = new Map();
// 計算中の反実仮想（worker は逐次処理のため同時には1件だけ）
let cfRunning = null; // { idx, skillKey } | null
function detailStateFor(idx, r) {
  if (!detailState.has(idx)) {
    detailState.set(idx, {
      winStart: 0,
      sort: null,
      filterKey: null,
      filterMode: "dist",
      maxStart: vtMaxWinStart(r.vtGraph),
      cf: new Map(),
    });
  }
  return detailState.get(idx);
}

// 結果サマリの行（名前・勝率/平均タイム・温存率/必要回復量・着分布帯）。
// 結果カードと詳細表示で共用する
function summaryLinesHtml(r, rankCols) {
  const st = r.staminaStats;
  const rowMax = Math.max(0, ...r.rankCounts);
  const cells = Array.from({ length: rankCols }, (_, i) => {
    const n = r.rankCounts[i] ?? 0;
    return `<div class="rc-cell" style="background:${rankCellColorRed(n, rowMax)}">${n}</div>`;
  }).join("");
  return (
    `<div><b>${escapeHtml(r.name)}</b></div>` +
    `<div>勝率：${(r.winRate * 100).toFixed(2)}% ｜ 平均タイム：${r.avgFinishTimeSec != null ? r.avgFinishTimeSec.toFixed(2) + "S" : "-"}</div>` +
    `<div>温存率：${st ? (st.staminaKeepRate * 100).toFixed(2) + "%" : "-"} ｜ 必要回復量：${st ? st.staminaKeepRecoveryPct.toFixed(2) + "%" : "-"}</div>` +
    `<div class="rc-rank-label">${escapeHtml(r.name)}の着分布（1〜${rankCols}位）</div>` +
    `<div class="rankband" style="grid-template-columns: repeat(${rankCols}, 1fr)">${cells}</div>`
  );
}

function renderResult(result) {
  lastResult = result;
  const area = $("resultArea");
  const rankCols = result.runners.length;
  // 表示順: TEAM A → B → C → チームなし（モブ等）。同グループ内は出走順
  const teamRank = (t) => (t === "A" ? 0 : t === "B" ? 1 : t === "C" ? 2 : 3);
  const ordered = result.runners
    .map((r, idx) => ({ r, idx }))
    .sort((a, b) => teamRank(a.r.team) - teamRank(b.r.team) || a.idx - b.idx);
  numByIndex = new Map(ordered.map((x, i) => [x.idx, i + 1]));

  let html = `<h2>発走結果（番号を押してスキル詳細表示）</h2>`;
  html += `<div class="note">結果（${result.trials}試行 / シード ${result.seed}）<br>未評価・未適用として記録された項目: ${result.unevaluated.length ? escapeHtml(result.unevaluated.join(", ")) : "なし"}</div>`;
  // 詳細表示の置き場所（番号ボタンで開閉し、ヘッダー下に sticky で固定される）
  html += `<div id="runnerDetail" class="runner-detail skill-panel" style="display:none"></div>`;
  let lastTeam = undefined;
  for (const { r, idx } of ordered) {
    const teamKey = r.team ?? "";
    if (teamKey !== lastTeam) {
      lastTeam = teamKey;
      const heading = r.team ? `TEAM ${r.team}` : sim.format === "loh" ? "モブ" : "出走メンバー";
      html += `<div class="team-band" ${r.team ? "" : 'style="background:#666"'}>${heading}</div>`;
    }
    const num = numByIndex.get(idx);
    html +=
      `<div class="runner-card"><div class="rc-flex">` +
      `<button class="rc-num" data-rcnum="${idx}" title="スキル発動表を開く">${num}</button>` +
      `<div class="rc-lines">${summaryLinesHtml(r, rankCols)}</div></div></div>`;
  }
  area.innerHTML = html;

  // リプレイの試行選択肢（四角番号表記）
  const keycap = (n) => String(n).split("").map((d) => `${d}⃣`).join("");
  $("replayTrialSel").innerHTML = result.trialRanks
    .map((ranks, t) => {
      const order = ranks.map((rank, idx) => ({ rank, idx })).sort((a, b) => a.rank - b.rank);
      const top = order.slice(0, 3).map((x) => keycap(numByIndex.get(x.idx)));
      return `<option value="${t}">第${t + 1}試行（1着：${top[0] ?? "-"} 2着：${top[1] ?? "-"} 3着：${top[2] ?? "-"}）</option>`;
    })
    .join("");
  $("replayField").style.display = "";
}

$("resultArea").addEventListener("click", async (ev) => {
  const copyBtn = ev.target.closest("button[data-copy-table]");
  if (copyBtn) {
    const idx = Number(copyBtn.dataset.copyTable);
    const r = lastResult?.runners[idx];
    const status = $(`copyStatus-${idx}`);
    if (r) {
      const ok = await copyTextToClipboard(skillTableTsv(r, lastResult.trials));
      if (status) status.textContent = ok ? "コピーしました" : "コピーに失敗しました";
    }
    return;
  }
  // 反実仮想ボタン: 名前セルの中にあるため、名前セルの判定より先に処理する
  const cfBtn = ev.target.closest("button[data-cf]");
  if (cfBtn && cfBtn.closest("#runnerDetail")) {
    startCounterfactual(Number(cfBtn.dataset.cf), cfBtn.dataset.skillkey);
    return;
  }
  // スキル名タップ: グラフをそのスキルの発動分布だけに絞る。
  // 同じスキル名を再タップすると通常の vt 表示へ戻る
  const nameCell = ev.target.closest("td.name");
  if (nameCell && nameCell.closest("#runnerDetail")) {
    const tr = nameCell.closest("tr[data-skillkey]");
    const st = detailIdx != null ? detailState.get(detailIdx) : null;
    if (tr && st && detailIdx != null) {
      const key = tr.dataset.skillkey;
      const next = st.filterKey === key ? null : key;
      // フィルター対象が変わったら表示モードは分布へ戻す
      if (next !== st.filterKey) st.filterMode = "dist";
      st.filterKey = next;
      renderDetailTable(detailIdx);
      updateDetailLegend(detailIdx);
      updateDetailFilterUi(detailIdx);
      drawDetailGraph(detailIdx);
    }
    return;
  }
  // フィルター表示のモード切替（分布／累積）
  const fmodeBtn = ev.target.closest("button[data-fmode]");
  if (fmodeBtn) {
    const idx = Number(fmodeBtn.dataset.runner);
    const st = detailState.get(idx);
    if (st && detailIdx === idx && st.filterKey) {
      st.filterMode = fmodeBtn.dataset.fmode;
      updateDetailFilterUi(idx);
      drawDetailGraph(idx);
    }
    return;
  }
  const sortBtn = ev.target.closest("button[data-sort]");
  if (sortBtn) {
    const idx = Number(sortBtn.dataset.runner);
    const st = detailState.get(idx);
    if (st && detailIdx === idx) {
      st.sort = sortBtn.dataset.sort;
      renderDetailTable(idx);
      updateSortButtons(idx);
    }
    return;
  }
  const btn = ev.target.closest("button[data-rcnum]");
  if (btn) {
    const idx = Number(btn.dataset.rcnum);
    if (detailIdx === idx) {
      // 同じ番号をもう一度押すと詳細を閉じて固定も解除する
      closeDetail();
    } else {
      // 別の番号を押すと詳細の中身をそのウマ娘へ切り替える
      detailIdx = idx;
      document
        .querySelectorAll(".rc-num")
        .forEach((b) => b.classList.toggle("open", Number(b.dataset.rcnum) === idx));
      const detail = $("runnerDetail");
      detail.style.display = "";
      renderDetail(idx);
      detail.scrollIntoView({ block: "start" });
      window.scrollBy(0, -56);
    }
    return;
  }
});

$("resultArea").addEventListener("input", (ev) => {
  const slider = ev.target.closest("input[data-vt-slider]");
  if (!slider) return;
  const idx = Number(slider.dataset.vtSlider);
  const st = detailState.get(idx);
  if (!st || detailIdx !== idx) return;
  st.winStart = Number(slider.value);
  const label = $(`vtWinLabel-${idx}`);
  if (label) label.textContent = winLabel(st.winStart);
  drawDetailGraph(idx);
  // 窓内貢献度の並び替えが有効なときは、窓の移動に合わせて表の
  // 行順も更新する（総貢献度順は窓に依存しないため対象外）
  if (st.sort === "desc" || st.sort === "asc") renderDetailTable(idx);
});

// 反実仮想（テスト版）: 対象スキルだけを外し、最後のシミュレーションと
// 同一のレース設定・試行回数・シードで worker に再計算させる。
// 結果は詳細状態に保持し、別のスキルを計算しても消えない
function startCounterfactual(idx, skillKey) {
  if (!lastRun || !lastResult || cfRunning) return;
  const st = detailState.get(idx);
  if (!st || detailIdx !== idx) return;
  st.cf.set(skillKey, { status: "running", pct: 0 });
  cfRunning = { idx, skillKey };
  worker.postMessage({
    type: "counterfactual",
    ...lastRun,
    runnerIndex: idx,
    skillKey,
  });
  renderDetailTable(idx);
}

// 詳細を閉じる（sticky の固定も解除される）
function closeDetail() {
  detailIdx = null;
  const detail = $("runnerDetail");
  if (detail) {
    detail.style.display = "none";
    detail.innerHTML = "";
  }
  document.querySelectorAll(".rc-num").forEach((b) => b.classList.remove("open"));
}

// スライダー窓の最小限の表記（例: 42.0〜43.0s）
function winLabel(winStart) {
  return `${winStart.toFixed(1)}〜${(winStart + 1).toFixed(1)}s`;
}

// vtグラフの凡例。通常は着順区分（件数つき）、スキルフィルター中は
// 対象スキル名だけを出す（フィルター中と分かる最小限の手がかり）
function vtLegendHtml(idx, r) {
  const st = detailState.get(idx);
  const sk = st?.filterKey ? r.skills.find((s) => s.key === st.filterKey) : null;
  if (sk) {
    return `<span class="vt-legend-item"><span class="sw" style="background:#28A959"></span>${escapeHtml(skillDisplayName(sk))}</span>`;
  }
  return VT_CLASSES.map(
    (c) =>
      `<span class="vt-legend-item"><span class="sw" style="background:${c.color}"></span>${c.label}（${r.vtGraph.counts[c.key] ?? 0}）</span>`,
  ).join("");
}

function updateDetailLegend(idx) {
  const legend = $(`vtLegend-${idx}`);
  const r = lastResult?.runners[idx];
  if (legend && r?.vtGraph) legend.innerHTML = vtLegendHtml(idx, r);
}

// 詳細表示の中身（サマリ → vtグラフ → スライダー → 並び替えボタン →
// スキル表）を描く。スキル表の行部分は renderDetailTable が描き直す
function renderDetail(idx) {
  const detail = $("runnerDetail");
  const r = lastResult.runners[idx];
  if (!detail || !r) return;
  const st = detailStateFor(idx, r);
  const rankCols = lastResult.runners.length;
  const num = numByIndex.get(idx);

  let html = "";
  // ---- 結果サマリ ----
  // 詳細上部の番号は開いている間の選択状態（赤塗り＋白抜き）で表示し、
  // タップすると結果カード側の番号ボタンと同じく詳細を閉じる
  html +=
    `<div class="rc-flex">` +
    `<button class="rc-num detail-badge open" data-rcnum="${idx}" title="詳細を閉じる">${num}</button>` +
    `<div class="rc-lines">${summaryLinesHtml(r, rankCols)}</div></div>`;
  // ---- vtグラフ（説明文は省き、凡例のみ） ----
  if (r.vtGraph) {
    html +=
      `<div class="graph-legend vt-legend" id="vtLegend-${idx}">${vtLegendHtml(idx, r)}</div>` +
      // フィルター中だけ出す分布／累積の切替（テスト版C）
      `<div class="vt-fmode-row" id="vtFmode-${idx}" style="display:none">` +
      `<button class="small" data-fmode="dist" data-runner="${idx}">分布</button>` +
      `<button class="small" data-fmode="cum" data-runner="${idx}">累積</button>` +
      `</div>` +
      `<div class="graph-wrap"><canvas data-vt-canvas="${idx}"></canvas></div>` +
      `<div class="vt-slider-row">` +
      `<input type="range" data-vt-slider="${idx}" min="0" max="${st.maxStart}" step="0.5" value="${st.winStart}">` +
      `<span class="vt-win-label" id="vtWinLabel-${idx}">${winLabel(st.winStart)}</span>` +
      `</div>` +
      `<div class="detail-sort-row">` +
      `<button class="small" data-sort="desc" data-runner="${idx}">区間貢献度が高い順</button>` +
      `<button class="small" data-sort="asc" data-runner="${idx}">区間貢献度が低い順</button>` +
      `<button class="small" data-sort="total" data-runner="${idx}">総貢献度が高い順</button>` +
      `</div>`;
  }
  // ---- スキル発動表 ----
  html +=
    `<div id="detailTable-${idx}"></div>` +
    `<div class="note">「貢献度」は試行平均の総貢献度（バ身）で、対象外のスキルは「—」です。貢献度は目安で、終盤スキルは額面より小さく、中盤スキルは額面以上に効く傾向があります。各セルは上段が不発数、下段が不発率です。率は原因ごとの不発合計（賢さ不発／条件不発）を分母とするため、原因ごとに3区分の合計が100%になります。その原因の不発が0件の場合は「—」と表示します。</div>`;
  detail.innerHTML = html;
  renderDetailTable(idx);
  updateSortButtons(idx);
  updateDetailFilterUi(idx);
  drawDetailGraph(idx);
}

// フィルター表示の切替UI（分布／累積）の表示と有効状態をそろえる
function updateDetailFilterUi(idx) {
  const row = $(`vtFmode-${idx}`);
  const st = detailState.get(idx);
  if (!row || !st) return;
  row.style.display = st.filterKey ? "" : "none";
  row
    .querySelectorAll("button[data-fmode]")
    .forEach((b) => b.classList.toggle("active", st.filterMode === b.dataset.fmode));
}

// 詳細で表示するスキルの並び。既定は従来順（カテゴリ・ID順）。
// 並び替えが有効なときは、スライダー窓内で貢献度 > 0 のスキルを
// 窓内貢献度（試行平均 m）の順に前へ出し、対象外のスキルは
// 従来順のまま後ろに置く
function sortedDetailSkills(idx, r) {
  const base = sortSkillsForDisplay(r.skills);
  const st = detailState.get(idx);
  if (!st?.sort) return base;
  // 総貢献度順（テスト版B）: 貢献度のあるスキルを総貢献度（バ身）の
  // 高い順に前へ出し、対象外（貢献度なし）は従来順のまま後ろに置く
  if (st.sort === "total") {
    const withTotal = base.map((s, i) => ({ s, i, v: totalContributionBodies(s) }));
    const valued = withTotal.filter((x) => x.v != null);
    const rest = withTotal.filter((x) => x.v == null);
    valued.sort((a, b) => b.v - a.v || a.i - b.i);
    return [...valued, ...rest].map((x) => x.s);
  }
  const trials = lastResult.trials;
  const withWin = base.map((s, i) => ({
    s,
    i,
    w: windowContributionM(s, trials, st.winStart),
  }));
  const active = withWin.filter((x) => x.w != null && x.w > 0);
  const rest = withWin.filter((x) => !(x.w != null && x.w > 0));
  active.sort((a, b) => (st.sort === "desc" ? b.w - a.w : a.w - b.w) || a.i - b.i);
  return [...active, ...rest].map((x) => x.s);
}

// スキル表を描く。見出しは固定の別表、本体だけがスクロールする
// （列幅は colgroup で両表をそろえる）
function renderDetailTable(idx) {
  const wrap = $(`detailTable-${idx}`);
  const r = lastResult?.runners[idx];
  if (!wrap || !r) return;
  const skills = sortedDetailSkills(idx, r);
  // 要件D: 3段カテゴリ（大=スキル不発数／率、中=1着勝利/2〜3着/4着以下、
  // 小=賢さ/条件）。各セルは上段=不発数・下段=不発率の2行表示。
  // 要件E: 中カテゴリ列にグラフ線色の薄色を敷く（CSSクラス fail-r*）。
  const failCell = (cls, total, count) =>
    `<td class="${cls}"><div class="fr-num">${count}</div><div class="fr-rate">${failRatePctByCause(total, count)}</div></td>`;
  const filterKey = detailState.get(idx)?.filterKey ?? null;
  const cfMap = detailState.get(idx)?.cf ?? new Map();
  // 反実仮想ボタン（テスト版）: 全スキルに付け、名前セルの下に置く。
  // 計算中はそのボタンに進捗を出し、他のボタンは押せなくする
  const cfBtnHtml = (s) => {
    const entry = cfMap.get(s.key);
    const label =
      entry?.status === "running" ? `計算中… ${entry.pct ?? 0}%` : "反実仮想";
    return (
      `<div class="cf-btn-row"><button class="small cf-btn" data-cf="${idx}" data-skillkey="${escapeHtml(s.key)}" ` +
      `title="このスキルを外して再計算"${cfRunning ? " disabled" : ""}>${label}</button></div>`
    );
  };
  // 反実仮想の結果行（データ行の直下に全幅で差し込む）
  const cfRowHtml = (s) => {
    const entry = cfMap.get(s.key);
    if (!entry || entry.status === "running") return "";
    if (entry.status === "error") {
      return `<tr class="cf-row"><td colspan="9">反実仮想の計算に失敗しました</td></tr>`;
    }
    return `<tr class="cf-row"><td colspan="9">反実仮想：${escapeHtml(entry.text)}</td></tr>`;
  };
  const lines = skills
    .map((s) => {
      const row =
        s.disabled === lastResult.trials
          ? `<tr class="skill-row${s.key === filterKey ? " selected" : ""}" data-skillkey="${escapeHtml(s.key)}"><td class="name"><span class="skill-name-text">${escapeHtml(skillDisplayName(s))}</span>${cfBtnHtml(s)}</td><td colspan="8">無効 ${s.disabled}回</td></tr>`
          : `<tr class="skill-row${s.key === filterKey ? " selected" : ""}" data-skillkey="${escapeHtml(s.key)}">` +
            `<td class="name"><span class="skill-name-text">${escapeHtml(skillDisplayName(s))}</span>${cfBtnHtml(s)}</td>` +
            `<td>${s.activated + (s.forceActivated ?? 0)}</td>` +
            `<td>${totalContributionText(s)}</td>` +
            failCell("fail-r1", s.wisdomFail ?? 0, s.failRank1Wisdom ?? 0) +
            failCell("fail-r1", s.conditionFail ?? 0, s.failRank1Condition ?? 0) +
            failCell("fail-r23", s.wisdomFail ?? 0, s.failRank23Wisdom ?? 0) +
            failCell("fail-r23", s.conditionFail ?? 0, s.failRank23Condition ?? 0) +
            failCell("fail-r4", s.wisdomFail ?? 0, s.failRank4PlusWisdom ?? 0) +
            failCell("fail-r4", s.conditionFail ?? 0, s.failRank4PlusCondition ?? 0) +
            `</tr>`;
      return row + cfRowHtml(s);
    })
    .join("");
  const cols = `<colgroup><col style="width:22%"><col style="width:8%"><col style="width:10%"><col span="6" style="width:10%"></colgroup>`;
  // 並び替えやフィルター切替で描き直しても、本体スクロールの位置は保つ
  const prevScroll = wrap.querySelector(".skill-table-wrap")?.scrollTop ?? 0;
  wrap.innerHTML =
    `<table class="skill-table-head">${cols}<tr><th class="name" rowspan="3">スキル名</th><th rowspan="3">発動</th><th rowspan="3">貢献度</th>` +
    `<th colspan="6">スキル不発数／率</th></tr>` +
    `<tr><th class="fail-r1" colspan="2">1着勝利</th><th class="fail-r23" colspan="2">2〜3着</th><th class="fail-r4" colspan="2">4着以下</th></tr>` +
    `<tr><th class="fail-r1">賢さ</th><th class="fail-r1">条件</th><th class="fail-r23">賢さ</th><th class="fail-r23">条件</th><th class="fail-r4">賢さ</th><th class="fail-r4">条件</th></tr></table>` +
    `<div class="skill-table-wrap"><table>${cols}${lines}</table></div>`;
  const scroller = wrap.querySelector(".skill-table-wrap");
  if (scroller) scroller.scrollTop = prevScroll;
}

// 並び替えボタンの有効状態（押された側を反転表示にする）
function updateSortButtons(idx) {
  const st = detailState.get(idx);
  document
    .querySelectorAll(`button[data-sort][data-runner="${idx}"]`)
    .forEach((b) => b.classList.toggle("active", st?.sort === b.dataset.sort));
}

function drawDetailGraph(idx) {
  const detail = $("runnerDetail");
  if (!detail || !lastResult || detailIdx !== idx) return;
  const st = detailState.get(idx);
  const canvas = detail.querySelector(`canvas[data-vt-canvas="${idx}"]`);
  if (!st || !canvas) return;
  const r = lastResult.runners[idx];
  if (!r.vtGraph) return;
  // スキルフィルター中は、そのスキルの時間ビン別貢献度だけを描く
  // （分布／累積は filterMode で切り替える。テスト版C）
  const sk = st.filterKey ? r.skills.find((s) => s.key === st.filterKey) : null;
  const data = sk
    ? buildSkillTimeSeries(sk, lastResult.trials, vtDurationSec(r.vtGraph), st.filterMode ?? "dist")
    : buildVtSeries(r.vtGraph);
  if (data) drawVtGraph(canvas, data, { winStart: st.winStart });
}

// ---------------------------------------------------------------------------
// worker とのやり取り
// ---------------------------------------------------------------------------
worker.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === "ready") {
    $("simVersion").textContent = msg.simVersion;
    courses = msg.courses;
    presets = msg.presets;
    catalog = msg.catalog;
    candidatesCache = null;
    // 既定値: 東京・芝2400m、全プリセットを順にスロットへ
    const tokyo2400 = courses.find((c) => c.venue === "東京" && c.surface === "芝" && c.distanceM === 2400);
    sim.courseRow = (tokyo2400 ?? courses[0])?.sourceRow ?? null;
    presets.forEach((p, i) => {
      if (i < 9) sim.slots[i] = { kind: "preset", name: p.presetName };
    });
    $("edBaseUma").innerHTML = catalog.umas
      .map((u) => `<option value="${u.id}">${escapeHtml(u.umaName)}</option>`)
      .join("");
    renderTiles();
    renderTilePicker();
    renderSlots();
    renderCustoms();
    refreshSharedCustoms(); // 起動時に共有一覧を取り込む（失敗しても継続）
    initTab2({
      courses,
      isActive: () => currentView === "tab2",
      onRegisterSim: (custom) => {
        custom.presetName = uniqueCustomName(custom.presetName);
        const saved = { id: newId(), ...custom };
        customs.push(saved);
        saveCustoms();
        renderCustoms();
        pushSharedUpsert(saved, $("t2RegisterStatus")); // 共有へも反映（失敗時はタブ2の状態欄へ小さく表示）
        // 最初の空き枠へセットする（LoH では6枠目まで）
        const limit = sim.format === "loh" ? 6 : 9;
        const free = sim.slots.findIndex((s, i) => !s && i < limit);
        if (free >= 0) sim.slots[free] = { kind: "custom", id: saved.id };
        renderSlots();
        return saved.presetName;
      },
      onFactorRegistered: () => renderFactorList(),
    });
    $("runBtn").disabled = false;
    $("status").textContent = "";
    // 要件H: デフォルトで開くタブはタブ2。セーブURLで開いた場合は
    // そのタブの復元を優先する
    applyPendingSave().then((applied) => {
      if (!applied) showView("tab2");
    });
    return;
  }
  if (msg.type === "progress") {
    $("runBtnLabel").textContent = `出走中…… ${msg.pct}%`;
    return;
  }
  if (msg.type === "cfProgress") {
    // 反実仮想の進捗は、計算中ボタンのラベルだけを書き換える
    if (cfRunning?.idx === msg.runnerIndex && cfRunning?.skillKey === msg.skillKey) {
      const st = detailState.get(msg.runnerIndex);
      const entry = st?.cf.get(msg.skillKey);
      if (entry?.status === "running") {
        entry.pct = msg.pct;
        const btn = [...document.querySelectorAll("#runnerDetail button[data-cf]")].find(
          (b) =>
            Number(b.dataset.cf) === msg.runnerIndex && b.dataset.skillkey === msg.skillKey,
        );
        if (btn) btn.textContent = `計算中… ${msg.pct}%`;
      }
    }
    return;
  }
  if (msg.type === "cfResult") {
    const st = detailState.get(msg.runnerIndex);
    const base = lastResult?.runners[msg.runnerIndex];
    if (cfRunning?.idx === msg.runnerIndex && cfRunning?.skillKey === msg.skillKey) {
      cfRunning = null;
    }
    if (st && base) {
      const diff = computeCfDiff(base, msg.without);
      st.cf.set(msg.skillKey, { status: "done", diff, text: formatCfDiff(diff) });
      if (detailIdx === msg.runnerIndex) renderDetailTable(msg.runnerIndex);
    }
    return;
  }
  if (msg.type === "result") {
    $("runBtn").disabled = false;
    $("runBtnLabel").textContent = "この設定で発走！";
    $("status").textContent = "完了";
    detailState.clear();
    detailIdx = null;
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
    // 反実仮想の計算中に出たエラーは、そのスキルの結果として扱う
    if (cfRunning) {
      const { idx, skillKey } = cfRunning;
      cfRunning = null;
      const st = detailState.get(idx);
      if (st) {
        st.cf.set(skillKey, { status: "error" });
        if (detailIdx === idx) renderDetailTable(idx);
      }
      return;
    }
    $("runBtn").disabled = false;
    $("runBtnLabel").textContent = "この設定で発走！";
    $("replayBtn").disabled = false;
    $("status").innerHTML = `<span class="error">エラー: ${escapeHtml(msg.message)}</span>`;
  }
};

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
    courseSourceRow: sim.courseRow,
    members,
    format: { kind: sim.format, mobStyle: $("mobStyleSel").value },
  };
  lastDistanceM = curCourse()?.distanceM ?? 2400;
  $("runBtn").disabled = true;
  $("runBtnLabel").textContent = "出走中…… 0%";
  $("status").textContent = "";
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
  setTimeout(() => {
    $("replayBtn").disabled = false;
  }, 3000);
});

// ---------------------------------------------------------------------------
// ビュー切り替え（4タブ＋プリセット登録ビュー）
// ---------------------------------------------------------------------------
const VIEW_TITLES = {
  sim: "レース／シミュ",
  tab2: "育成設計／サポート",
  tab3: "因子設計／サマリ",
  preset: "ウマ娘プリセット登録",
};
let currentView = "sim";
let tab2Activated = false;

function showView(v) {
  currentView = v;
  $("viewSim").style.display = v === "sim" ? "" : "none";
  $("viewTab2").style.display = v === "tab2" ? "" : "none";
  $("viewTab3").style.display = v === "tab3" ? "" : "none";
  $("viewPreset").style.display = v === "preset" ? "" : "none";
  document.querySelectorAll("#tabFooter button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === v);
  });
  $("headerTabName").textContent = VIEW_TITLES[v] ?? "";
  if (v === "tab2") {
    if (!tab2Activated) {
      tab2Activated = true;
      activateTab2().catch((e) => {
        $("t2Root").innerHTML = `<span class="error">タブ2用データの読み込みに失敗しました: ${escapeHtml(e.message)}</span>`;
      });
    }
    refreshTab2Bar();
  } else {
    $("t2SpBar").style.display = "none";
  }
  if (v === "tab3") renderFactorList();
  if (v === "preset") refreshSharedCustoms();
  window.scrollTo({ top: 0 });
}

document.querySelectorAll("#tabFooter button").forEach((b) => {
  b.addEventListener("click", () => showView(b.dataset.tab));
});
$("backToSimBtn").addEventListener("click", () => showView("sim"));

// タブ3: 因子設計に登録された設計の一覧（タブ3本体は準備中）
function renderFactorList() {
  const box = $("factorList");
  if (!box) return;
  let arr = [];
  try {
    arr = JSON.parse(localStorage.getItem("vamosmeFactorDesignsV1") ?? "[]");
    if (!Array.isArray(arr)) arr = [];
  } catch {
    arr = [];
  }
  if (!arr.length) {
    box.innerHTML = `<div class="note">登録された設計はまだありません。</div>`;
    return;
  }
  box.innerHTML = arr
    .map(
      (d, i) =>
        `<div class="customRow"><strong>${escapeHtml(d.name)}</strong>（${escapeHtml(d.umaName)} / ${escapeHtml(d.style)} / スキル${(d.skills ?? []).length}件） ` +
        `<button class="small" data-factor-del="${i}">削除</button></div>`,
    )
    .join("");
}
$("factorList")?.addEventListener("click", (ev) => {
  const btn = ev.target.closest("button[data-factor-del]");
  if (!btn) return;
  let arr = [];
  try {
    arr = JSON.parse(localStorage.getItem("vamosmeFactorDesignsV1") ?? "[]");
  } catch {
    arr = [];
  }
  arr.splice(Number(btn.dataset.factorDel), 1);
  localStorage.setItem("vamosmeFactorDesignsV1", JSON.stringify(arr));
  renderFactorList();
});

// ---------------------------------------------------------------------------
// セーブ（URL化）: 今開いているタブだけを1本のURLにまとめる
// ---------------------------------------------------------------------------
function simSaveData() {
  return {
    v: 1,
    tab: "sim",
    state: {
      courseRow: sim.courseRow,
      trackCondition: sim.trackCondition,
      season: sim.season,
      weather: sim.weather,
      g1: sim.g1,
      format: sim.format,
      trials: sim.trials,
      seed: Number($("seedInput").value) || 0,
      mobStyle: $("mobStyleSel").value,
      gates: sim.gates,
      slots: sim.slots.map((s) => {
        if (!s) return null;
        if (s.kind === "preset") return { k: "p", name: s.name };
        const c = customs.find((x) => x.id === s.id);
        return c ? { k: "c", custom: toPresetForm(c) } : null;
      }),
    },
  };
}

function applySimSaveData(data) {
  const st = data?.state ?? {};
  sim.courseRow = st.courseRow ?? sim.courseRow;
  sim.trackCondition = st.trackCondition ?? sim.trackCondition;
  sim.season = st.season ?? sim.season;
  sim.weather = st.weather ?? sim.weather;
  sim.g1 = !!st.g1;
  sim.format = st.format ?? sim.format;
  sim.trials = st.trials ?? sim.trials;
  if (st.seed != null) $("seedInput").value = st.seed;
  if (st.mobStyle) $("mobStyleSel").value = st.mobStyle;
  if (Array.isArray(st.gates)) sim.gates = st.gates.slice(0, 9);
  if (Array.isArray(st.slots)) {
    sim.slots = st.slots.slice(0, 9).map((s) => {
      if (!s) return null;
      if (s.k === "p") return { kind: "preset", name: s.name };
      if (s.k === "c" && s.custom) {
        // 同名のカスタムがあれば再利用し、無ければ取り込む
        const ex = customs.find((x) => x.presetName === s.custom.presetName);
        if (ex) return { kind: "custom", id: ex.id };
        const c = { id: newId(), ...normalizeImported(s.custom) };
        c.presetName = uniqueCustomName(c.presetName);
        customs.push(c);
        return { kind: "custom", id: c.id };
      }
      return null;
    });
    while (sim.slots.length < 9) sim.slots.push(null);
    saveCustoms();
    renderCustoms();
  }
  renderTiles();
  renderTilePicker();
  renderSlots();
}

let pendingSave = null;
async function applyPendingSave() {
  const raw = saveUrlFromHash();
  if (!raw) return false;
  try {
    pendingSave = await decodeSave(raw);
  } catch {
    pendingSave = null;
  }
  if (!pendingSave) return false;
  const data = pendingSave;
  pendingSave = null;
  if (data.tab === "sim") {
    applySimSaveData(data);
    showView("sim");
  } else if (data.tab === "tab2") {
    showView("tab2");
    await applyTab2SaveData(data);
  } else if (data.tab === "preset" && Array.isArray(data.customs)) {
    for (const c of data.customs) {
      const norm = normalizeImported(c);
      if (!customs.some((x) => x.presetName === norm.presetName)) {
        customs.push({ id: newId(), ...norm });
      }
    }
    saveCustoms();
    renderCustoms();
    showView("preset");
  }
  $("saveStatus").textContent = "セーブURLの内容を読み込みました";
  return true;
}

$("saveBtn").addEventListener("click", async () => {
  let payload = null;
  if (currentView === "sim") payload = simSaveData();
  else if (currentView === "tab2") payload = getTab2SaveData();
  else if (currentView === "preset") {
    payload = { v: 1, tab: "preset", customs: customs.map((c) => toPresetForm(c)) };
  }
  if (!payload) {
    $("saveStatus").textContent = "このタブにはセーブする内容がまだありません";
    return;
  }
  const url = await buildSaveUrl(payload);
  history.replaceState(null, "", url);
  const ok = await copyTextToClipboard(url);
  $("saveStatus").textContent = ok
    ? `セーブURLをコピーしました（${url.length}文字）。このURLを開くと、今のタブの内容が復元されます`
    : `セーブURLをアドレスバーに反映しました（${url.length}文字）。アドレスバーのURLをコピーしてください`;
});

// ---------------------------------------------------------------------------
// カスタム個体の一覧（プリセット登録ビュー）
// ---------------------------------------------------------------------------
let customMemberFilter = "全て";
function renderCustoms() {
  const sharedNote = $("sharedNote");
  if (sharedNote) {
    if (sharedStatus === "error") {
      sharedNote.textContent = "共有個体を取得できませんでした（この端末に保存された個体のみ表示しています）";
    } else if (sharedStatus === "ok") {
      const n = customs.filter((c) => c.shared).length;
      sharedNote.textContent = n
        ? `共有個体 ${n}件 を表示しています（保存・削除は全員の共有にも反映されます）`
        : "共有個体はまだ登録されていません（保存した個体は自動で共有されます）";
    } else {
      sharedNote.textContent = "";
    }
  }
  const filterArea = $("customFilterArea");
  if (filterArea) {
    filterArea.innerHTML =
      `<label style="font-size:14px">登録名で絞り込み <select id="customMemberFilter">` +
      ["全て", ...MEMBER_NAMES]
        .map((m) => `<option value="${escapeHtml(m)}" ${customMemberFilter === m ? "selected" : ""}>${escapeHtml(m)}</option>`)
        .join("") +
      `</select></label>`;
    $("customMemberFilter").addEventListener("change", (e) => {
      customMemberFilter = e.target.value;
      renderCustoms();
    });
  }
  const list = $("customList");
  const shown = customs.filter((c) => customMemberFilter === "全て" || c.registerName === customMemberFilter);
  if (customs.length === 0) {
    list.innerHTML = `<span class="note">保存済みのカスタム個体はありません。「新規作成」から作れます。</span>`;
  } else if (shown.length === 0) {
    list.innerHTML = `<span class="note">この登録名の個体はまだありません。</span>`;
  } else {
    list.innerHTML = shown
      .map((c) => {
        const nSkills =
          (c.mainUnique ? 1 : 0) +
          (c.inheritedEvolvedUniques?.length ?? 0) +
          (c.inheritedUniques?.length ?? 0) +
          (c.skills?.length ?? 0);
        return (
          `<div class="customRow"><strong>${escapeHtml(c.presetName)}</strong>${c.shared ? ' <span class="shared-badge">共有</span>' : ""}` +
          `（${escapeHtml(c.registerName ?? "※サ外")} / ${escapeHtml(c.umaName ?? "")} / ${escapeHtml(c.style ?? "")} / スキル${nSkills}件） ` +
          `<button class="small" data-act="edit" data-id="${c.id}">編集</button> ` +
          `<button class="small" data-act="copy" data-id="${c.id}">複製</button> ` +
          `<button class="small" data-act="delete" data-id="${c.id}">削除</button>` +
          (c.freeNote ? `<div class="note">${escapeHtml(c.freeNote)}</div>` : "") +
          `</div>`
        );
      })
      .join("");
  }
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
  $("edRegName").value = custom?.registerName ?? "※サ外";
  $("edFreeNote").value = custom?.freeNote ?? "";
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
  const freeNote = $("edFreeNote").value.trim();
  if (!freeNote) throw new Error("自由記述を入力してください（必須項目です）");
  const num = (id, label) => {
    const v = Number($(id).value);
    if (!Number.isFinite(v) || v <= 0) throw new Error(`${label}には正の数値を入力してください`);
    return Math.round(v);
  };
  return {
    presetName: name,
    registerName: $("edRegName").value,
    freeNote,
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
    registerName: MEMBER_NAMES.includes(c.registerName) ? c.registerName : "※サ外",
    freeNote: c.freeNote ?? "",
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
    renderSlots();
  }
  if (act === "delete") {
    if (!confirm(`カスタム個体「${c.presetName}」を削除しますか？`)) return;
    const wasShared = !!c.shared;
    customs = customs.filter((x) => x.id !== c.id);
    if (editingId === c.id) closeEditor();
    saveCustoms();
    renderCustoms();
    renderSlots();
    // 共有済みの個体は共有側からも削除する（ローカルのみの個体は送らない）
    if (wasShared) {
      deleteSharedCustom(c.id).then((r) => {
        if (!r.ok) {
          $("customStatus").textContent = `「${c.presetName}」をこの端末から削除しました（共有への反映に失敗しました）`;
        }
      });
    }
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
    let savedObj = null;
    if (editingId) {
      const idx = customs.findIndex((c) => c.id === editingId);
      if (idx < 0) throw new Error("編集対象の個体が見つかりません");
      const clash = customs.some((c) => c.id !== editingId && c.presetName === data.presetName);
      if (clash) data.presetName = uniqueCustomName(data.presetName);
      customs[idx] = { id: editingId, ...data };
      savedObj = customs[idx];
    } else {
      data.presetName = uniqueCustomName(data.presetName);
      savedObj = { id: newId(), ...data };
      customs.push(savedObj);
    }
    saveCustoms();
    renderCustoms();
    renderSlots();
    closeEditor();
    $("customStatus").textContent = `「${data.presetName}」を保存しました`;
    pushSharedUpsert(savedObj, $("customStatus")); // 共有へも反映（失敗時は状態欄へ小さく表示）
  } catch (e) {
    $("editorError").textContent = e.message;
  }
});
$("cancelEditBtn").addEventListener("click", closeEditor);

$("exportAllBtn")?.addEventListener("click", () => {
  if (customs.length === 0) {
    $("ioStatus").textContent = "保存済みのカスタム個体がありません";
    return;
  }
  $("ioText").value = exportText(customs);
  $("ioStatus").textContent = `${customs.length}件を書き出しました`;
});

$("importBtn")?.addEventListener("click", () => {
  try {
    const arr = parseImport($("ioText").value);
    if (arr.length === 0) throw new Error("読み込める個体がありませんでした");
    for (const c of arr) {
      c.presetName = uniqueCustomName(c.presetName);
      customs.push({ id: newId(), ...c });
    }
    saveCustoms();
    renderCustoms();
    renderSlots();
    $("ioStatus").textContent = `${arr.length}件のカスタム個体を読み込みました`;
  } catch (e) {
    $("ioStatus").innerHTML = `<span class="error">読み込みに失敗しました: ${escapeHtml(e.message)}</span>`;
  }
});

// ---------------------------------------------------------------------------
// スキル一括登録（プリセット登録ビュー）
// ---------------------------------------------------------------------------
let bulkEntries = [];
let bulkDuplicates = 0;
const BULK_KIND_LABEL = {
  inheritedEvolvedUnique: "継承進化固有",
  inheritedUnique: "継承固有",
  pool: "一般＋進化",
};

function bulkRecompute() {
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

$("bulkParseBtn")?.addEventListener("click", () => {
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

$("bulkPreview")?.addEventListener("click", (ev) => {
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

$("bulkPreview")?.addEventListener("input", (ev) => {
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

$("bulkRegisterBtn")?.addEventListener("click", () => {
  const adoptedCount = bulkEntries.filter((e) => e.status === "adopted").length;
  if (adoptedCount === 0) return;
  const refs = toSkillRefs(bulkEntries);
  const firstUma = catalog.umas[0];
  const name = uniqueCustomName($("bulkName").value.trim() || "一括登録個体");
  const custom = {
    id: newId(),
    presetName: name,
    registerName: "※サ外",
    freeNote: "",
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
  renderSlots();
  const unresolvedCount = bulkEntries.filter((e) => e.status === "unresolved").length;
  $("bulkStatus").textContent =
    `カスタム個体「${name}」を作成しました（スキル${adoptedCount}件）` +
    (unresolvedCount ? `。要確認 ${unresolvedCount}件は登録に含まれていません` : "");
  openEditor(custom);
});

// ---------------------------------------------------------------------------
// 初期化
// ---------------------------------------------------------------------------
renderCustoms();
worker.postMessage({ type: "init" });
