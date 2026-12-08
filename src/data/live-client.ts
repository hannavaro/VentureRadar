export async function liveRequest<T>(path: string, value?: unknown, idempotencyKey?: string): Promise<T> {
  const response = await fetch(`/api/live/${path}`, {
    cache: "no-store", signal: AbortSignal.timeout(path === "settings/providers/check" ? 127_000 : 11000),
    ...(value === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) }, body: JSON.stringify(value) }),
  });
  const body = response.status === 204 ? undefined : await response.json();
  if (!response.ok) throw new Error(typeof body.detail === "string" ? body.detail : "Проверьте параметры или состояние LIVE.");
  return body as T;
}
