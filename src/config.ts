export interface Config {
  mediaServerUrl: string;
  mediaServerSecret: string;
  pollIntervalSeconds: number;
  retentionDays: number;
  port: number;
  databasePath: string;
  importTotal?: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function parsePositiveNumber(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new ConfigError(`${name} must be a positive number`);
  }
  return value;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 8080;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new ConfigError("PORT must be an integer between 1 and 65535");
  }
  return value;
}

function parseOptionalPositiveInt(name: string, raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${name} must be a positive integer`);
  }
  return value;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const mediaServerUrl = (env.MEDIA_SERVER_URL?.trim() || "http://cap-media-server:3456").replace(/\/+$/, "");
  try {
    const parsed = new URL(mediaServerUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw new ConfigError("MEDIA_SERVER_URL must be a valid http(s) URL");
  }

  const mediaServerSecret = env.MEDIA_SERVER_WEBHOOK_SECRET?.trim();
  if (!mediaServerSecret) {
    throw new ConfigError("MEDIA_SERVER_WEBHOOK_SECRET is required");
  }

  return {
    mediaServerUrl,
    mediaServerSecret,
    pollIntervalSeconds: parsePositiveNumber("POLL_INTERVAL_SECONDS", env.POLL_INTERVAL_SECONDS, 5),
    retentionDays: parsePositiveNumber("RETENTION_DAYS", env.RETENTION_DAYS, 14),
    port: parsePort(env.PORT),
    databasePath: env.DATABASE_PATH?.trim() || "/data/dashboard.db",
    importTotal: parseOptionalPositiveInt("IMPORT_TOTAL", env.IMPORT_TOTAL),
  };
}
