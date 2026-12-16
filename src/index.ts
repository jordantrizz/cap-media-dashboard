import { Hono } from "hono";
import { ConfigError, loadConfig } from "./config";

export function createApp(): Hono {
  const app = new Hono();

  app.get("/healthz", (c) => c.json({ status: "ok" }));

  return app;
}

if (import.meta.main) {
  try {
    const config = loadConfig();
    const app = createApp();
    Bun.serve({ port: config.port, fetch: app.fetch });
    console.log(`cap-media-dashboard listening on port ${config.port}`);
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`Configuration error: ${error.message}`);
      process.exit(1);
    }
    throw error;
  }
}
