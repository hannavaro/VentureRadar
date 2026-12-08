import { liveBase } from "@/data/live-server";

const job = "[a-f0-9-]{36}";
const model = "live-[a-f0-9]{24}";
const source = "src-[a-f0-9]{24}";
const read = new RegExp(`^(snapshot|health|workspace|monitor/(schedules|notifications)|export/(catalog/(csv|json|xlsx)|models/${model}/(pdf|json))|settings/(providers(/usage)?|performance|owner)|jobs/${job}|models/${model}(/history)?|sources/${source})$`);
const write = new RegExp(`^(codex/setup|jobs|workspace|monitor/(notifications|schedules(/${job})?)|settings/(providers(/key|/check)?|performance|owner)|jobs/${job}/actions/(pause|resume|cancel)|models/${model}/checks/[0-4])$`);
const guestWrite = new RegExp(`^(workspace|codex/setup|settings/providers(/key|/check)?|monitor/notifications|jobs(/${job}/actions/(pause|resume|cancel))?)$`);
type Context = { params: Promise<{ path: string[] }> };

async function relay(request: Request, context: Context) {
  const endpoint = (await context.params).path.join("/");
  const base = liveBase();
  if (!base || !(request.method === "GET" ? read : write).test(endpoint)) return Response.json({ detail: "Маршрут недоступен." }, { status: 404 });
  const guest = process.env.VENTURERADAR_PUBLIC_GUEST === "1";
  if (guest && request.method === "POST" && !guestWrite.test(endpoint)) {
    return Response.json({ detail: "Эта операция доступна в локальной установке." }, { status: 403 });
  }
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  if (!host || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host) ||
      (origin && origin !== `http://${host}` && origin !== `https://${host}`)) {
    return Response.json({ detail: "Используйте локальный адрес приложения." }, { status: 403 });
  }
  try {
    const body = request.method === "POST" ? await request.text() : undefined;
    if (body && body.length > (endpoint === "workspace" ? 1_000_000 : 40_000)) return Response.json({ detail: "Запрос слишком велик." }, { status: 413 });
    const response = await fetch(`${base}/v1/${endpoint}`, {
      method: request.method, cache: "no-store", signal: AbortSignal.timeout(endpoint === "settings/providers/check" ? 125_000 : 9000),
      headers: { "Content-Type": "application/json", ...(guest ? { Cookie: request.headers.get("cookie") ?? "", "X-Radar-Public-Origin": request.headers.get("x-radar-public-origin") ?? "" } : {}), ...(request.headers.get("idempotency-key") ? {
        "Idempotency-Key": request.headers.get("idempotency-key")!,
      } : {}) },
      body,
    });
    const disposition = response.headers.get("Content-Disposition");
    return new Response(response.status === 204 ? null : response.body, { status: response.status,
      headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json",
        "Cache-Control": "no-store", ...(disposition ? { "Content-Disposition": disposition } : {}) } });
  } catch {
    return Response.json({ detail: "Движок LIVE недоступен. Проверьте запуск контейнеров api и db." }, { status: 503 });
  }
}

export const GET = relay;
export const POST = relay;
