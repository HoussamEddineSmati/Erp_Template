import { loadEnvFiles, probeApiLive, probeDbLive, probeWebLive } from './env.js';

export async function setup(): Promise<void> {
  loadEnvFiles();

  const [apiLive, webLive, dbLive] = await Promise.all([
    probeApiLive(),
    probeWebLive(),
    probeDbLive(),
  ]);

  process.env.__ERP_API_LIVE = apiLive ? '1' : '0';
  process.env.__ERP_WEB_LIVE = webLive ? '1' : '0';
  process.env.__ERP_DB_LIVE = dbLive ? '1' : '0';
}
