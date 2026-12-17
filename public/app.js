function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

(() => {
  "use strict";

  const REFRESH_MS = 5000;
  const NOT_REPORTED = "not reported";
  const $ = (id) => document.getElementById(id);
  const charts = {};

  function isMissing(value) {
    return value === null || value === undefined || Number.isNaN(Number(value));
  }

  function hasValue(value) {
    if (value === null || value === undefined) return false;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value === "string") return value.length > 0;
    return true;
  }

  function formatNumber(value, digits = 0) {
    if (isMissing(value)) return NOT_REPORTED;
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });
  }

  function formatDecimal(value, digits = 2) {
    if (isMissing(value)) return NOT_REPORTED;
    return Number(value).toFixed(digits);
  }

  function formatPercent(value) {
    if (isMissing(value)) return NOT_REPORTED;
    const n = Number(value);
    const pct = n >= 0 && n <= 1 ? n * 100 : n;
    return `${pct.toFixed(0)}%`;
  }

  function formatPctValue(value, digits = 1) {
    if (isMissing(value)) return NOT_REPORTED;
    return `${Number(value).toFixed(digits)}%`;
  }

  function pressureToPercent(value) {
    if (isMissing(value)) return null;
    const n = Number(value);
    return n <= 1 ? n * 100 : n;
  }

  function clampPercent(value) {
    if (isMissing(value)) return 0;
    return Math.max(0, Math.min(100, Number(value)));
  }

  function formatMb(value, digits = 0) {
    if (isMissing(value)) return NOT_REPORTED;
    return `${formatNumber(value, digits)} MB`;
  }

  function formatUptime(seconds) {
    if (isMissing(seconds) || !Number.isFinite(Number(seconds))) return NOT_REPORTED;
    let s = Math.max(0, Math.floor(Number(seconds)));
    const days = Math.floor(s / 86400);
    s %= 86400;
    const hours = Math.floor(s / 3600);
    s %= 3600;
    const minutes = Math.floor(s / 60);
    if (days > 0) return `${days}d ${hours}h ${minutes}m`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m`;
    return `${s}s`;
  }

  function formatDuration(ms) {
    if (isMissing(ms) || !Number.isFinite(Number(ms))) return NOT_REPORTED;
    const totalSeconds = Math.max(0, Math.round(Number(ms) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
  }

  function formatTime(ts) {
    if (!ts) return NOT_REPORTED;
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return NOT_REPORTED;
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function formatMinutes(minutes) {
    if (isMissing(minutes) || !Number.isFinite(Number(minutes))) return NOT_REPORTED;
    return `${Number(minutes).toFixed(1)}m`;
  }

  function setText(id, value) {
    const el = $(id);
    if (!el) return;
    el.textContent = value;
    el.classList.toggle("not-reported", value === NOT_REPORTED);
  }

  function setHidden(id, hidden) {
    const el = $(id);
    if (el) el.classList.toggle("hidden", hidden);
  }

  function setBar(id, percent, warnAt, rejectAt) {
    const el = $(id);
    if (!el) return;
    const value = clampPercent(percent);
    el.style.width = `${value}%`;
    el.classList.remove("warn", "crit");
    if (percent === null || percent === undefined || Number.isNaN(Number(percent))) return;
    if (rejectAt !== undefined && value >= rejectAt) el.classList.add("crit");
    else if (warnAt !== undefined && value >= warnAt) el.classList.add("warn");
  }

  function renderHeader(data) {
    const snapshot = data.snapshot;
    const state = data.state || {};
    const badge = $("status-badge");
    let status = "waiting";
    if (snapshot) status = state.unreachable ? "unreachable" : snapshot.status || "degraded";
    if (badge) {
      badge.textContent = status;
      badge.className = `badge status-${status}`;
    }
    setText("instance-uptime", formatUptime(snapshot ? snapshot.process_uptime_s : null));
    setText("last-poll", formatTime(state.lastPollAt || (snapshot ? snapshot.ts : null)));

    const warning = $("restart-warning");
    if (warning) {
      if (state.restartRecent && state.lastRestartAt) {
        const detail = state.lastRestartDetail ? ` (${state.lastRestartDetail})` : "";
        warning.textContent = `Media server restarted at ${formatTime(state.lastRestartAt)}${detail}`;
        warning.classList.remove("hidden");
      } else {
        warning.classList.add("hidden");
      }
    }
  }

  function renderResources(snapshot) {
    const s = snapshot || {};
    setText("host-load-1m", formatDecimal(s.load_1m, 2));
    setText("host-load-5m", formatDecimal(s.load_5m, 2));
    setText("host-load-15m", formatDecimal(s.load_15m, 2));
    setText("host-cores", formatNumber(s.host_cpu_count));
    const perCore =
      s.load_1m !== null && s.load_1m !== undefined && Number(s.host_cpu_count) > 0
        ? (Number(s.load_1m) / Number(s.host_cpu_count)) * 100
        : null;
    setText("host-load-per-core", formatPctValue(perCore));
    setText("host-uptime", formatUptime(s.host_uptime_s));

    const hostTotal = s.host_mem_total_mb;
    const hostFree = s.host_mem_free_mb;
    let hostPct =
      s.host_mem_usage_percent !== null && s.host_mem_usage_percent !== undefined
        ? Number(s.host_mem_usage_percent)
        : hostTotal !== null && hostTotal !== undefined && hostFree !== null && hostFree !== undefined && Number(hostTotal) > 0
          ? ((Number(hostTotal) - Number(hostFree)) / Number(hostTotal)) * 100
          : null;
    if (hostPct !== null) hostPct = Math.max(0, Math.min(100, hostPct));
    setText("host-memory-percent", formatPctValue(hostPct));
    setBar("host-memory-bar", hostPct);
    if (hostTotal === null || hostTotal === undefined) {
      setText("host-memory", NOT_REPORTED);
    } else {
      const used =
        hostFree !== null && hostFree !== undefined
          ? Math.max(0, Number(hostTotal) - Number(hostFree))
          : hostPct !== null
            ? (Number(hostTotal) * hostPct) / 100
            : null;
      setText("host-memory", `${formatMb(used)} / ${formatMb(hostTotal)} used`);
    }

    const cpuPct = pressureToPercent(s.cpu_pressure);
    setText("container-cpu-percent", formatPctValue(cpuPct));
    const cpuCount = hasValue(s.cpu_count) ? Number(s.cpu_count) : null;
    const hostCpuCount = hasValue(s.host_cpu_count) ? Number(s.host_cpu_count) : null;
    const noCpuLimit =
      cpuCount !== null && hostCpuCount !== null && hostCpuCount > 0 && cpuCount === hostCpuCount;
    setBar("container-cpu-bar", cpuPct, noCpuLimit ? undefined : 80, noCpuLimit ? undefined : 95);
    if (cpuCount === null) {
      setText("container-cpu-limit", NOT_REPORTED);
    } else if (noCpuLimit) {
      setText("container-cpu-limit", `no CPU limit, ${formatNumber(hostCpuCount)} host cores`);
    } else {
      setText("container-cpu-limit", `${formatNumber(cpuCount)} CPU${cpuCount === 1 ? "" : "s"}`);
    }
    setHidden("container-cpu-throttle-tick", noCpuLimit);
    setHidden("container-cpu-reject-tick", noCpuLimit);
    setText("container-cpu-label-start", "0%");
    setText("container-cpu-label-mid", noCpuLimit ? "of host CPU" : "80% throttle");
    setText("container-cpu-label-end", noCpuLimit ? "100%" : "95% reject");

    const workingSet = hasValue(s.container_mem_working_set_mb)
      ? Number(s.container_mem_working_set_mb)
      : hasValue(s.container_mem_mb)
        ? Number(s.container_mem_mb)
        : null;
    const limit = hasValue(s.container_mem_limit_mb) ? Number(s.container_mem_limit_mb) : null;
    const hostMemTotal = hasValue(s.host_mem_total_mb) ? Number(s.host_mem_total_mb) : null;
    const noMemoryLimit = limit !== null && limit <= 0;
    let memPct = null;
    if (noMemoryLimit) {
      memPct =
        workingSet !== null && hostMemTotal !== null && hostMemTotal > 0
          ? (workingSet / hostMemTotal) * 100
          : null;
    } else if (workingSet !== null && limit !== null && limit > 0) {
      memPct = (workingSet / limit) * 100;
    } else {
      memPct = pressureToPercent(s.memory_pressure);
    }
    if (memPct !== null) memPct = Math.max(0, Math.min(100, memPct));
    setText("container-memory-percent", formatPctValue(memPct));
    setBar("container-memory-bar", memPct, noMemoryLimit ? undefined : 85, noMemoryLimit ? undefined : 90);
    if (noMemoryLimit) {
      setText(
        "container-memory-detail",
        workingSet !== null ? `${formatMb(workingSet)} working set · no limit set` : "no limit set",
      );
    } else if (workingSet !== null && limit !== null) {
      setText("container-memory-detail", `${formatMb(workingSet)} / ${formatMb(limit)} limit`);
    } else if (workingSet !== null) {
      setText("container-memory-detail", formatMb(workingSet));
    } else {
      setText("container-memory-detail", NOT_REPORTED);
    }
    setHidden("container-memory-throttle-tick", noMemoryLimit);
    setHidden("container-memory-reject-tick", noMemoryLimit);
    setText("container-memory-label-start", "0%");
    setText("container-memory-label-mid", noMemoryLimit ? "of host memory" : "85% throttle");
    setText("container-memory-label-end", noMemoryLimit ? "100%" : "90% reject");
    setText("container-memory-cache", formatMb(s.container_mem_cache_mb));
    setText("container-rss", formatMb(s.rss_mb));
    setText("container-heap", formatMb(s.heap_mb));
  }

  function renderCapacity(snapshot) {
    const s = snapshot || {};
    setText("slots-active", formatNumber(s.slots_active));
    setText("slots-effective-max", formatNumber(s.slots_effective_max));
    const configured =
      s.configured_max !== null && s.configured_max !== undefined && Number(s.configured_max) > 0
        ? s.configured_max
        : s.slots_max;
    setText("slots-configured-max", formatNumber(configured));
    setText("throttle-reason", s.throttle_reason || "none");
    setText("direct-video-active", formatNumber(s.direct_video_active));
    setText("direct-video-max", formatNumber(s.direct_video_max));
    const probeActivePresent = hasValue(s.probe_active);
    const probeMaxPresent = hasValue(s.probe_max);
    const probeWorkersPresent = hasValue(s.probe_workers_running);
    setText("probe-active", formatNumber(s.probe_active));
    setText("probe-max", formatNumber(s.probe_max));
    setHidden("probe-max-part", !probeMaxPresent);
    if (probeWorkersPresent) {
      let workers = `${formatNumber(s.probe_workers_running)} running · ${formatNumber(s.probe_workers_idle)} idle`;
      if (Number(s.probe_workers_waiting) > 0) {
        workers += ` · ${formatNumber(s.probe_workers_waiting)} waiting`;
      }
      setText("probe-workers", workers);
    } else {
      setText("probe-workers", NOT_REPORTED);
    }
    setHidden("probe-workers-line", !probeWorkersPresent);
    setHidden("card-probe", !(probeActivePresent || probeMaxPresent || probeWorkersPresent));
    setText("audio-active", formatNumber(s.audio_active));
    setText("audio-max", formatNumber(s.audio_max));
    const audioPresent = hasValue(s.audio_active) || hasValue(s.audio_max);
    setHidden("card-audio", !audioPresent);
    const capacityIncomplete = !audioPresent || !probeMaxPresent || !probeWorkersPresent;
    setHidden("capacity-note", !capacityIncomplete);
    const anyCapacity =
      hasValue(s.slots_active) ||
      hasValue(s.slots_effective_max) ||
      hasValue(s.direct_video_active) ||
      hasValue(s.direct_video_max) ||
      probeActivePresent ||
      probeMaxPresent ||
      audioPresent;
    setHidden("capacity-section", !anyCapacity);
  }

  function encoderLabel(active) {
    if (!active) return NOT_REPORTED;
    const name = String(active);
    const lower = name.toLowerCase();
    if (lower === "nvenc") return `NVENC (hardware · ${name})`;
    if (lower === "capcodec") return `capcodec (hardware · ${name})`;
    if (
      lower.includes("nvenc") ||
      lower.includes("videotoolbox") ||
      lower.includes("vaapi") ||
      lower.includes("qsv") ||
      lower.includes("amf")
    ) {
      return `${name} (hardware)`;
    }
    if (lower === "libx264" || lower === "libx265") return `${name} (software)`;
    return `${name} (software)`;
  }

  function renderEngine(snapshot) {
    const s = snapshot || {};
    const engineAvailable =
      s.media_engine_available === null || s.media_engine_available === undefined
        ? NOT_REPORTED
        : s.media_engine_available
          ? "Available"
          : "Unavailable";
    setText("engine-available", engineAvailable);
    setText("engine-name", s.media_engine_name || NOT_REPORTED);
    setText("engine-version", s.media_engine_version || NOT_REPORTED);
    setText("video-encoder", encoderLabel(s.video_encoder_active));
    if (s.nvenc_attempts !== null && s.nvenc_attempts !== undefined) {
      let stats = `NVENC attempts: ${formatNumber(s.nvenc_attempts)} · fallbacks: ${formatNumber(s.nvenc_fallbacks ?? 0)}`;
      if (s.nvenc_last_fallback === 1) stats += " · last attempt fell back";
      setText("nvenc-stats", stats);
    } else {
      setText("nvenc-stats", NOT_REPORTED);
    }
    const mediaEnginePresent =
      hasValue(s.media_engine_available) ||
      hasValue(s.media_engine_name) ||
      hasValue(s.media_engine_version);
    const encoderPresent =
      hasValue(s.video_encoder_active) ||
      hasValue(s.nvenc_attempts) ||
      hasValue(s.nvenc_fallbacks) ||
      hasValue(s.nvenc_last_fallback);
    setHidden("card-media-engine", !mediaEnginePresent);
    setHidden("card-video-encoder", !encoderPresent);
    setHidden("engine-note", mediaEnginePresent && encoderPresent);
    setHidden("engine-section", !(mediaEnginePresent || encoderPresent));
  }

  function renderInternals(snapshot) {
    const s = snapshot || {};
    const activeSubprocesses = hasValue(s.active_subprocesses);
    const backgroundTasks = hasValue(s.background_tasks);
    const inFlightRequests = hasValue(s.in_flight_requests);
    const jobsInMemory = hasValue(s.jobs_in_memory);
    const drainingPresent =
      s.draining === 1 || s.draining === true || s.draining === 0 || s.draining === false;
    setText("active-subprocesses", formatNumber(s.active_subprocesses));
    setText("background-tasks", formatNumber(s.background_tasks));
    setText("in-flight-requests", formatNumber(s.in_flight_requests));
    setText("jobs-in-memory", formatNumber(s.jobs_in_memory));
    setText(
      "draining-flag",
      s.draining === 1 || s.draining === true
        ? "draining"
        : s.draining === 0 || s.draining === false
          ? "not draining"
          : NOT_REPORTED,
    );
    setHidden("card-active-subprocesses", !activeSubprocesses);
    setHidden("card-background-tasks", !backgroundTasks);
    setHidden("card-in-flight-requests", !inFlightRequests);
    setHidden("card-jobs-in-memory", !jobsInMemory);
    setHidden("card-draining", !drainingPresent);
    const internalsIncomplete =
      !activeSubprocesses || !backgroundTasks || !inFlightRequests || !jobsInMemory || !drainingPresent;
    setHidden("internals-note", !internalsIncomplete);
    setHidden(
      "internals-section",
      !(activeSubprocesses || backgroundTasks || inFlightRequests || jobsInMemory || drainingPresent),
    );
  }

  function renderTotals(snapshot) {
    const s = snapshot || {};
    setText("totals-created", formatNumber(s.totals_created));
    setText("totals-completed", formatNumber(s.totals_completed));
    setText("totals-errored", formatNumber(s.totals_errored));
    setText("totals-cancelled", formatNumber(s.totals_cancelled));
    setText("totals-expired", formatNumber(s.totals_expired));
    const derived = s.totals_derived === 1 || s.totals_derived === true;
    setHidden("totals-source", !derived);
  }

  function renderJobs(jobs) {
    const body = $("active-jobs-body");
    if (!body) return;
    if (!Array.isArray(jobs) || jobs.length === 0) {
      body.innerHTML = '<tr><td colspan="6" class="muted">No active jobs.</td></tr>';
      return;
    }
    body.innerHTML = jobs.map((job) => {
      const rawProgress = job.progress === null || job.progress === undefined ? null : Number(job.progress);
      const percent = rawProgress === null ? null : Math.max(0, Math.min(100, rawProgress));
      const progressLabel = percent === null ? NOT_REPORTED : `${formatNumber(percent, 1)}%`;
      const fillWidth = percent === null ? 0 : percent;
      const rowClass = job.stalling ? ' class="stalling"' : "";
      const stallText = job.stalling ? ' <span class="badge neutral">stalling</span>' : "";
      return `<tr${rowClass}>
        <td>${escapeHtml(job.videoId || job.jobId)}</td>
        <td>${escapeHtml(job.phase || NOT_REPORTED)}</td>
        <td><div class="progress"><div class="progress-track"><div class="progress-fill" style="width:${fillWidth}%"></div></div><span class="${percent === null ? "not-reported" : ""}">${escapeHtml(progressLabel)}</span></div></td>
        <td>${escapeHtml(formatMinutes(job.ageMinutes))}</td>
        <td>${escapeHtml(formatMinutes(job.minutesSinceUpdate))}${stallText}</td>
        <td>${escapeHtml(job.error || "")}</td>
      </tr>`;
    }).join("");
  }

  function renderThroughput(stats) {
    const s = stats || {};
    setText("completed-last-hour", formatNumber(s.completed));
    setText("completed-today", formatNumber(s.completedToday));
    setText("error-rate", formatPercent(s.errorRate));
    setText("average-duration", formatDuration(s.averageDurationMs));
    setText("p95-duration", formatDuration(s.p95DurationMs));
  }

  function renderEvents(events) {
    const list = $("events-list");
    if (!list) return;
    if (!Array.isArray(events) || events.length === 0) {
      list.innerHTML = '<li class="muted">No events recorded.</li>';
      return;
    }
    list.innerHTML = events.map((event) => {
      const detail = event.detail ? ` — ${escapeHtml(event.detail)}` : "";
      return `<li><span class="badge neutral">${escapeHtml(event.kind)}</span><span>${escapeHtml(formatTime(event.ts))}</span><span>${detail}</span></li>`;
    }).join("");
  }

  function chartTime(ts) {
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function upsertChart(canvasId, config) {
    const ChartCtor = window.Chart;
    if (!ChartCtor) return;
    const canvas = $(canvasId);
    if (!canvas) return;
    if (charts[canvasId]) {
      charts[canvasId].data = config.data;
      charts[canvasId].options = config.options;
      charts[canvasId].update("none");
    } else {
      charts[canvasId] = new ChartCtor(canvas, config);
    }
  }

  function baseChartConfig(labels, datasets, unit) {
    return {
      type: "line",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { labels: { boxWidth: 12 } },
        },
        scales: {
          x: { ticks: { maxTicksLimit: 8 } },
          y: { beginAtZero: true, title: { display: Boolean(unit), text: unit || "" } },
        },
      },
    };
  }

  function containerMemoryPercentPoint(point) {
    const workingSet = point.containerMemWorkingSetMb;
    const limit = point.containerMemLimitMb;
    const hostTotal = point.hostMemTotalMb;
    if (hasValue(workingSet) && hasValue(limit) && Number(limit) > 0) {
      return (Number(workingSet) / Number(limit)) * 100;
    }
    if (
      hasValue(workingSet) &&
      hasValue(limit) &&
      Number(limit) <= 0 &&
      hasValue(hostTotal) &&
      Number(hostTotal) > 0
    ) {
      return (Number(workingSet) / Number(hostTotal)) * 100;
    }
    return pressureToPercent(point.memoryPressure);
  }

  function renderCharts(history, completedHistory) {
    const points = history && Array.isArray(history.points) ? history.points : [];
    const labels = points.map((p) => chartTime(p.ts));

    upsertChart(
      "chart-cpu",
      baseChartConfig(
        labels,
        [
          {
            label: "Host load / core %",
            data: points.map((p) =>
              p.load1m !== null && p.load1m !== undefined && Number(p.hostCpuCount) > 0
                ? (Number(p.load1m) / Number(p.hostCpuCount)) * 100
                : null,
            ),
            borderColor: "#2563eb",
            backgroundColor: "#2563eb",
            tension: 0.2,
          },
          {
            label: "Container CPU %",
            data: points.map((p) => pressureToPercent(p.cpuPressure)),
            borderColor: "#b45309",
            backgroundColor: "#b45309",
            tension: 0.2,
          },
        ],
        "%",
      ),
    );

    upsertChart(
      "chart-memory",
      baseChartConfig(
        labels,
        [
          {
            label: "Host memory %",
            data: points.map((p) => (p.hostMemUsagePercent === null || p.hostMemUsagePercent === undefined ? null : Number(p.hostMemUsagePercent))),
            borderColor: "#2563eb",
            backgroundColor: "#2563eb",
            tension: 0.2,
          },
          {
            label: "Container memory %",
            data: points.map((p) => containerMemoryPercentPoint(p)),
            borderColor: "#b45309",
            backgroundColor: "#b45309",
            tension: 0.2,
          },
          {
            label: "Throttle 85%",
            data: points.map(() => 85),
            borderColor: "#b91c1c",
            backgroundColor: "transparent",
            borderDash: [6, 4],
            pointRadius: 0,
            fill: false,
            tension: 0,
          },
        ],
        "%",
      ),
    );

    upsertChart(
      "chart-load",
      baseChartConfig(
        labels,
        [
          { label: "Load 1m", data: points.map((p) => p.load1m), borderColor: "#2563eb", backgroundColor: "#2563eb", tension: 0.2 },
          { label: "Load 5m", data: points.map((p) => p.load5m), borderColor: "#15803d", backgroundColor: "#15803d", tension: 0.2 },
          { label: "Load 15m", data: points.map((p) => p.load15m), borderColor: "#7c3aed", backgroundColor: "#7c3aed", tension: 0.2 },
        ],
        "load",
      ),
    );

    const completedPoints = completedHistory && Array.isArray(completedHistory.points) ? completedHistory.points : [];
    upsertChart(
      "chart-completed",
      baseChartConfig(
        completedPoints.map((p) => chartTime(p.ts)),
        [
          { label: "Completed", data: completedPoints.map((p) => p.completed), borderColor: "#15803d", backgroundColor: "rgba(21,128,61,0.15)", fill: true, tension: 0.2 },
          { label: "Errored", data: completedPoints.map((p) => p.errored), borderColor: "#b91c1c", backgroundColor: "rgba(185,28,28,0.12)", tension: 0.2 },
        ],
        "jobs per hour",
      ),
    );
  }

  async function fetchJson(url) {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
    return response.json();
  }

  async function refresh() {
    try {
      const [nowData, stats, history, completedHistory, eventsResponse] = await Promise.all([
        fetchJson("/api/now"),
        fetchJson("/api/stats?range=1h"),
        fetchJson("/api/history?range=1h"),
        fetchJson("/api/history?range=7d"),
        fetchJson("/api/events?limit=50"),
      ]);
      renderHeader(nowData);
      renderResources(nowData.snapshot);
      renderCapacity(nowData.snapshot);
      renderEngine(nowData.snapshot);
      renderInternals(nowData.snapshot);
      renderTotals(nowData.snapshot);
      renderJobs(nowData.activeJobs);
      renderThroughput(stats);
      renderCharts(history, completedHistory);
      renderEvents(eventsResponse.events);
      setHidden("error-banner", true);
    } catch (error) {
      const banner = $("error-banner");
      if (banner) {
        banner.textContent = `Refresh failed: ${error instanceof Error ? error.message : String(error)}`;
        banner.classList.remove("hidden");
      }
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    refresh();
    setInterval(refresh, REFRESH_MS);
  });
})();
