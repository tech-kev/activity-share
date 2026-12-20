import express from 'express';
import session from 'express-session';
import path from 'node:path';
import fs from 'node:fs';
import { config } from './config.js';
import { sessionSecret } from './db/index.js';
import { BetterSqliteSessionStore } from './db/sessionStore.js';
import { createAuthRouter } from './routes/auth.js';
import { createOidcApiRouter, createOidcBrowserRouter } from './routes/oidc.js';
import { settingsRouter } from './routes/settings.js';
import { uploadRouter } from './routes/upload.js';
import { defaultPhotosRouter } from './routes/defaultPhotos.js';
import { komootRouter } from './routes/komoot.js';
import { loadOidcSettings, type OidcSettings } from './auth/oidcSettings.js';
import { OidcClient, type OidcClientOptions } from './auth/oidcClient.js';

export interface AppOptions {
  oidcSettings?: OidcSettings;
  oidcClientOptions?: OidcClientOptions;
}

export function createApp(options: AppOptions = {}): express.Express {
  const oidcSettings = options.oidcSettings ?? loadOidcSettings();
  const oidcClient = new OidcClient(oidcSettings, options.oidcClientOptions);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.use(
    session({
      name: config.sessionCookieName,
      secret: sessionSecret,
      resave: false,
      saveUninitialized: false,
      store: new BetterSqliteSessionStore(),
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        // Secure, sobald die Anfrage über HTTPS kommt (hinter NPM via X-Forwarded-Proto).
        // Direkter Zugriff per http://<ip>:<port> funktioniert weiterhin.
        secure: 'auto',
        maxAge: config.sessionMaxAgeMs,
      },
    }),
  );

  // API-Routes
  app.use('/api/auth', createAuthRouter(oidcSettings, oidcClient));
  if (oidcSettings.enabled) {
    app.use('/api/auth/oidc', createOidcApiRouter());
    app.use('/auth/oidc', createOidcBrowserRouter(oidcSettings, oidcClient));
  }
  app.use('/api/settings', settingsRouter);
  app.use('/api/upload', uploadRouter);
  app.use('/api/default-photos', defaultPhotosRouter);
  app.use('/api/komoot', komootRouter);

  // Statisch: Uploads + Default-Photos
  app.use('/uploads', express.static(config.uploadsDir, { maxAge: '7d' }));
  if (fs.existsSync(config.defaultPhotosDir)) {
    app.use('/default-photos', express.static(config.defaultPhotosDir, { maxAge: '7d' }));
  }

  // Health
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, version: '0.1.0' });
  });

  // Frontend statisch ausliefern (in Produktion)
  if (config.isProd && fs.existsSync(config.frontendDist)) {
    app.use(express.static(config.frontendDist, { index: false, maxAge: '7d' }));
    app.get('*', (req, res, next) => {
      if (
        req.path.startsWith('/api/') ||
        req.path.startsWith('/uploads/') ||
        req.path.startsWith('/auth/')
      ) {
        next();
        return;
      }
      res.sendFile(path.join(config.frontendDist, 'index.html'));
    });
  }

  // Generic error handler
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Interner Serverfehler';
    // eslint-disable-next-line no-console
    console.error('[error]', err);
    res.status(500).json({ error: message });
  });

  return app;
}
