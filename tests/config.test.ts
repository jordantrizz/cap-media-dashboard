import { describe, expect, test } from "bun:test";
import { ConfigError, loadConfig } from "../src/config";

describe("loadConfig", () => {
  test("applies defaults with a required secret", () => {
    const config = loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: "test-secret" });
    expect(config).toEqual({
      mediaServerUrl: "http://cap-media-server:3456",
      mediaServerSecret: "test-secret",
      pollIntervalSeconds: 5,
      retentionDays: 14,
      port: 8080,
      databasePath: "/data/dashboard.db",
      importTotal: undefined,
    });
  });

  test("accepts overrides and trims trailing slash from URL", () => {
    const config = loadConfig({
      MEDIA_SERVER_URL: "https://media.example.test:9000/",
      MEDIA_SERVER_WEBHOOK_SECRET: "another-secret",
      POLL_INTERVAL_SECONDS: "10",
      RETENTION_DAYS: "30",
      PORT: "9090",
      DATABASE_PATH: "/tmp/dashboard.db",
      IMPORT_TOTAL: "250",
    });
    expect(config.mediaServerUrl).toBe("https://media.example.test:9000");
    expect(config.pollIntervalSeconds).toBe(10);
    expect(config.retentionDays).toBe(30);
    expect(config.port).toBe(9090);
    expect(config.databasePath).toBe("/tmp/dashboard.db");
    expect(config.importTotal).toBe(250);
  });

  test("rejects a missing secret without echoing any environment value", () => {
    let caught: unknown;
    try {
      loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: "   " });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    expect(String(caught)).toContain("MEDIA_SERVER_WEBHOOK_SECRET is required");
  });

  test("rejects an invalid URL", () => {
    expect(() =>
      loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: "s", MEDIA_SERVER_URL: "ftp://example.test" }),
    ).toThrow("MEDIA_SERVER_URL must be a valid http(s) URL");
  });

  test("rejects invalid numeric values", () => {
    expect(() => loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: "s", POLL_INTERVAL_SECONDS: "0" })).toThrow(
      "POLL_INTERVAL_SECONDS must be a positive number",
    );
    expect(() => loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: "s", RETENTION_DAYS: "nope" })).toThrow(
      "RETENTION_DAYS must be a positive number",
    );
    expect(() => loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: "s", PORT: "70000" })).toThrow(
      "PORT must be an integer between 1 and 65535",
    );
    expect(() => loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: "s", IMPORT_TOTAL: "1.5" })).toThrow(
      "IMPORT_TOTAL must be a positive integer",
    );
  });

  test("never includes the secret value in validation errors", () => {
    const secret = "super-secret-value-123";
    try {
      loadConfig({ MEDIA_SERVER_WEBHOOK_SECRET: secret, PORT: "bad" });
    } catch (error) {
      expect(String(error)).not.toContain(secret);
    }
  });
});
