// スキル一括登録（ウマ娘プリセット登録タブ）の解決ロジック。
// 画面（app.mjs）からも Node 上の検証からも使えるよう、DOM に依存しない
// 純粋関数として切り出している。入力は worker.mjs の buildCatalog が
// 渡すカタログ（{ umas, inheritedUniques, inheritedEvolved, pool }）。
//
// 1行の解決順:
//   1. 育成ウマ娘名        → そのウマ娘の継承固有（継承進化があれば選択肢）
//   2. 本体固有スキル名    → 警告して除外（ベースのウマ娘から自動で付くため）
//   3. 継承固有/継承進化のスキル名 → そのまま採用
//   4. プール（一般/育成進化/シナリオ進化）のスキル名 → そのまま採用
//      （同名が複数カテゴリにあれば選択肢）
//   5. どれにも一致しない → 要確認（行は落とさない）
//
// 採用後に、上位・下位の自動整理を行う: 一般スキルの同系列
// （utoolsId の先頭5桁が同じグループ）で複数の異なるスキルが採用されて
// いたら、最上位だけを残し、残りは「整理済み」として理由付きで返す
// （無言では消さない。画面側で「戻す」こともできる）。

export function normalizeLine(raw) {
  let s = String(raw ?? "").trim();
  // 末尾の「★n」「☆n」（因子OCRアプリの出力形式）を読み飛ばす
  s = s.replace(/[★☆]\s*[0-9０-９]+\s*$/, "").trim();
  // 括弧は DB の表記（半角）にそろえる
  s = s.replace(/（/g, "(").replace(/）/g, ")");
  return s;
}

// 一般スキルの系列内ランク: 金（SR）を白（R）より上位、
// パッシブの ◎ を ○ より上位とする
export function tierScore(rec) {
  let score = 0;
  if (rec.rarity === "SR") score += 10;
  if (rec.name.endsWith("◎")) score += 2;
  else if (rec.name.endsWith("○")) score += 1;
  return score;
}

function familyKey(rec) {
  // 一般スキルの金/白・◎/○は utoolsId の末尾1桁だけが違う同系列
  return rec.source === "general" ? String(rec.utoolsId).slice(0, 5) : null;
}

export function resolveLines(rawLines, catalog) {
  const umaByName = new Map(catalog.umas.map((u) => [u.umaName, u]));
  const mainUniqueByName = new Map();
  for (const u of catalog.umas) {
    if (u.mainUniqueName) mainUniqueByName.set(u.mainUniqueName, u);
  }
  const inheritedByUma = new Map(catalog.inheritedUniques.map((s) => [s.uniqueId, s]));
  const inheritedEvoByUma = new Map(catalog.inheritedEvolved.map((s) => [s.uniqueId, s]));
  const inheritedByName = new Map();
  const pushName = (map, name, v) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(v);
  };
  for (const s of catalog.inheritedUniques) {
    pushName(inheritedByName, s.name, { kind: "inheritedUnique", uniqueId: s.uniqueId, name: s.name, umaName: s.umaName });
  }
  for (const s of catalog.inheritedEvolved) {
    pushName(inheritedByName, s.name, { kind: "inheritedEvolvedUnique", uniqueId: s.uniqueId, name: s.name, umaName: s.umaName });
  }
  const poolByName = new Map();
  for (const s of catalog.pool) {
    pushName(poolByName, s.name, {
      kind: "pool",
      source: s.source,
      utoolsId: s.utoolsId,
      name: s.name,
      rarity: s.rarity ?? null,
      umaName: s.umaName ?? null,
    });
  }

  const entries = [];
  const seen = new Set();
  let duplicateLines = 0;
  for (const raw of rawLines) {
    const name = normalizeLine(raw);
    if (!name) continue;
    if (seen.has(name)) {
      duplicateLines += 1;
      continue;
    }
    seen.add(name);
    const entry = {
      line: String(raw),
      name,
      status: "unresolved",
      options: [],
      selected: 0,
      hasChoice: false,
      note: "",
      reason: "",
      restored: false,
    };
    const uma = umaByName.get(name);
    if (uma) {
      const opts = [];
      const inh = inheritedByUma.get(uma.id);
      const evo = inheritedEvoByUma.get(uma.id);
      if (inh) opts.push({ kind: "inheritedUnique", uniqueId: inh.uniqueId, name: inh.name, umaName: inh.umaName });
      if (evo) opts.push({ kind: "inheritedEvolvedUnique", uniqueId: evo.uniqueId, name: evo.name, umaName: evo.umaName });
      if (opts.length > 0) {
        entry.status = "adopted";
        entry.options = opts;
        entry.hasChoice = opts.length > 1;
        entry.note = evo
          ? "育成ウマ娘名 → 継承固有/継承進化（選択可）"
          : "育成ウマ娘名 → 継承固有";
      } else {
        entry.note = "育成ウマ娘名ですが、継承固有がDBにありません";
      }
      entries.push(entry);
      continue;
    }
    if (mainUniqueByName.has(name)) {
      entry.status = "excluded";
      entry.note = `本体固有スキルです（${mainUniqueByName.get(name).umaName}）。ベースのウマ娘から自動で付くため除外しました`;
      entries.push(entry);
      continue;
    }
    if (inheritedByName.has(name)) {
      entry.status = "adopted";
      entry.options = inheritedByName.get(name);
      entry.hasChoice = entry.options.length > 1;
      entry.note = "継承固有スキル名で一致";
      entries.push(entry);
      continue;
    }
    if (poolByName.has(name)) {
      entry.status = "adopted";
      entry.options = poolByName.get(name);
      entry.hasChoice = entry.options.length > 1;
      entry.note = entry.hasChoice ? "同名スキルが複数カテゴリにあります（選択可）" : "";
      entries.push(entry);
      continue;
    }
    entry.note = "DBに一致する名前がありません";
    entries.push(entry);
  }
  return { entries, duplicateLines };
}

// 採用済みエントリへ上位・下位の自動整理と、同一スキルの重複統合を適用する。
// 整理されたエントリは status が "organized" になり、reason が付く。
export function applyOrganization(entries) {
  const adopted = entries.filter((e) => e.status === "adopted");
  // 同一スキルの重複（選択肢の変更等で起こりうる）を統合する
  const seenRef = new Map();
  for (const e of adopted) {
    const opt = e.options[e.selected];
    if (!opt) continue;
    const key = opt.kind === "pool" ? `pool:${opt.source}:${opt.utoolsId}` : `${opt.kind}:${opt.uniqueId}`;
    if (seenRef.has(key)) {
      e.status = "organized";
      e.reason = `「${opt.name}」は既に採用されているため重複を統合`;
    } else {
      seenRef.set(key, e);
    }
  }
  // 一般スキルの同系列: 最上位だけを残す
  const groups = new Map();
  for (const e of adopted) {
    if (e.status !== "adopted" || e.restored) continue;
    const opt = e.options[e.selected];
    if (!opt || opt.kind !== "pool") continue;
    const fam = familyKey(opt);
    if (!fam) continue;
    if (!groups.has(fam)) groups.set(fam, []);
    groups.get(fam).push(e);
  }
  for (const group of groups.values()) {
    const distinct = new Map();
    for (const e of group) {
      const opt = e.options[e.selected];
      if (!distinct.has(opt.utoolsId)) distinct.set(opt.utoolsId, e);
    }
    if (distinct.size <= 1) continue;
    const scored = [...distinct.values()].map((e) => ({ e, score: tierScore(e.options[e.selected]) }));
    const max = Math.max(...scored.map((x) => x.score));
    const winners = scored.filter((x) => x.score === max);
    // 同ランクの異なるスキル（例: 閃脚気鋭・序/破/急）は共存できるので残す
    if (winners.length !== 1) continue;
    const winnerName = winners[0].e.options[winners[0].e.selected].name;
    for (const { e, score } of scored) {
      if (score < max) {
        e.status = "organized";
        e.reason = `上位スキル「${winnerName}」があるため下位を削除`;
      }
    }
  }
  return entries;
}

const PREVIEW_CAT_ORDER = { inheritedEvolvedUnique: 0, inheritedUnique: 1, pool: 2 };

// プレビュー表示順: カテゴリ順（継承進化固有 → 継承固有 → 一般＋進化）× ID順
export function sortForPreview(entries) {
  return entries
    .filter((e) => e.status === "adopted")
    .map((e) => ({ e, opt: e.options[e.selected] }))
    .sort((x, y) => {
      const xc = PREVIEW_CAT_ORDER[x.opt.kind] ?? 2;
      const yc = PREVIEW_CAT_ORDER[y.opt.kind] ?? 2;
      if (xc !== yc) return xc - yc;
      const xi = Number(x.opt.kind === "pool" ? x.opt.utoolsId : x.opt.uniqueId) || 0;
      const yi = Number(y.opt.kind === "pool" ? y.opt.utoolsId : y.opt.uniqueId) || 0;
      return xi - yi;
    });
}

// 採用済みエントリをカスタム個体のスキル参照（プリセット形式）へ変換する
export function toSkillRefs(entries) {
  const inheritedEvolvedUniques = [];
  const inheritedUniques = [];
  const skills = [];
  for (const { opt } of sortForPreview(entries)) {
    if (opt.kind === "inheritedEvolvedUnique") {
      inheritedEvolvedUniques.push({ name: opt.name, uniqueId: opt.uniqueId });
    } else if (opt.kind === "inheritedUnique") {
      inheritedUniques.push({ name: opt.name, uniqueId: opt.uniqueId });
    } else {
      const o = { name: opt.name, source: opt.source, utoolsId: opt.utoolsId };
      if (opt.umaName) o.umaName = opt.umaName;
      skills.push(o);
    }
  }
  return { inheritedEvolvedUniques, inheritedUniques, skills };
}
