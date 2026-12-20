/**
 * Startet die App in-process gegen eine temporäre Datenbank.
 * Wichtig: DATA_DIR muss gesetzt sein, bevor src/config.ts geladen wird,
 * deshalb werden App-Module hier nur dynamisch importiert.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-share-test-'));
process.env.DATA_DIR = dataDir;
process.env.UPLOADS_DIR = path.join(dataDir, 'uploads');
process.env.DEFAULT_PHOTOS_DIR = path.join(dataDir, 'default-photos');
process.env.NODE_ENV = 'test';

export interface RunningApp {
  origin: string;
  port: number;
  close(): Promise<void>;
}

export async function startApp(env: Record<string, string> = {}, opts: { port?: number } = {}): Promise<RunningApp> {
  const { createApp } = await import('../../src/app.js');
  const { loadOidcSettings } = await import('../../src/auth/oidcSettings.js');

  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;

  const settings = loadOidcSettings({ APP_BASE_URL: origin, ...env } as NodeJS.ProcessEnv);
  const app = createApp({
    oidcSettings: settings,
    oidcClientOptions: { retryCooldownMs: 0, timeoutSeconds: 2 },
  });
  server.on('request', app);

  return {
    origin,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Einfacher Browser mit Cookie-Speicher, folgt Redirects nicht automatisch. */
export class Browser {
  cookies = new Map<string, string>();
  lastSetCookie: string[] = [];

  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) {
      headers.set('Cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    }
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    this.lastSetCookie = res.headers.getSetCookie();
    for (const c of this.lastSetCookie) {
      const [pair] = c.split(';');
      const idx = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, idx).trim(), pair!.slice(idx + 1).trim());
    }
    return res;
  }

  get(url: string, init: RequestInit = {}): Promise<Response> {
    return this.request(url, init);
  }

  post(url: string, body?: unknown, init: RequestInit = {}): Promise<Response> {
    return this.request(url, {
      ...init,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  get sid(): string | undefined {
    return this.cookies.get('activity-share.sid');
  }
}
