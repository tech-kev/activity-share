import { Router, type Request } from 'express';
import bcrypt from 'bcrypt';
import * as oidc from 'openid-client';
import { oidcRepo, userRepo } from '../db/index.js';
import { establishSession, requireAuth } from '../middleware/auth.js';
import type { OidcSettings } from '../auth/oidcSettings.js';
import type { OidcClient } from '../auth/oidcClient.js';
import { appBaseUrl } from '../auth/baseUrl.js';

const BCRYPT_ROUNDS = 12;
const MIN_PASSWORD_LENGTH = 8;

export function createAuthRouter(oidcSettings: OidcSettings, oidcClient: OidcClient): Router {
  const authRouter = Router();

  authRouter.get('/status', (req, res) => {
    const userId = req.session.userId;
    const user = userId ? userRepo.getById(userId) : undefined;
    res.json({
      setupComplete: userRepo.exists(),
      authenticated: Boolean(user),
      username: user?.username ?? null,
      authMethod: user ? (req.session.authMethod ?? 'password') : null,
      oidc: {
        enabled: oidcSettings.enabled,
        buttonLabel: oidcSettings.buttonLabel,
        only: oidcSettings.enabled && oidcSettings.only,
        linked: user && oidcSettings.enabled ? oidcRepo.listForUser(user.id).length > 0 : false,
      },
    });
  });

  authRouter.post('/setup', async (req, res) => {
    if (userRepo.exists()) {
      res.status(409).json({ error: 'Setup wurde bereits abgeschlossen' });
      return;
    }
    const { password } = req.body ?? {};
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({ error: `Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben` });
      return;
    }
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const id = userRepo.create(hash);
    await establishSession(req, { userId: id, authMethod: 'password' });
    res.json({ ok: true });
  });

  // Passwort-Login bleibt immer der Notfallzugang, auch bei OIDC_ONLY=true
  // (dann blendet nur die Oberfläche das Formular aus, Notweg: /login?local=1).
  authRouter.post('/login', async (req, res) => {
    const { password } = req.body ?? {};
    if (typeof password !== 'string') {
      res.status(400).json({ error: 'Passwort fehlt' });
      return;
    }
    const user = userRepo.getFirst();
    if (!user) {
      res.status(400).json({ error: 'Es existiert noch kein Account. Bitte Setup durchführen.' });
      return;
    }
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      res.status(401).json({ error: 'Falsches Passwort' });
      return;
    }
    await establishSession(req, { userId: user.id, authMethod: 'password' });
    res.json({ ok: true });
  });

  authRouter.post('/logout', (req, res) => {
    const redirect = rpLogoutUrl(req, oidcSettings, oidcClient);
    req.session.destroy(() => {
      res.json(redirect ? { ok: true, redirect } : { ok: true });
    });
  });

  authRouter.post('/password', requireAuth, async (req, res) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400).json({ error: 'Aktuelles und neues Passwort sind erforderlich' });
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({ error: `Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben` });
      return;
    }
    const user = userRepo.getFirst();
    if (!user || !req.session.userId || user.id !== req.session.userId) {
      res.status(401).json({ error: 'Nicht angemeldet' });
      return;
    }
    const ok = await bcrypt.compare(currentPassword, user.password_hash);
    if (!ok) {
      res.status(401).json({ error: 'Aktuelles Passwort ist falsch' });
      return;
    }
    const hash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    userRepo.updatePassword(user.id, hash);
    res.json({ ok: true });
  });

  return authRouter;
}

/**
 * RP-initiated Logout bei Authentik, nur mit OIDC_RP_LOGOUT=true und nur für
 * Sitzungen, die über OIDC entstanden sind. Ab Werk wird nur lokal abgemeldet.
 */
function rpLogoutUrl(req: Request, settings: OidcSettings, oidcClient: OidcClient): string | undefined {
  if (!settings.enabled || !settings.rpLogout) return undefined;
  if (req.session.authMethod !== 'oidc' || !req.session.idToken) return undefined;
  const config = oidcClient.current;
  if (!config?.serverMetadata().end_session_endpoint) return undefined;
  try {
    return oidc
      .buildEndSessionUrl(config, {
        id_token_hint: req.session.idToken,
        post_logout_redirect_uri: `${appBaseUrl(req, settings)}/login`,
      })
      .href;
  } catch {
    return undefined;
  }
}
