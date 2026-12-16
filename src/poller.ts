import type { Config } from "./config";

export interface MediaFetchSuccess {
  ok: true;
  health: unknown;
  video: unknown;
}

export interface MediaFetchFailure {
  ok: false;
  reason: string;
}

export type MediaFetchResult = MediaFetchSuccess | MediaFetchFailure;

const DEFAULT_TIMEOUT_MS = 5000;

async function fetchJsonEndpoint(
  url: string,
  secret: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  label: string,
): Promise<{ ok: true; data: unknown } | { ok: false; reason: string }> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "x-media-server-secret": secret,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const reason = name === "TimeoutError" || name === "AbortError" ? `${label} request timed out` : `${label} is unreachable`;
    return { ok: false, reason };
  }

  if (!response.ok) {
    return { ok: false, reason: `${label} returned HTTP ${response.status}` };
  }

  try {
    const data = await response.json();
    return { ok: true, data };
  } catch {
    return { ok: false, reason: `${label} returned invalid JSON` };
  }
}

export async function fetchMediaServer(
  config: Pick<Config, "mediaServerUrl" | "mediaServerSecret">,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<MediaFetchResult> {
  const base = config.mediaServerUrl.replace(/\/+$/, "");
  const [health, video] = await Promise.all([
    fetchJsonEndpoint(`${base}/health`, config.mediaServerSecret, fetchImpl, timeoutMs, "health"),
    fetchJsonEndpoint(`${base}/video/status`, config.mediaServerSecret, fetchImpl, timeoutMs, "video status"),
  ]);
  if (!health.ok) return { ok: false, reason: health.reason };
  if (!video.ok) return { ok: false, reason: video.reason };
  return { ok: true, health: health.data, video: video.data };
}
