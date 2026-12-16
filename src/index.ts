import { ConfigError, loadConfig } from "./config";
import { openDatabase } from "./db";
import { createPoller } from "./poller";
import { createApp } from "./app";

if (import.meta.main) {
  try {
    const config = loadConfig();
    const db = openDatabase(config.databasePath);
    const poller = createPoller({ db, config });
    const app = createApp({ db, getPollerState: () => poller.state, importTotal: config.importTotal });
    poller.start();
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

export { createApp } from "./app";
export { loadConfig } from "./config";
export { openDatabase } from "./db";
export { createPoller, pollOnce, fetchMediaServer } from "./poller";
