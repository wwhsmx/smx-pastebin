/**
 * 在线剪贴板：贴一段文字，生成一个链接分享给别人。
 *
 * 与原 Flask 版（app.py）行为一致的 JS 实现，供 Prisma Compute 部署：
 * - 首页：新建分享、最近的分享列表
 * - /p/<code>：查看一条分享
 * - /raw/<code>：查看纯文本原文
 * - /health：平台健康检查用，必须返回 200
 * - /status：运行状态（主机名、内存、运行时间等）
 *
 * 数据存在内存里，重启就清空，只适合演示和临时分享。
 * 监听 $PORT 环境变量（默认 5000），绑定 0.0.0.0。
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const STARTED = Date.now() / 1000;
const MAX_CONTENT_LEN = 100000;

type Paste = { title: string; content: string; created: number; views: number };
const PASTES = new Map<string, Paste>();

const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function newCode(n = 6): string {
  let code: string;
  do {
    code = "";
    for (let i = 0; i < n; i++) code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  } while (PASTES.has(code));
  return code;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pad(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

function fmtTime(ts: number): string {
  const d = new Date(ts * 1000);
  return (
    d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
    " " + pad(d.getHours()) + ":" + pad(d.getMinutes())
  );
}

function memMb(): number {
  try {
    return Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10;
  } catch {
    return -1;
  }
}

function notFound(res: ServerResponse): void {
  res.statusCode = 404;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end("<!doctype html><html lang=\"zh-CN\"><body><p>没有这条分享，可能已被删除。</p><p><a href=\"/\">返回首页</a></p></body></html>");
}

function sendHtml(res: ServerResponse, html: string): void {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
}

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>在线剪贴板</title>
<style>
body { font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; color: #222; line-height: 1.6; }
h1 { font-size: 28px; margin-bottom: 4px; }
.sub { color: #666; margin-top: 0; }
input[type=text], textarea { width: 100%; box-sizing: border-box; padding: 10px; font-size: 15px; border: 1px solid #ccc; border-radius: 6px; margin: 6px 0; }
textarea { min-height: 160px; resize: vertical; }
button { background: #2563eb; color: #fff; border: none; padding: 10px 22px; font-size: 15px; border-radius: 6px; cursor: pointer; }
button:hover { background: #1d4ed8; }
ul { list-style: none; padding: 0; }
li { border-bottom: 1px solid #eee; padding: 10px 0; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
li a { color: #2563eb; text-decoration: none; }
li a:hover { text-decoration: underline; }
.meta { color: #888; font-size: 13px; white-space: nowrap; }
.del { background: none; color: #999; padding: 4px 8px; font-size: 13px; }
.del:hover { background: #fee; color: #c00; }
footer { margin-top: 32px; color: #888; font-size: 13px; }
footer a { color: #888; }
.empty { color: #999; }
</style>
</head>
<body>
<h1>在线剪贴板</h1>
<p class="sub">贴一段文字，生成一个链接分享给别人打开看。</p>
<form action="/create" method="post">
<input type="text" name="title" maxlength="100" placeholder="标题（可选）">
<textarea name="content" required maxlength="100000" placeholder="在这里粘贴文字……"></textarea>
<button type="submit">生成分享链接</button>
</form>
<h2>最近的分享（__COUNT__ 条）</h2>
__LIST__
<footer>服务器时间 __SERVER_TIME__ · 内存 __MEM__ MB · 已运行 __UPTIME__ 秒 · <a href="/health">health</a> · <a href="/status">status</a></footer>
</body>
</html>`;

const VIEW_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__ - 在线剪贴板</title>
<style>
body { font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; color: #222; line-height: 1.6; }
h1 { font-size: 24px; }
.meta { color: #888; font-size: 14px; }
pre { background: #f6f6f6; padding: 16px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; font-size: 15px; }
button, a.btn { background: #2563eb; color: #fff; border: none; padding: 8px 18px; font-size: 14px; border-radius: 6px; cursor: pointer; text-decoration: none; display: inline-block; margin-right: 8px; }
a.btn { background: #555; }
button.danger { background: #c00; }
a.home { color: #2563eb; }
</style>
</head>
<body>
<p><a class="home" href="/">← 返回首页</a></p>
<h1>__TITLE__</h1>
<p class="meta">分享码 __CODE__ · __TIME_STR__ · __VIEWS__ 次浏览</p>
<pre>__CONTENT__</pre>
<p>
<button onclick="navigator.clipboard.writeText(location.href).then(()=>{this.textContent='已复制';})">复制链接</button>
<a class="btn" href="/raw/__CODE__">查看原文</a>
</p>
<form action="/delete/__CODE__" method="post" onsubmit="return confirm('确定删除这条分享吗？')"><button class="danger" type="submit">删除这条分享</button></form>
</body>
</html>`;

function renderIndex(): string {
  const recent = [...PASTES.entries()]
    .sort((a, b) => b[1].created - a[1].created)
    .slice(0, 20);
  let list: string;
  if (recent.length > 0) {
    const items = recent
      .map(([code, p]) => {
        const title = escapeHtml(p.title);
        const meta = `${fmtTime(p.created)} · ${p.views} 次浏览 · /p/${code}`;
        return (
          `<li><a href="/p/${code}">${title}</a>` +
          `<span class="meta">${meta}</span>` +
          `<form action="/delete/${code}" method="post" onsubmit="return confirm('确定删除这条分享吗？')" style="display:inline"><button class="del" type="submit">删除</button></form></li>`
        );
      })
      .join("\n");
    list = `<ul>\n${items}\n</ul>`;
  } else {
    list = `<p class="empty">还没有分享，来发第一条吧。</p>`;
  }
  return INDEX_HTML.replace("__COUNT__", String(PASTES.size))
    .replace("__LIST__", list)
    .replace("__SERVER_TIME__", fmtTime(Date.now() / 1000))
    .replace("__MEM__", String(memMb()))
    .replace("__UPTIME__", String(Math.floor(Date.now() / 1000 - STARTED)));
}

function renderView(code: string, p: Paste): string {
  return VIEW_HTML.split("__TITLE__").join(escapeHtml(p.title))
    .split("__CODE__").join(code)
    .replace("__TIME_STR__", fmtTime(p.created))
    .replace("__VIEWS__", String(p.views))
    .replace("__CONTENT__", escapeHtml(p.content));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_CONTENT_LEN * 4) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseForm(body: string): URLSearchParams {
  return new URLSearchParams(body);
}

function sendJson(res: ServerResponse, obj: Record<string, unknown>): void {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(obj));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  const path = url.pathname;

  try {
    if (req.method === "GET" && path === "/") {
      sendHtml(res, renderIndex());
      return;
    }

    if (req.method === "POST" && path === "/create") {
      const form = parseForm(await readBody(req));
      const title = (form.get("title") || "").trim().slice(0, 100);
      const content = (form.get("content") || "").trim();
      if (!content) {
        res.statusCode = 400;
        sendHtml(res, "内容不能为空");
        return;
      }
      if (content.length > MAX_CONTENT_LEN) {
        res.statusCode = 400;
        sendHtml(res, "内容太长（最多 10 万字）");
        return;
      }
      const code = newCode();
      PASTES.set(code, { title: title || "无标题", content, created: Date.now() / 1000, views: 0 });
      res.statusCode = 302;
      res.setHeader("Location", `/p/${code}`);
      res.end();
      return;
    }

    const viewMatch = /^\/p\/([A-Za-z0-9]+)$/.exec(path);
    if (req.method === "GET" && viewMatch) {
      const code = viewMatch[1];
      const p = PASTES.get(code);
      if (!p) {
        notFound(res);
        return;
      }
      p.views += 1;
      sendHtml(res, renderView(code, p));
      return;
    }

    const rawMatch = /^\/raw\/([A-Za-z0-9]+)$/.exec(path);
    if (req.method === "GET" && rawMatch) {
      const p = PASTES.get(rawMatch[1]);
      if (!p) {
        notFound(res);
        return;
      }
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(p.content);
      return;
    }

    const deleteMatch = /^\/delete\/([A-Za-z0-9]+)$/.exec(path);
    if (req.method === "POST" && deleteMatch) {
      PASTES.delete(deleteMatch[1]);
      res.statusCode = 302;
      res.setHeader("Location", "/");
      res.end();
      return;
    }

    if (req.method === "GET" && path === "/health") {
      sendJson(res, {
        status: "ok",
        pastes: PASTES.size,
        uptime_seconds: Math.floor(Date.now() / 1000 - STARTED),
      });
      return;
    }

    if (req.method === "GET" && path === "/status") {
      sendJson(res, {
        hostname: typeof process.env.HOSTNAME === "string" ? process.env.HOSTNAME : "unknown",
        runtime: `bun ${process.version ?? "unknown"}`,
        platform: `${process.platform} ${process.arch}`,
        port: Number(process.env.PORT || 5000),
        memory_mb: memMb(),
        uptime_seconds: Math.floor(Date.now() / 1000 - STARTED),
        server_time: fmtTime(Date.now() / 1000),
        pastes: PASTES.size,
      });
      return;
    }

    notFound(res);
  } catch {
    res.statusCode = 500;
    res.end("internal error");
  }
});

const port = Number(process.env.PORT || 5000);
server.listen(port, "0.0.0.0", () => {
  console.log(`在线剪贴板 listening on http://0.0.0.0:${port}`);
});
