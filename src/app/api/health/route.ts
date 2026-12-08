export function GET() {
  return Response.json({ status: "ok", service: "ventureradar", origin: "demo" }, { headers: { "Cache-Control": "no-store" } });
}
