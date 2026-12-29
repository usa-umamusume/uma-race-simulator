// カスタム個体の共有（GAS中継）クライアント。
// 保存先はスプレッドシート「Vamos-me! カスタム個体共有」で、静的サイトから
// 直接は触れないため、GAS Webアプリが中継する（計画:
// hidden_files/ui-adjustments-2026-12-29/gas-share-plan-2026-12-29.md）。
// - 全リクエストに合言葉（pass）を必須とし、応答JSONの ok を必ず確認する
// - 取得は5分キャッシュ（メモリ＋sessionStorage）
// - 失敗は例外にせず { ok:false } を返す（呼び出し側はローカル保存だけで
//   機能を継続できる）

export const SHARED_GAS_URL =
  "https://script.google.com/macros/s/AKfycbxAbL4AdlVDzf_IDZpnL89nIEyw95681myvVuSvohs38bDyp9hR6t_sLJvmszeJm7sATg/exec";
const SHARED_PASS = "Vamos!";
const CACHE_KEY = "vamosmeSharedCustomsCacheV1";
export const SHARED_CACHE_MS = 5 * 60 * 1000;

// テスト差し替え用（通常は globalThis.fetch）
let fetchImpl = (...args) => globalThis.fetch(...args);
export function setSharedFetchForTest(fn) {
  fetchImpl = fn ?? ((...args) => globalThis.fetch(...args));
}

let memCache = null; // { at, items }

function readSessionCache() {
  try {
    const raw = globalThis.sessionStorage?.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Number.isFinite(parsed.at) || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(items) {
  memCache = { at: Date.now(), items };
  try {
    globalThis.sessionStorage?.setItem(CACHE_KEY, JSON.stringify(memCache));
  } catch {
    // sessionStorage が使えない環境ではメモリキャッシュのみで続行する
  }
}

export function invalidateSharedCache() {
  memCache = null;
  try {
    globalThis.sessionStorage?.removeItem(CACHE_KEY);
  } catch {
    // 失敗してもメモリ側は無効化済み
  }
}

function readCache() {
  if (memCache) return memCache;
  const fromSession = readSessionCache();
  if (fromSession) memCache = fromSession;
  return memCache;
}

// GASの list 応答の1件 → サイト内カスタム個体の形（shared バッジ用フラグ付き）。
// data（個体JSONをパースしたもの）が無い・壊れている行は取り込まない。
export function sharedItemToCustom(item) {
  const data = item?.data;
  if (!item?.id || !data || typeof data !== "object" || !data.presetName) return null;
  return {
    ...data,
    id: String(item.id),
    registerName: item.registerName ?? data.registerName ?? "",
    freeNote: item.freeNote ?? data.freeNote ?? "",
    shared: true,
  };
}

// 共有一覧の取得。成功時は { ok:true, items:[カスタム個体...] }、
// 失敗時は { ok:false, items:[] } を返す（例外にはしない）。
export async function fetchSharedCustoms({ force = false } = {}) {
  if (!force) {
    const cache = readCache();
    if (cache && Date.now() - cache.at < SHARED_CACHE_MS) {
      return { ok: true, items: cache.items, fromCache: true };
    }
  }
  try {
    const url = `${SHARED_GAS_URL}?action=list&pass=${encodeURIComponent(SHARED_PASS)}`;
    const res = await fetchImpl(url);
    const body = await res.json();
    if (!body || body.ok !== true || !Array.isArray(body.items)) {
      return { ok: false, items: [] };
    }
    const items = body.items.map(sharedItemToCustom).filter(Boolean);
    writeCache(items);
    return { ok: true, items, fromCache: false };
  } catch {
    return { ok: false, items: [] };
  }
}

async function postJson(payload) {
  const res = await fetchImpl(SHARED_GAS_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

// 個体オブジェクト（サイト内のカスタム形式、id付き）から GAS の upsert
// ペイロードを作る。json は id と shared フラグを落としたプリセット形式の
// 文字列化（app.mjs の toPresetForm と同じ形）。
export function buildUpsertItem(custom) {
  const { id, shared, ...rest } = custom;
  return {
    id: custom.id,
    registerName: custom.registerName ?? "",
    freeNote: custom.freeNote ?? "",
    name: custom.presetName ?? "",
    base: custom.umaName ?? "",
    style: custom.style ?? "",
    json: JSON.stringify(rest),
  };
}

// 登録・更新を GAS へ送る。成功したらキャッシュを無効化する。
export async function upsertSharedCustom(custom) {
  if (!custom?.id) return { ok: false };
  try {
    const body = await postJson({
      pass: SHARED_PASS,
      action: "upsert",
      item: buildUpsertItem(custom),
    });
    if (!body || body.ok !== true) return { ok: false };
    invalidateSharedCache();
    return { ok: true, created: !!body.created, updated: !!body.updated };
  } catch {
    return { ok: false };
  }
}

// 削除を GAS へ送る。成功したらキャッシュを無効化する。
export async function deleteSharedCustom(id) {
  if (!id) return { ok: false };
  try {
    const body = await postJson({ pass: SHARED_PASS, action: "delete", id });
    if (!body || body.ok !== true) return { ok: false };
    invalidateSharedCache();
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
