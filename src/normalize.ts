import type { JobUpsertInput, SnapshotRecord } from "./db";
import { TERMINAL_PHASES } from "./db";

type Obj = Record<string, unknown>;

function asObject(value: unknown): Obj | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : null;
}

function str(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function int(value: unknown): number | null {
  const n = num(value);
  return n === null ? null : Math.trunc(n);
}

function boolInt(value: unknown): number | null {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === 1 || value === 0) return value;
  if (value === "true") return 1;
  if (value === "false") return 0;
  return null;
}

function normalizeStatus(value: unknown): string {
  const s = str(value)?.toLowerCase();
  if (s === "ok" || s === "degraded" || s === "draining") return s;
  return "degraded";
}

function field(obj: Obj | null, key: string): unknown {
  return obj ? obj[key] : undefined;
}

export function normalizeStatusValue(value: unknown): string {
  return normalizeStatus(value);
}

export function normalizeSnapshot(health: unknown, video: unknown, ts: number): SnapshotRecord {
  const healthObj = asObject(health);
  const videoObj = asObject(video);
  const system = asObject(field(healthObj, "system"));
  const healthRuntime = asObject(field(healthObj, "runtime"));
  const videoResources = asObject(field(videoObj, "resources"));
  const resourceValue = (key: string): unknown => field(videoResources, key) ?? field(system, key);
  const slots = asObject(field(healthRuntime, "slots"));
  const totals = asObject(field(healthRuntime, "jobTotals"));

  const activeVideoProcesses = int(field(videoObj, "activeVideoProcesses"));
  const configuredMax = int(resourceValue("configuredMax"));
  const effectiveMax = int(resourceValue("effectiveMax"));
  const runtimeSlotsActive = int(field(slots, "active"));
  const runtimeSlotsMax = int(field(slots, "max"));
  const runtimeSlotsEffectiveMax = int(field(slots, "effectiveMax"));
  const hostMemTotalMb = num(field(system, "totalMemoryMB"));
  const hostMemFreeMb = num(field(system, "freeMemoryMB"));
  let hostMemUsagePercent = num(field(system, "memoryUsagePercent"));
  if (hostMemUsagePercent === null && hostMemTotalMb !== null && hostMemFreeMb !== null && hostMemTotalMb > 0) {
    hostMemUsagePercent = Math.max(0, Math.min(100, ((hostMemTotalMb - hostMemFreeMb) / hostMemTotalMb) * 100));
  }

  return {
    ts,
    instance_id: str(field(videoObj, "instanceId")) ?? str(field(healthObj, "instanceId")),
    pid: int(field(videoObj, "pid")) ?? int(field(healthObj, "pid")),
    process_uptime_s: int(field(system, "processUptimeSeconds")),
    status: normalizeStatus(field(healthObj, "status")),
    active_jobs: int(field(healthRuntime, "activeJobs")) ?? activeVideoProcesses,
    jobs_in_memory: int(field(healthRuntime, "jobsInMemory")),
    slots_active: activeVideoProcesses ?? runtimeSlotsActive,
    slots_max: int(field(videoObj, "maxConcurrentVideoProcesses")) ?? runtimeSlotsMax ?? configuredMax,
    slots_effective_max: int(field(videoObj, "effectiveMaxVideoProcesses")) ?? runtimeSlotsEffectiveMax ?? effectiveMax,
    can_accept: boolInt(field(videoObj, "canAcceptNewVideoProcess")),
    cpu_pressure: num(resourceValue("cpuPressure")),
    memory_pressure: num(resourceValue("memoryPressure")),
    host_mem_total_mb: hostMemTotalMb,
    host_mem_free_mb: hostMemFreeMb,
    host_mem_usage_percent: hostMemUsagePercent,
    load_1m: num(resourceValue("loadAvg1m")),
    rss_mb: num(resourceValue("processRssMB")),
    container_mem_mb: num(resourceValue("containerMemoryUsageMB")),
    container_mem_limit_mb: num(resourceValue("containerMemoryLimitMB")),
    throttle_reason: str(resourceValue("throttleReason")),
    totals_created: int(field(totals, "created")),
    totals_completed: int(field(totals, "completed")),
    totals_errored: int(field(totals, "errored")),
    totals_cancelled: int(field(totals, "cancelled")),
    totals_expired: int(field(totals, "expired")),
  };
}

export function terminalPhaseFor(phase: unknown): string | null {
  const value = str(phase)?.toLowerCase();
  if (value && TERMINAL_PHASES.has(value)) return value;
  return null;
}

export function normalizeJobs(video: unknown, instanceId: string | null): JobUpsertInput[] {
  const videoObj = asObject(video);
  const rawJobs = field(videoObj, "jobs");
  if (!Array.isArray(rawJobs)) return [];

  const jobs: JobUpsertInput[] = [];
  for (const raw of rawJobs) {
    const obj = asObject(raw);
    if (!obj) continue;
    const jobId = str(field(obj, "jobId"));
    if (!jobId) continue;
    const phase = str(field(obj, "phase"));
    const finalPhase = terminalPhaseFor(phase);
    const updatedAt = int(field(obj, "updatedAt"));
    jobs.push({
      job_id: jobId,
      video_id: str(field(obj, "videoId")),
      instance_id: instanceId,
      created_at: int(field(obj, "createdAt")),
      updated_at: updatedAt,
      phase,
      progress: num(field(obj, "progress")),
      final_phase: finalPhase,
      finished_at: finalPhase ? updatedAt : null,
      error: str(field(obj, "error")),
    });
  }
  return jobs;
}
