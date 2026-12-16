function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

(() => {
  "use strict";

  const REFRESH_MS = 5000;
  const NOT_REPORTED = "not reported";
  const $ = (id) => document.getElementById(id);

  function setText(id, value) {
    const el = $(id);
    if (!el) return;
    el.textContent = value;
    el.classList.toggle("not-reported", value === NOT_REPORTED);
  }

  function formatTime(ts) {
    if (!ts) return NOT_REPORTED;
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return NOT_REPORTED;
    return date.toLocaleString();
  }

  function yesNo(value) {
    if (value === true) return "yes";
    if (value === false) return "no";
    return NOT_REPORTED;
  }

  function renderJson(id, value) {
    const el = $(id);
    if (!el) return;
    if (value === null || value === undefined) {
      el.textContent = NOT_REPORTED;
      el.classList.add("not-reported");
      return;
    }
    el.classList.remove("not-reported");
    el.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  }

  function formatStatus(capture) {
    if (!capture) return "no data";
    if (capture.httpStatus === null || capture.httpStatus === undefined) {
      return capture.ok ? "no status" : "request failed";
    }
    const status = `HTTP ${capture.httpStatus}`;
    if (capture.httpStatus === 401) return `${status} unauthorized`;
    return capture.ok ? `${status} ok` : `${status} failed`;
  }

  function setBadge(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.className = `badge status-${tone}`;
  }

  function renderWarnings(warnings) {
    const banner = $("debug-warnings");
    if (!banner) return;
    if (!Array.isArray(warnings) || warnings.length === 0) {
      banner.classList.add("hidden");
      banner.textContent = "";
      return;
    }
    banner.classList.remove("hidden");
    banner.innerHTML = warnings.map((warning) => `<div>${escapeHtml(warning)}</div>`).join("");
  }

  function renderCoverage(entries) {
    const body = $("coverage-body");
    if (!body) return;
    if (!Array.isArray(entries) || entries.length === 0) {
      body.innerHTML = '<tr><td colspan="5" class="muted">No successful poll yet.</td></tr>';
      return;
    }
    body.innerHTML = entries
      .map((entry) => {
        const rawValue =
          entry.value === null || entry.value === undefined
            ? NOT_REPORTED
            : typeof entry.value === "object"
              ? JSON.stringify(entry.value)
              : String(entry.value);
        const storedValue =
          entry.normalized === null || entry.normalized === undefined
            ? NOT_REPORTED
            : typeof entry.normalized === "object"
              ? JSON.stringify(entry.normalized)
              : String(entry.normalized);
        const foundBadge = entry.found
          ? '<span class="badge status-ok">found</span>'
          : '<span class="badge status-unreachable">missing</span>';
        const path = entry.found && entry.path ? escapeHtml(entry.path) : NOT_REPORTED;
        return `<tr>
          <td><code>${escapeHtml(entry.field)}</code></td>
          <td>${foundBadge}</td>
          <td>${path}</td>
          <td>${escapeHtml(rawValue)}</td>
          <td>${escapeHtml(storedValue)}</td>
        </tr>`;
      })
      .join("");
  }

  function render(report) {
    setText("debug-fetched-at", formatTime(report.fetchedAt));
    setText("debug-last-poll", formatTime(report.lastPollAt));

    renderWarnings(report.warnings);

    const errorBanner = $("debug-error");
    if (errorBanner) {
      if (report.lastError) {
        errorBanner.textContent = `Last poll error: ${report.lastError}`;
        errorBanner.classList.remove("hidden");
      } else {
        errorBanner.textContent = "";
        errorBanner.classList.add("hidden");
      }
    }

    const auth = report.authenticated || {};
    setText(
      "debug-auth-summary",
      `/health authenticated: ${yesNo(auth.health)} · /video/status authenticated: ${yesNo(auth.video)}`,
    );

    if (report.health) {
      setBadge(
        "health-http-status",
        report.health.statusOnly ? `${formatStatus(report.health)} · only {status}` : formatStatus(report.health),
        report.health.statusOnly ? "degraded" : "ok",
      );
      renderJson("health-json", report.health.body);
    } else {
      setBadge("health-http-status", "no successful poll", "unreachable");
      renderJson("health-json", null);
    }

    if (report.video) {
      setBadge(
        "video-http-status",
        report.video.unauthorized ? `${formatStatus(report.video)} · unauthorized` : formatStatus(report.video),
        report.video.unauthorized ? "unreachable" : "ok",
      );
      renderJson("video-json", report.video.body);
    } else {
      setBadge("video-http-status", "no successful poll", "unreachable");
      renderJson("video-json", null);
    }

    const attempt = report.lastAttempt;
    if (attempt) {
      const errorText = attempt.error ? ` · error: ${attempt.error}` : "";
      setText("attempt-meta", `Attempt at ${formatTime(attempt.at)}${errorText}`);
      setBadge(
        "attempt-health-status",
        attempt.health.statusOnly ? `${formatStatus(attempt.health)} · only {status}` : formatStatus(attempt.health),
        attempt.health.ok ? (attempt.health.statusOnly ? "degraded" : "ok") : "unreachable",
      );
      renderJson("attempt-health-json", attempt.health.body);
      setBadge(
        "attempt-video-status",
        attempt.video.unauthorized ? `${formatStatus(attempt.video)} · unauthorized` : formatStatus(attempt.video),
        attempt.video.ok ? "ok" : "unreachable",
      );
      renderJson("attempt-video-json", attempt.video.body);
    } else {
      setText("attempt-meta", NOT_REPORTED);
      setBadge("attempt-health-status", "no data", "waiting");
      setBadge("attempt-video-status", "no data", "waiting");
      renderJson("attempt-health-json", null);
      renderJson("attempt-video-json", null);
    }

    const summary = report.coverageSummary || { found: 0, total: 0 };
    setText("coverage-summary", `${summary.found} / ${summary.total} found`);
    renderCoverage(report.fieldCoverage);
    renderJson("snapshot-json", report.snapshot);
  }

  async function refresh() {
    try {
      const response = await fetch("/api/debug", { headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`/api/debug returned HTTP ${response.status}`);
      render(await response.json());
    } catch (error) {
      const banner = $("debug-error");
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
