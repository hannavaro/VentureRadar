import { cookies } from "next/headers";
import { cache } from "react";
import { emptyLiveSnapshot, liveSnapshot } from "./gateway";

export const liveBase = () => process.env.VENTURERADAR_LIVE_URL;

async function guestHeaders(): Promise<HeadersInit> {
  if (process.env.VENTURERADAR_PUBLIC_GUEST !== "1") return {};
  const session = (await cookies()).get("__Host-radar-guest")?.value;
  return session && /^[0-9a-f]{64}$/.test(session) ? { Cookie: `__Host-radar-guest=${session}` } : {};
}

export async function activeMode() {
  const preferred = (await cookies()).get("ventureradar_mode")?.value;
  return preferred === "demo" || (!preferred && process.env.VENTURERADAR_DEFAULT_MODE === "demo") || !liveBase() ? "demo" : "live";
}

export async function fetchLiveSnapshot() {
  try {
    const response = await fetch(`${liveBase()}/v1/snapshot`, { cache: "no-store", headers: await guestHeaders(), signal: AbortSignal.timeout(8000) });
    if (response.ok) return liveSnapshot.parse(await response.json());
  } catch { /* The browser retries and shows a connection status. */ }
  return emptyLiveSnapshot;
}

export const liveModelName = cache(async (id: string) => {
  try {
    const response = await fetch(`${liveBase()}/v1/models/${id}`, { cache: "no-store", headers: await guestHeaders(), signal: AbortSignal.timeout(6000) });
    return response.ok ? (await response.json()).name as string : undefined;
  } catch { return undefined; }
});
