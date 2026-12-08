import { createServer, request } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const password = readFileSync(process.argv[2], "utf8").trim();
if (!/^[a-f0-9]{48}$/.test(password)) throw new Error("Invalid public access configuration");
const hash = (value) => createHash("sha256").update(value).digest();
const credential = hash(`Basic ${Buffer.from(`guest:${password}`).toString("base64")}`);
const publicHostPath = join(dirname(process.argv[2]), "public-host");
const publicHost = /^(?:[a-z0-9-]+\.(?:ngrok-free\.(?:app|dev)|app\.lhr\.life|lhr\.life|run\.pinggy-free\.link))$/;
const model = "live-[a-f0-9]{24}";
const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const files = /^\/(?:_next\/static\/[\w./-]+|icon\.svg|favicon\.ico|brand\/[\w./-]+)$/;
const pages = new RegExp(`^/(?:radar|models(?:/${model})?|compare|projects|review|rejected|history|sources|settings|monitoring|notifications|help)?/?$`);
const api = new RegExp(`^/api/(?:health|live/(?:snapshot|health|workspace|jobs/${uuid}|models/${model}(?:/history)?|sources/src-[a-f0-9]{24}|monitor/(?:schedules|notifications)|settings/(?:providers(?:/usage)?|performance|owner)|export/(?:catalog/(?:csv|xlsx|json)|models/${model}/(?:pdf|json))))$`);
const write = new RegExp(`^/api/live/(?:workspace|codex/setup|settings/providers(?:/key|/check)?|monitor/notifications|jobs(?:/${uuid}/actions/(?:pause|resume|cancel))?)$`);
const sessionCookie = "__Host-radar-guest";
const buckets = new Map();
let active = 0;
let total = 0;
setInterval(() => { buckets.clear(); total = 0; }, 60_000).unref();

function send(response, status, detail, headers = {}) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
  response.end(JSON.stringify({ detail }));
}

const server = createServer({ keepAliveTimeout: 35_000, headersTimeout: 40_000, requestTimeout: 45_000 }, async (incoming, response) => {
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("Vary", "Authorization");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Robots-Tag", "noindex, nofollow");
  const host = incoming.headers.host;
  const local = host === "127.0.0.1:3213";
  if (!local) {
    let activeHost;
    try { activeHost = readFileSync(publicHostPath, "utf8").trim(); } catch { /* No public endpoint is assigned yet. */ }
    if (!host || !publicHost.test(host) || host !== activeHost) return send(response, 421, "Адрес недоступен.");
  }
  const authorization = incoming.headers.authorization ?? "";
  const basic = timingSafeEqual(credential, hash(authorization));
  const mcp = incoming.url === "/mcp";
  const valid = mcp ? /^Bearer [a-f0-9]{64}$/.test(authorization) : basic;
  const forwarded = incoming.headers["x-forwarded-for"]?.split(",").at(-1)?.trim();
  const client = `${valid ? "guest" : "anonymous"}:${forwarded || incoming.socket.remoteAddress}`;
  const count = (buckets.get(client) ?? 0) + 1;
  total++;
  if (total > 2400 || count > (valid ? 1000 : 90) || active >= 48) return send(response, 429, "Попробуйте через минуту.", { "Retry-After": "60" });
  buckets.set(client, count);
  if (!valid) return send(response, 401, mcp ? "Подключите Codex через VentureRadar." : "Введите гостевой логин и пароль.", { "WWW-Authenticate": mcp ? "Bearer" : 'Basic realm="VentureRadar", charset="UTF-8"' });

  const target = incoming.url ?? "";
  const path = target.split("?", 1)[0];
  if (!path.startsWith("/") || path.startsWith("//") || /[%\\]/.test(path) || path.split("/").some((part) => part === "." || part === "..")) {
    return send(response, 404, "Маршрут недоступен.");
  }
  const method = incoming.method;
  const read = method === "GET" || method === "HEAD";
  const expectedOrigin = `${local ? "http" : "https"}://${host}`;
  const origin = incoming.headers.origin;
  if (origin && origin !== expectedOrigin) return send(response, 403, "Запрос с другого сайта отклонён.");
  if (read && !(mcp || pages.test(path) || files.test(path) || api.test(path))) return send(response, 404, "Маршрут недоступен.");
  if (read && path.startsWith("/_next/static/")) response.setHeader("Cache-Control", "private, max-age=3600, immutable");
  if (!read && (method !== "POST" || !(mcp || write.test(path)))) {
    return send(response, 403, "Операция доступна только локально.");
  }

  let body;
  if (!read) {
    if ((!mcp && origin !== expectedOrigin) || !/^application\/json(?:;|$)/i.test(incoming.headers["content-type"] ?? "")) {
      return send(response, 403, "Запрос с другого сайта отклонён.");
    }
    const limit = path.endsWith("/workspace") || mcp ? 1_000_000 : 40_000;
    if (Number(incoming.headers["content-length"]) > limit) return send(response, 413, "Запрос слишком велик.");
    let size = 0;
    const buffers = [];
    try {
      for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > limit) {
          incoming.resume();
          return send(response, 413, "Запрос слишком велик.");
        }
        buffers.push(chunk);
      }
    } catch { return send(response, 400, "Запрос прерван."); }
    body = Buffer.concat(buffers);
  }

  const headers = {};
  for (const key of ["accept", "accept-encoding", "accept-language", "content-type", "cookie", "idempotency-key", "rsc", "next-router-prefetch", "next-router-state-tree", "next-url"]) {
    if (incoming.headers[key]) headers[key] = incoming.headers[key];
  }
  headers.host = "127.0.0.1:3212";
  if (origin) headers.origin = "http://127.0.0.1:3212";
  let newCookie;
  if (mcp) {
    delete headers.cookie;
    headers.authorization = authorization;
    if (incoming.headers["mcp-protocol-version"]) headers["mcp-protocol-version"] = incoming.headers["mcp-protocol-version"];
  } else {
    if (!local) headers["x-radar-public-origin"] = expectedOrigin;
    if (method === "GET" && pages.test(path) && !headers.rsc && !/(?:^|;\s*)__Host-radar-guest=[a-f0-9]{64}(?:;|$)/.test(headers.cookie ?? "")) {
      const session = `${sessionCookie}=${randomBytes(32).toString("hex")}`;
      headers.cookie = [headers.cookie, session].filter(Boolean).join("; ");
      newCookie = `${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`;
    }
  }
  if (body) headers["content-length"] = String(body.length);
  active++;
  const timeout = path === "/api/live/settings/providers/check" ? 128_000 : 22_000;
  const upstream = request({ host: "127.0.0.1", port: 3212, path: target, method, headers, agent: false, timeout }, (result) => {
    for (const key of ["content-type", "content-disposition", "content-length", "content-encoding", "set-cookie"]) {
      if (result.headers[key]) response.setHeader(key, result.headers[key]);
    }
    if (newCookie) response.setHeader("Set-Cookie", [...(result.headers["set-cookie"] ?? []), newCookie]);
    if (result.headers.location?.startsWith("/")) response.setHeader("Location", result.headers.location);
    response.writeHead(result.statusCode);
    result.on("error", () => response.destroy());
    result.pipe(response);
  });
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => response.headersSent ? response.destroy() : send(response, 503, "Демонстрационная платформа временно недоступна."));
  response.once("close", () => { active--; upstream.destroy(); });
  upstream.end(body);
});

server.listen(3213, "127.0.0.1", () => console.log("VentureRadar guest gateway listening on loopback"));
