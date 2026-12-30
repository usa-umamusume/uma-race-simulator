// セーブ機能（URL化）: 今開いているタブの状態を JSON にし、deflate 圧縮
// して base64url 化したものを URL の #s= 以降に埋める。外部サービスは
// 使わない（静的サイトのまま完結する）。CompressionStream が無い環境
// では無圧縮（接頭辞 j）で保存し、読み込み側は両形式に対応する。

function bytesToB64Url(bytes) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function b64UrlToBytes(s) {
  const b64 = s.replaceAll("-", "+").replaceAll("_", "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeThrough(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodeSave(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream !== "undefined") {
    try {
      const packed = await pipeThrough(bytes, new CompressionStream("deflate-raw"));
      return "z" + bytesToB64Url(packed);
    } catch {
      // 圧縮に失敗したら無圧縮で保存する
    }
  }
  return "j" + bytesToB64Url(bytes);
}

export async function decodeSave(str) {
  if (!str) return null;
  const kind = str[0];
  const bytes = b64UrlToBytes(str.slice(1));
  let raw = bytes;
  if (kind === "z") {
    raw = await pipeThrough(bytes, new DecompressionStream("deflate-raw"));
  } else if (kind !== "j") {
    return null;
  }
  return JSON.parse(new TextDecoder().decode(raw));
}

export function saveUrlFromHash() {
  const m = location.hash.match(/#s=([A-Za-z0-9\-_]+)/);
  return m ? m[1] : null;
}

export async function buildSaveUrl(payload) {
  const encoded = await encodeSave(payload);
  const url = new URL(location.href);
  url.hash = `s=${encoded}`;
  return url.toString();
}

export async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}
