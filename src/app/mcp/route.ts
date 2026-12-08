import { liveBase } from "@/data/live-server";

export async function POST(request: Request) {
  const base = liveBase();
  const authorization = request.headers.get("authorization") ?? "";
  if (!base || process.env.VENTURERADAR_PUBLIC_GUEST !== "1") return new Response(null, { status: 404 });
  if (!/^Bearer [a-f0-9]{64}$/.test(authorization)) return new Response(null, { status: 401 });
  try {
    const upstream = await fetch(`${base}/codex-transport/mcp`, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(18_000), body: await request.text(),
      headers: { Authorization: authorization, "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": request.headers.get("mcp-protocol-version") ?? "2025-03-26" },
    });
    return new Response(upstream.status === 204 ? null : upstream.body, { status: upstream.status, headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ detail: "Codex MCP временно недоступен." }, { status: 503 });
  }
}
