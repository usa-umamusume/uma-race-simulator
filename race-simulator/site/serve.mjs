// レースシミュレーター HTMLサイト（第1段階）用の簡易静的サーバー。
// 依存なし（Node.js 標準のみ）。files/ ディレクトリをルートとして配信する
// ため、サイトから ../courses.json や ../skill-db/*.json を fetch できる。
//
// 起動: このフォルダで `node serve.mjs`（ポートは環境変数 PORT で変更可）
// ブラウザで http://localhost:8320/race-simulator/site/ を開く。

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, normalize } from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../"); // files/
const PORT = Number(process.env.PORT ?? 8320);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith("/")) path += "index.html";
    const file = normalize(resolve(ROOT, `.${path}`));
    if (!file.startsWith(ROOT)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
  }
}).listen(PORT, () => {
  console.log(`レースシミュレーター サイト: http://localhost:${PORT}/race-simulator/site/`);
});
