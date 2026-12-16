function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

(() => {
  "use strict";

  const REFRESH_MS = 5000;
  const $ = (id) => document.getElementById(id);
  const charts = {};
  let importFormDirty = false;

  function formatNumber(value, digits = 0) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits });
  }

  function formatPercent(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
    const n = Number(value);
    const pct = n >= 0 && n <= 1 ? n * 100 : n;
    return `${pct.toFixed(0)}%`;
  }

  function formatUptime(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) return "—";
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

  function formatTime(ts) {
    if (!ts) return "—";
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function formatMinutes(minutes) {
    if (minutes === null || minutes === undefined || !Number.isFinite(Number(minutes))) return "—";
    return `${Number(minutes).toFixed(1)}m`;
  }

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value;
  }

  function setHidden(id, hidden) {
    const el = $(id);
    if (el) el.classList.toggle("hidden", hidden);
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
    setText("server-status-text", snapshot ? snapshot.status || "—" : "—");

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

  function renderCapacity(snapshot) {
    const s = snapshot || {};
    setText("slots-active", snapshot ? formatNumber(s.slots_active) : "—");
    setText("slots-effective-max", snapshot ? formatNumber(s.slots_effective_max) : "—");
    setText("slots-configured-max", snapshot ? formatNumber(s.slots_max) : "—");
    setText("throttle-reason", s.throttle_reason || "none");
    setText("cpu-pressure", formatPercent(s.cpu_pressure));
    setText("load-1m", s.load_1m === null || s.load_1m === undefined ? "—" : Number(s.load_1m).toFixed(2));
    setText("memory-pressure", formatPercent(s.host_mem_usage_percent));
    setText("rss-mb", s.rss_mb === null || s.rss_mb === undefined ? "—" : `${formatNumber(s.rss_mb, 1)} MB`);
    setText(
      "host-memory-free",
      s.host_mem_free_mb === null || s.host_mem_free_mb === undefined
        ? "—"
        : `${formatNumber(s.host_mem_free_mb, 0)} MB`,
    );
    if (s.host_mem_total_mb === null || s.host_mem_total_mb === undefined) {
      setText("host-memory", "—");
    } else {
      const total = Number(s.host_mem_total_mb);
      const used = s.host_mem_free_mb !== null && s.host_mem_free_mb !== undefined
        ? Math.max(0, total - Number(s.host_mem_free_mb))
        : s.host_mem_usage_percent !== null && s.host_mem_usage_percent !== undefined
          ? (total * Number(s.host_mem_usage_percent)) / 100
          : null;
      const usedText = used === null ? "—" : `${formatNumber(used, 0)} MB`;
      setText("host-memory", `${usedText} / ${formatNumber(total, 0)} MB (${formatPercent(s.host_mem_usage_percent)})`);
    }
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
      const progressLabel = percent === null ? "—" : `${formatNumber(percent, 1)}%`;
      const fillWidth = percent === null ? 0 : percent;
      const rowClass = job.stalling ? ' class="stalling"' : "";
      const stallText = job.stalling ? ' <span class="badge neutral">stalling</span>' : "";
      return `<tr${rowClass}>
        <td>${escapeHtml(job.videoId || job.jobId)}</td>
        <td>${escapeHtml(job.phase || "—")}</td>
        <td><div class="progress"><div class="progress-track"><div class="progress-fill" style="width:${fillWidth}%"></div></div><span>${escapeHtml(progressLabel)}</span></div></td>
        <td>${escapeHtml(formatMinutes(job.ageMinutes))}</td>
        <td>${escapeHtml(formatMinutes(job.minutesSinceUpdate))}${stallText}</td>
        <td>${escapeHtml(job.error || "")}</td>
      </tr>`;
    }).join("");
  }

  function formatDateTimeLocal(ts) {
    if (ts === null || ts === undefined) return "";
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function showImportMessage(message, isError) {
    const el = $("import-form-message");
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("error", Boolean(isError));
  }

  function syncImportForm(stats) {
    if (importFormDirty) return;
    const totalInput = $("import-total-input");
    const startedInput = $("import-started-input");
    if (totalInput) totalInput.value = stats.importTotal === null || stats.importTotal === undefined ? "" : String(stats.importTotal);
    if (startedInput) startedInput.value = formatDateTimeLocal(stats.importStartedAt);
  }

  function renderImport(stats) {
    const s = stats || {};
    setText("completed-last-hour", formatNumber(s.completed));
    setText("completed-today", formatNumber(s.completedToday));
    setText("error-rate", formatPercent(s.errorRate));

    const fill = $("import-progress-fill");
    const hasImport = s.importTotal !== null && s.importTotal !== undefined;
    if (hasImport) {
      const percent = Math.max(0, Math.min(100, Number(s.importPercent || 0)));
      if (fill) fill.style.width = `${percent}%`;
      setText("import-progress-percent", `${percent.toFixed(1)}%`);
      setText(
        "import-progress-text",
        `${formatNumber(s.importCompleted)} of ${formatNumber(s.importTotal)} completed, ${formatNumber(s.importRemaining)} remaining`,
      );
      if (s.importRemaining === 0) {
        setText("eta-display", "Complete");
      } else if (s.etaSeconds === null || s.etaSeconds === undefined) {
        setText("eta-display", "Waiting for throughput");
      } else {
        setText("eta-display", formatUptime(s.etaSeconds));
      }
    } else {
      if (fill) fill.style.width = "0%";
      setText("import-progress-percent", "—");
      setText("import-progress-text", "No import total set");
      setText("eta-display", "Set IMPORT_TOTAL to estimate");
    }
    syncImportForm(s);
  }

  async function saveImport(event) {
    event.preventDefault();
    const totalInput = $("import-total-input");
    const startedInput = $("import-started-input");
    const rawTotal = totalInput ? totalInput.value.trim() : "";
    const total = Number(rawTotal);
    if (!rawTotal || !Number.isInteger(total) || total <= 0) {
      showImportMessage("Enter a positive whole number for total videos.", true);
      return;
    }
    let startedAt = null;
    if (startedInput && startedInput.value) {
      const ms = new Date(startedInput.value).getTime();
      if (Number.isNaN(ms)) {
        showImportMessage("Enter a valid start time.", true);
        return;
      }
      startedAt = ms;
    }
    try {
      const response = await fetch("/api/import", {
        method: "PUT",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ total, startedAt }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      importFormDirty = false;
      await refresh();
      showImportMessage("Import settings saved.", false);
    } catch (error) {
      showImportMessage(error instanceof Error ? error.message : String(error), true);
    }
  }

  async function clearImport() {
    try {
      const response = await fetch("/api/import", {
        method: "PUT",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ total: null }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      importFormDirty = false;
      await refresh();
      showImportMessage("Import cleared.", false);
    } catch (error) {
      showImportMessage(error instanceof Error ? error.message : String(error), true);
    }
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

  function toPercent(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return null;
    const n = Number(value);
    return n <= 1 ? n * 100 : n;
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

  function renderCharts(history, completedHistory) {
    const points = history && Array.isArray(history.points) ? history.points : [];
    const labels = points.map((p) => chartTime(p.ts));
    upsertChart(
      "chart-jobs-slots",
      baseChartConfig(
        labels,
        [
          { label: "Active jobs", data: points.map((p) => p.activeJobs), borderColor: "#2563eb", backgroundColor: "#2563eb", tension: 0.2 },
          { label: "Slots active", data: points.map((p) => p.slotsActive), borderColor: "#15803d", backgroundColor: "#15803d", tension: 0.2 },
          { label: "Slots effective max", data: points.map((p) => p.slotsEffectiveMax), borderColor: "#7c3aed", backgroundColor: "#7c3aed", tension: 0.2 },
        ],
        "count",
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

    upsertChart(
      "chart-pressure",
      baseChartConfig(
        labels,
        [
          { label: "CPU pressure %", data: points.map((p) => toPercent(p.cpuPressure)), borderColor: "#b45309", backgroundColor: "#b45309", tension: 0.2 },
          { label: "Host memory pressure %", data: points.map((p) => toPercent(p.hostMemUsagePercent)), borderColor: "#2563eb", backgroundColor: "#2563eb", tension: 0.2 },
        ],
        "%",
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
      renderCapacity(nowData.snapshot);
      renderJobs(nowData.activeJobs);
      renderImport(stats);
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
    const form = $("import-form");
    if (form) form.addEventListener("submit", saveImport);
    const clearButton = $("import-clear-button");
    if (clearButton) clearButton.addEventListener("click", clearImport);
    for (const id of ["import-total-input", "import-started-input"]) {
      const input = $(id);
      if (input) input.addEventListener("input", () => { importFormDirty = true; });
    }
    refresh();
    setInterval(refresh, REFRESH_MS);
  });
})();
