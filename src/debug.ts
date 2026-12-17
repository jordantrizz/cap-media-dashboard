import type { SnapshotRecord } from "./db";
import {
  buildFieldCoverage,
  type FieldCoverageEntry,
} from "./normalize";
import type { EndpointCapture, PollerState } from "./poller";

const SENSITIVE_KEY = /secret|token|password|key/i;
export const REDACTED = "[redacted]";

export function scrubSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => scrubSensitive(entry));
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEY.test(key) ? REDACTED : scrubSensitive(entry);
    }
    return result;
  }
  return value;
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isHealthStatusOnly(body: unknown): boolean {
  const obj = plainObject(body);
  if (!obj) return false;
  const keys = Object.keys(obj);
  return keys.length === 1 && keys[0] === "status";
}

export function healthDetailAuthenticated(body: unknown): boolean | null {
  const obj = plainObject(body);
  if (!obj) return null;
  if (isHealthStatusOnly(obj)) return false;
  return Object.keys(obj).length > 1;
}

export function videoDetailAuthenticated(body: unknown, httpStatus: number | null): boolean | null {
  if (httpStatus === 401) return false;
  const obj = plainObject(body);
  if (!obj) return null;
  return "runtime" in obj || "jobs" in obj;
}

export function isVideoUnauthorized(httpStatus: number | null): boolean {
  return httpStatus === 401;
}

export function videoMissingDetails(body: unknown, httpStatus: number | null): boolean {
  if (httpStatus === 401) return true;
  const obj = plainObject(body);
  if (!obj) return false;
  return !("runtime" in obj) && !("jobs" in obj);
}

function isHttpSuccess(httpStatus: number | null): boolean {
  return httpStatus !== null && httpStatus >= 200 && httpStatus < 300;
}

function hasRuntime(body: unknown): boolean {
  const obj = plainObject(body);
  return obj !== null && "runtime" in obj;
}

function isHealthDetailed(body: unknown): boolean {
  const obj = plainObject(body);
  return obj !== null && !isHealthStatusOnly(obj);
}

function isVideoDetailed(body: unknown): boolean {
  const obj = plainObject(body);
  return obj !== null && ("runtime" in obj || "jobs" in obj);
}

export interface DebugEndpointSummary {
  ok: boolean;
  httpStatus: number | null;
  body: unknown | null;
  reason: string | null;
}

export interface DebugAttemptHealth extends DebugEndpointSummary {
  statusOnly: boolean;
}

export interface DebugAttemptVideo extends DebugEndpointSummary {
  unauthorized: boolean;
  missingRuntime: boolean;
}

export interface DebugReport {
  generatedAt: number;
  fetchedAt: number | null;
  lastPollAt: number | null;
  lastSuccessfulPollAt: number | null;
  lastError: string | null;
  authenticated: {
    health: boolean | null;
    video: boolean | null;
  };
  warnings: string[];
  health: {
    httpStatus: number | null;
    body: unknown | null;
    statusOnly: boolean;
    authenticated: boolean | null;
  } | null;
  video: {
    httpStatus: number | null;
    body: unknown | null;
    unauthorized: boolean;
    authenticated: boolean | null;
  } | null;
  lastAttempt: {
    at: number;
    error: string | null;
    health: DebugAttemptHealth;
    video: DebugAttemptVideo;
  } | null;
  fieldCoverage: FieldCoverageEntry[];
  coverageSummary: {
    total: number;
    found: number;
    missing: number;
  };
  snapshot: SnapshotRecord | null;
}

function scrubCapture(capture: EndpointCapture | null | undefined): DebugEndpointSummary | null {
  if (!capture) return null;
  return {
    ok: capture.ok,
    httpStatus: capture.httpStatus,
    body: scrubSensitive(capture.body ?? null),
    reason: capture.reason ?? null,
  };
}

export function buildDebugReport(state: PollerState | null, generatedAt = Date.now()): DebugReport {
  const success = state?.lastSuccessfulPoll ?? null;
  const successHealthCapture = scrubCapture(success?.health);
  const successVideoCapture = scrubCapture(success?.video);

  const successHealthBody = successHealthCapture?.body ?? null;
  const successVideoBody = successVideoCapture?.body ?? null;

  let lastAttempt: DebugReport["lastAttempt"] = null;
  let attemptHealth: DebugEndpointSummary | null = null;
  let attemptVideo: DebugEndpointSummary | null = null;

  if (state?.lastAttempt) {
    attemptHealth = scrubCapture(state.lastAttempt.health);
    attemptVideo = scrubCapture(state.lastAttempt.video);
    const healthCapture = attemptHealth ?? { ok: false, httpStatus: null, body: null, reason: null };
    const videoCapture = attemptVideo ?? { ok: false, httpStatus: null, body: null, reason: null };
    lastAttempt = {
      at: state.lastAttempt.at,
      error: state.lastAttempt.error,
      health: {
        ...healthCapture,
        statusOnly: isHealthStatusOnly(healthCapture.body),
      },
      video: {
        ...videoCapture,
        unauthorized: isVideoUnauthorized(videoCapture.httpStatus),
        missingRuntime: videoMissingDetails(videoCapture.body, videoCapture.httpStatus),
      },
    };
  }

  const attemptHealthBody = lastAttempt?.health.body ?? successHealthBody;
  const attemptHealthStatus = lastAttempt?.health.httpStatus ?? successHealthCapture?.httpStatus ?? null;
  const attemptVideoBody = lastAttempt?.video.body ?? successVideoBody;
  const attemptVideoStatus = lastAttempt?.video.httpStatus ?? successVideoCapture?.httpStatus ?? null;

  const healthAuthenticated =
    attemptHealthBody === null && attemptHealthStatus === null
      ? null
      : healthDetailAuthenticated(attemptHealthBody);
  const videoAuthenticated =
    attemptVideoBody === null && attemptVideoStatus === null
      ? null
      : videoDetailAuthenticated(attemptVideoBody, attemptVideoStatus);

  const warnings: string[] = [];
  if (isHealthStatusOnly(attemptHealthBody)) {
    warnings.push("/health returned only {status}: authenticated: no — check MEDIA_SERVER_WEBHOOK_SECRET");
  }
  if (isVideoUnauthorized(attemptVideoStatus)) {
    warnings.push("/video/status returned HTTP 401: authenticated: no — check MEDIA_SERVER_WEBHOOK_SECRET");
  } else if (
    isHttpSuccess(attemptVideoStatus) &&
    videoMissingDetails(attemptVideoBody, attemptVideoStatus)
  ) {
    warnings.push(
      "/video/status did not include runtime or jobs: media server is serving limited public status (MEDIA_SERVER_PUBLIC_STATUS)",
    );
  }
  if (
    isHttpSuccess(attemptHealthStatus) &&
    isHttpSuccess(attemptVideoStatus) &&
    isHealthDetailed(attemptHealthBody) &&
    isVideoDetailed(attemptVideoBody) &&
    !hasRuntime(attemptHealthBody) &&
    !hasRuntime(attemptVideoBody)
  ) {
    warnings.push(
      "Media server does not report runtime/encoder stats (older Cap build): those cards are hidden and values are derived from /health and /video/status where possible",
    );
  }

  const snapshot = success?.snapshot ?? null;
  const fieldCoverage = buildFieldCoverage(successHealthBody, successVideoBody, snapshot);
  const found = fieldCoverage.filter((entry) => entry.found).length;

  return {
    generatedAt,
    fetchedAt: success?.at ?? null,
    lastPollAt: state?.lastPollAt ?? null,
    lastSuccessfulPollAt: state?.lastSuccessfulPollAt ?? null,
    lastError: state?.lastError ?? null,
    authenticated: {
      health: healthAuthenticated,
      video: videoAuthenticated,
    },
    warnings,
    health: success
      ? {
          httpStatus: successHealthCapture?.httpStatus ?? null,
          body: successHealthBody,
          statusOnly: isHealthStatusOnly(successHealthBody),
          authenticated: healthDetailAuthenticated(successHealthBody),
        }
      : null,
    video: success
      ? {
          httpStatus: successVideoCapture?.httpStatus ?? null,
          body: successVideoBody,
          unauthorized: isVideoUnauthorized(successVideoCapture?.httpStatus ?? null),
          authenticated: videoDetailAuthenticated(successVideoBody, successVideoCapture?.httpStatus ?? null),
        }
      : null,
    lastAttempt,
    fieldCoverage,
    coverageSummary: {
      total: fieldCoverage.length,
      found,
      missing: fieldCoverage.length - found,
    },
    snapshot,
  };
}
