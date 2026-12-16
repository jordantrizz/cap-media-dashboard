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
  const videoRuntime = asObject(field(videoObj, "runtime"));
  // /health carries the runtime report for authenticated callers; /video/status
  // only includes it alongside the jobs list when the secret header is present.
  const runtime = healthRuntime ?? videoRuntime;
  const videoResources = asObject(field(videoObj, "resources"));
  // Prefer /health's system block and fall back to /video/status resources.
  const resourceValue = (key: string): unknown => field(system, key) ?? field(videoResources, key);
  const slots = asObject(field(runtime, "slots"));
  const videoSlots = asObject(field(slots, "video"));
  const directVideoSlots = asObject(field(slots, "directVideo"));
  const probeSlots = asObject(field(slots, "probe"));
  const audioSlots = asObject(field(slots, "audio"));
  const totals = asObject(field(runtime, "jobTotals"));
  const probeWorkers = asObject(field(runtime, "probeWorkers"));
  const mediaEngine = asObject(field(healthObj, "mediaEngine"));
  const videoEncoder = asObject(field(healthObj, "videoEncoder"));
  const nvenc = asObject(field(videoEncoder, "nvenc"));
  const nvencLastAttempt = asObject(field(nvenc, "lastAttempt"));

  const activeVideoProcesses = int(field(videoObj, "activeVideoProcesses"));
  const configuredMax = int(resourceValue("configuredMax"));
  const effectiveMax = int(resourceValue("effectiveMax"));
  // Runtime slots are nested per operation pool; keep the old flat shape as a fallback.
  const runtimeSlotsActive = int(field(videoSlots, "active")) ?? int(field(slots, "active"));
  const runtimeSlotsMax = int(field(videoSlots, "max")) ?? int(field(slots, "max"));
  const runtimeSlotsEffectiveMax =
    int(field(videoSlots, "effectiveMax")) ?? int(field(slots, "effectiveMax"));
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
    process_uptime_s:
      int(field(system, "processUptimeSeconds")) ?? int(field(runtime, "processUptimeSeconds")),
    status: normalizeStatus(field(healthObj, "status")),
    active_jobs: int(field(runtime, "activeJobs")) ?? activeVideoProcesses,
    jobs_in_memory: int(field(runtime, "jobsInMemory")),
    slots_active: activeVideoProcesses ?? runtimeSlotsActive,
    slots_max: int(field(videoObj, "maxConcurrentVideoProcesses")) ?? runtimeSlotsMax ?? configuredMax,
    slots_effective_max:
      int(field(videoObj, "effectiveMaxVideoProcesses")) ?? runtimeSlotsEffectiveMax ?? effectiveMax,
    can_accept: boolInt(field(videoObj, "canAcceptNewVideoProcess")),
    cpu_pressure: num(resourceValue("cpuPressure")),
    memory_pressure: num(resourceValue("memoryPressure")),
    host_mem_total_mb: hostMemTotalMb,
    host_mem_free_mb: hostMemFreeMb,
    host_mem_usage_percent: hostMemUsagePercent,
    load_1m: num(resourceValue("loadAvg1m")),
    load_5m: num(field(system, "loadAvg5m")),
    load_15m: num(field(system, "loadAvg15m")),
    host_cpu_count: int(resourceValue("hostCpuCount")),
    host_uptime_s: int(field(system, "uptimeSeconds")),
    cpu_count: int(resourceValue("cpuCount")),
    rss_mb: num(resourceValue("processRssMB")),
    heap_mb: num(resourceValue("processHeapMB")),
    container_mem_mb: num(resourceValue("containerMemoryUsageMB")),
    container_mem_working_set_mb: num(resourceValue("containerMemoryWorkingSetMB")),
    container_mem_cache_mb: num(resourceValue("containerMemoryReclaimableCacheMB")),
    container_mem_limit_mb: num(resourceValue("containerMemoryLimitMB")),
    throttle_reason: str(resourceValue("throttleReason")),
    configured_max: configuredMax,
    direct_video_active:
      int(field(videoObj, "activeDirectVideoProcesses")) ?? int(field(directVideoSlots, "active")),
    direct_video_max:
      int(field(videoObj, "maxConcurrentDirectVideoProcesses")) ?? int(field(directVideoSlots, "max")),
    probe_active:
      int(field(videoObj, "activeProbeProcesses")) ?? int(field(probeSlots, "active")),
    probe_max: int(field(probeSlots, "max")),
    probe_workers_running:
      int(field(probeWorkers, "running")) ?? int(field(runtime, "probeWorkers")),
    probe_workers_idle: int(field(probeWorkers, "idle")),
    probe_workers_waiting: int(field(probeWorkers, "waiting")),
    audio_active: int(field(audioSlots, "active")),
    audio_max: int(field(audioSlots, "max")),
    media_engine_available: boolInt(field(mediaEngine, "available")),
    media_engine_name: str(field(mediaEngine, "name")),
    media_engine_version: str(field(mediaEngine, "version")),
    video_encoder_active: str(field(videoEncoder, "active")) ?? str(field(videoEncoder, "encoder")),
    nvenc_attempts: int(field(nvenc, "attempts")),
    nvenc_fallbacks: int(field(nvenc, "fallbacks")),
    nvenc_last_fallback: boolInt(field(nvencLastAttempt, "fellBack")),
    active_subprocesses: int(field(runtime, "activeSubprocesses")),
    background_tasks: int(field(runtime, "backgroundTasks")),
    in_flight_requests: int(field(runtime, "inFlightRequests")),
    draining: boolInt(field(runtime, "draining")),
    totals_created: int(field(totals, "created")),
    totals_completed: int(field(totals, "completed")),
    totals_errored: int(field(totals, "errored")),
    totals_cancelled: int(field(totals, "cancelled")),
    totals_expired: int(field(totals, "expired")),
  };
}

export interface NormalizerFieldSpec {
  field: keyof SnapshotRecord;
  paths: string[];
  derived?: string;
}

/**
 * Every raw path the normalizer looks at, in preference order. The diagnostics
 * endpoint walks this list against the last raw payloads so missing upstream
 * fields are visible instead of silently turning into null snapshot columns.
 */
export const NORMALIZER_FIELD_SPECS: NormalizerFieldSpec[] = [
  { field: "ts", paths: [], derived: "local poll timestamp" },
  { field: "instance_id", paths: ["video.instanceId", "health.instanceId"] },
  { field: "pid", paths: ["video.pid", "health.pid"] },
  { field: "process_uptime_s", paths: ["health.system.processUptimeSeconds", "health.runtime.processUptimeSeconds", "video.runtime.processUptimeSeconds"] },
  { field: "status", paths: ["health.status"] },
  { field: "active_jobs", paths: ["health.runtime.activeJobs", "video.runtime.activeJobs", "video.activeVideoProcesses"] },
  { field: "jobs_in_memory", paths: ["health.runtime.jobsInMemory", "video.runtime.jobsInMemory"] },
  { field: "slots_active", paths: ["video.activeVideoProcesses", "health.runtime.slots.video.active", "video.runtime.slots.video.active", "health.runtime.slots.active", "video.runtime.slots.active"] },
  { field: "slots_max", paths: ["video.maxConcurrentVideoProcesses", "health.runtime.slots.video.max", "video.runtime.slots.video.max", "health.runtime.slots.max", "video.runtime.slots.max", "video.resources.configuredMax", "health.system.configuredMax"] },
  { field: "slots_effective_max", paths: ["video.effectiveMaxVideoProcesses", "health.runtime.slots.video.effectiveMax", "video.runtime.slots.video.effectiveMax", "health.runtime.slots.effectiveMax", "video.runtime.slots.effectiveMax", "video.resources.effectiveMax", "health.system.effectiveMax"] },
  { field: "can_accept", paths: ["video.canAcceptNewVideoProcess"] },
  { field: "cpu_pressure", paths: ["health.system.cpuPressure", "video.resources.cpuPressure"] },
  { field: "memory_pressure", paths: ["health.system.memoryPressure", "video.resources.memoryPressure"] },
  { field: "host_mem_total_mb", paths: ["health.system.totalMemoryMB"] },
  { field: "host_mem_free_mb", paths: ["health.system.freeMemoryMB"] },
  { field: "host_mem_usage_percent", paths: ["health.system.memoryUsagePercent"], derived: "derived from totalMemoryMB and freeMemoryMB when omitted" },
  { field: "load_1m", paths: ["health.system.loadAvg1m", "video.resources.loadAvg1m"] },
  { field: "load_5m", paths: ["health.system.loadAvg5m"] },
  { field: "load_15m", paths: ["health.system.loadAvg15m"] },
  { field: "host_cpu_count", paths: ["health.system.hostCpuCount", "video.resources.hostCpuCount"] },
  { field: "host_uptime_s", paths: ["health.system.uptimeSeconds"] },
  { field: "cpu_count", paths: ["health.system.cpuCount", "video.resources.cpuCount"] },
  { field: "rss_mb", paths: ["health.system.processRssMB", "video.resources.processRssMB"] },
  { field: "heap_mb", paths: ["health.system.processHeapMB", "video.resources.processHeapMB"] },
  { field: "container_mem_mb", paths: ["health.system.containerMemoryUsageMB", "video.resources.containerMemoryUsageMB"] },
  { field: "container_mem_working_set_mb", paths: ["health.system.containerMemoryWorkingSetMB", "video.resources.containerMemoryWorkingSetMB"] },
  { field: "container_mem_cache_mb", paths: ["health.system.containerMemoryReclaimableCacheMB", "video.resources.containerMemoryReclaimableCacheMB"] },
  { field: "container_mem_limit_mb", paths: ["health.system.containerMemoryLimitMB", "video.resources.containerMemoryLimitMB"] },
  { field: "throttle_reason", paths: ["health.system.throttleReason", "video.resources.throttleReason"] },
  { field: "configured_max", paths: ["health.system.configuredMax", "video.resources.configuredMax"] },
  { field: "direct_video_active", paths: ["video.activeDirectVideoProcesses", "health.runtime.slots.directVideo.active", "video.runtime.slots.directVideo.active"] },
  { field: "direct_video_max", paths: ["video.maxConcurrentDirectVideoProcesses", "health.runtime.slots.directVideo.max", "video.runtime.slots.directVideo.max"] },
  { field: "probe_active", paths: ["video.activeProbeProcesses", "health.runtime.slots.probe.active", "video.runtime.slots.probe.active"] },
  { field: "probe_max", paths: ["health.runtime.slots.probe.max", "video.runtime.slots.probe.max"] },
  { field: "probe_workers_running", paths: ["health.runtime.probeWorkers.running", "video.runtime.probeWorkers.running", "health.runtime.probeWorkers", "video.runtime.probeWorkers"] },
  { field: "probe_workers_idle", paths: ["health.runtime.probeWorkers.idle", "video.runtime.probeWorkers.idle"] },
  { field: "probe_workers_waiting", paths: ["health.runtime.probeWorkers.waiting", "video.runtime.probeWorkers.waiting"] },
  { field: "audio_active", paths: ["health.runtime.slots.audio.active", "video.runtime.slots.audio.active"] },
  { field: "audio_max", paths: ["health.runtime.slots.audio.max", "video.runtime.slots.audio.max"] },
  { field: "media_engine_available", paths: ["health.mediaEngine.available"] },
  { field: "media_engine_name", paths: ["health.mediaEngine.name"] },
  { field: "media_engine_version", paths: ["health.mediaEngine.version"] },
  { field: "video_encoder_active", paths: ["health.videoEncoder.active", "health.videoEncoder.encoder"] },
  { field: "nvenc_attempts", paths: ["health.videoEncoder.nvenc.attempts"] },
  { field: "nvenc_fallbacks", paths: ["health.videoEncoder.nvenc.fallbacks"] },
  { field: "nvenc_last_fallback", paths: ["health.videoEncoder.nvenc.lastAttempt.fellBack"] },
  { field: "active_subprocesses", paths: ["health.runtime.activeSubprocesses", "video.runtime.activeSubprocesses"] },
  { field: "background_tasks", paths: ["health.runtime.backgroundTasks", "video.runtime.backgroundTasks"] },
  { field: "in_flight_requests", paths: ["health.runtime.inFlightRequests", "video.runtime.inFlightRequests"] },
  { field: "draining", paths: ["health.runtime.draining", "video.runtime.draining"] },
  { field: "totals_created", paths: ["health.runtime.jobTotals.created", "video.runtime.jobTotals.created"] },
  { field: "totals_completed", paths: ["health.runtime.jobTotals.completed", "video.runtime.jobTotals.completed"] },
  { field: "totals_errored", paths: ["health.runtime.jobTotals.errored", "video.runtime.jobTotals.errored"] },
  { field: "totals_cancelled", paths: ["health.runtime.jobTotals.cancelled", "video.runtime.jobTotals.cancelled"] },
  { field: "totals_expired", paths: ["health.runtime.jobTotals.expired", "video.runtime.jobTotals.expired"] },
];

export interface FieldCoverageEntry {
  field: keyof SnapshotRecord;
  found: boolean;
  path: string | null;
  value: unknown;
  checkedPaths: string[];
  normalized: unknown;
  derived?: string;
}

function valueAtPath(health: Obj | null, video: Obj | null, path: string): unknown {
  const parts = path.split(".");
  const root = parts.shift();
  let current: unknown = root === "health" ? health : root === "video" ? video : undefined;
  for (const part of parts) {
    const obj = asObject(current);
    if (!obj || !(part in obj)) return undefined;
    current = obj[part];
  }
  return current;
}

export function buildFieldCoverage(
  health: unknown,
  video: unknown,
  snapshot: SnapshotRecord | null,
): FieldCoverageEntry[] {
  const healthObj = asObject(health);
  const videoObj = asObject(video);
  return NORMALIZER_FIELD_SPECS.map((spec) => {
    if (spec.field === "ts") {
      return {
        field: spec.field,
        found: snapshot !== null,
        path: spec.derived ?? null,
        value: snapshot ? snapshot.ts : null,
        checkedPaths: [],
        normalized: snapshot ? snapshot.ts : null,
        derived: spec.derived,
      };
    }
    let found = false;
    let matchedPath: string | null = null;
    let matchedValue: unknown = null;
    for (const path of spec.paths) {
      const value = valueAtPath(healthObj, videoObj, path);
      if (value !== undefined && value !== null) {
        found = true;
        matchedPath = path;
        matchedValue = value;
        break;
      }
    }
    const entry: FieldCoverageEntry = {
      field: spec.field,
      found,
      path: matchedPath,
      value: matchedValue,
      checkedPaths: spec.paths,
      normalized: snapshot ? snapshot[spec.field] : null,
    };
    if (spec.derived) entry.derived = spec.derived;
    return entry;
  });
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
