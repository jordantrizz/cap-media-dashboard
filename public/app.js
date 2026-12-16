function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

(() => {
  "use strict";

  const REFRESH_MS = 5000;
  const $ = (id) => document.getElementById(id);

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
    setText("memory-pressure", formatPercent(s.memory_pressure));
    setText("rss-mb", s.rss_mb === null || s.rss_mb === undefined ? "—" : `${formatNumber(s.rss_mb, 1)} MB`);
    if (s.container_mem_mb === null || s.container_mem_mb === undefined) {
      setText("container-memory", "—");
    } else {
      const limit = s.container_mem_limit_mb === null || s.container_mem_limit_mb === undefined
        ? "—"
        : `${formatNumber(s.container_mem_limit_mb, 0)} MB`;
      setText("container-memory", `${formatNumber(s.container_mem_mb, 0)} MB / ${limit}`);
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

  function renderImport(stats) {
    const s = stats || {};
    setText("completed-last-hour", formatNumber(s.completed));
    setText("completed-today", formatNumber(s.completedToday));
    setText("error-rate", formatPercent(s.errorRate));
    if (s.etaSeconds === null || s.etaSeconds === undefined) {
      setText("eta-display", "Set IMPORT_TOTAL to estimate");
    } else {
      setText("eta-display", formatUptime(s.etaSeconds));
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

  async function fetchJson(url) {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
    return response.json();
  }

  async function refresh() {
    try {
      const [nowData, stats] = await Promise.all([
        fetchJson("/api/now"),
        fetchJson("/api/stats?range=1h"),
      ]);
      renderHeader(nowData);
      renderCapacity(nowData.snapshot);
      renderJobs(nowData.activeJobs);
      renderImport(stats);
      setHidden("error-banner", true);

      const eventsResponse = await fetchJson("/api/events?limit=50");
      renderEvents(eventsResponse.events);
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
