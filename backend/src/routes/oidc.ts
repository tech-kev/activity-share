import { Router, type Request, type Response } from 'express';
import * as oidc from 'openid-client';
import { normalizeIssuer, oidcRepo, userRepo } from '../db/index.js';
import { establishSession, requireAuth } from '../middleware/auth.js';
import type { OidcSettings } from '../auth/oidcSettings.js';
import type { OidcClient } from '../auth/oidcClient.js';
import { appBaseUrl, OIDC_CALLBACK_PATH } from '../auth/baseUrl.js';

/** Wie lange ein begonnener Login gültig bleibt. */
const FLOW_MAX_AGE_MS = 10 * 60 * 1000;

/** Fehlercodes, die das Frontend in deutsche Meldungen übersetzt. */
export type OidcErrorCode =
  | 'unavailable'
  | 'config'
  | 'state'
  | 'denied'
  | 'failed'
  | 'no_account'
  | 'group'
  | 'taken';

function fail(res: Response, mode: 'login' | 'link', code: OidcErrorCode): void {
  const target = mode === 'link' ? '/settings' : '/login';
  res.redirect(303, `${target}?oidc_error=${code}`);
}

function saveSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
}

/** Browser-Routen des OIDC-Flows: /auth/oidc/login und /auth/oidc/callback. */
export function createOidcBrowserRouter(settings: OidcSettings, oidcClient: OidcClient): Router {
  const router = Router();

  router.get('/login', async (req, res, next) => {
    const mode: 'login' | 'link' = req.query.link === '1' ? 'link' : 'login';
    try {
      if (mode === 'link' && !req.session.userId) {
        res.redirect(303, '/login');
        return;
      }
      if (settings.misconfigured) return fail(res, mode, 'config');

      let config: oidc.Configuration;
      try {
        config = await oidcClient.getConfiguration();
      } catch {
        return fail(res, mode, 'unavailable');
      }

      const codeVerifier = oidc.randomPKCECodeVerifier();
      const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      req.session.oidcFlow = { state, nonce, codeVerifier, mode, createdAt: Date.now() };
      await saveSession(req);

      const url = oidc.buildAuthorizationUrl(config, {
        redirect_uri: `${appBaseUrl(req, settings)}${OIDC_CALLBACK_PATH}`,
        scope: settings.scopes,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      res.redirect(303, url.href);
    } catch (e) {
      next(e);
    }
  });

  router.get('/callback', async (req, res, next) => {
    const flow = req.session.oidcFlow;
    const mode = flow?.mode ?? 'login';
    try {
      // Der Flow ist nur einmal verwendbar.
      delete req.session.oidcFlow;
      if (!flow || Date.now() - flow.createdAt > FLOW_MAX_AGE_MS) {
        await saveSession(req);
        return fail(res, mode, 'state');
      }
      if (mode === 'link' && !req.session.userId) return fail(res, 'login', 'state');

      let config: oidc.Configuration;
      try {
        config = await oidcClient.getConfiguration();
      } catch {
        return fail(res, mode, 'unavailable');
      }

      // Die URL so nachbauen, wie Authentik sie aufgerufen hat (Proxy liefert intern http://…).
      const currentUrl = new URL(`${appBaseUrl(req, settings)}${OIDC_CALLBACK_PATH}`);
      currentUrl.search = new URL(req.originalUrl, 'http://placeholder').search;

      let claims: oidc.IDToken;
      let idToken: string | undefined;
      try {
        const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
          pkceCodeVerifier: flow.codeVerifier,
          expectedState: flow.state,
          expectedNonce: flow.nonce,
          idTokenExpected: true,
        });
        const c = tokens.claims();
        if (!c) throw new Error('Kein ID-Token erhalten');
        claims = c;
        idToken = tokens.id_token;
      } catch (e) {
        if (e instanceof oidc.AuthorizationResponseError && e.error === 'access_denied') {
          return fail(res, mode, 'denied');
        }
        // eslint-disable-next-line no-console
        const detail =
          e instanceof oidc.ResponseBodyError
            ? ` (${e.error}${e.error_description ? `: ${e.error_description}` : ''})`
            : e instanceof Error && 'code' in e
              ? ` (${String((e as { code: unknown }).code)})`
              : '';
        console.warn('[oidc] Anmeldung abgelehnt:', e instanceof Error ? e.message : e, detail);
        return fail(res, mode, 'failed');
      }

      if (settings.allowedGroups.length > 0) {
        const groups = Array.isArray(claims.groups) ? (claims.groups as unknown[]) : [];
        const ok = groups.some((g) => typeof g === 'string' && settings.allowedGroups.includes(g));
        if (!ok) return fail(res, mode, 'group');
      }

      const issuer = normalizeIssuer(claims.iss);
      const subject = claims.sub;

      if (mode === 'link') {
        const result = oidcRepo.link(req.session.userId!, issuer, subject);
        await saveSession(req);
        if (result === 'taken') return fail(res, 'link', 'taken');
        res.redirect(303, '/settings?oidc=linked');
        return;
      }

      // Zuordnung ausschließlich über (issuer, sub). Kein Abgleich über E-Mail,
      // kein automatisches Anlegen, keine Übernahme von Name/E-Mail aus dem Token.
      const identity = oidcRepo.find(issuer, subject);
      const user = identity ? userRepo.getById(identity.user_id) : undefined;
      if (!user) {
        // eslint-disable-next-line no-console
        console.warn(`[oidc] Kein Konto verknüpft für sub=${subject}`);
        await saveSession(req);
        return fail(res, 'login', 'no_account');
      }

      await establishSession(req, {
        userId: user.id,
        authMethod: 'oidc',
        idToken: settings.rpLogout ? idToken : undefined,
      });
      res.redirect(303, '/');
    } catch (e) {
      next(e);
    }
  });

  return router;
}

/** API für die Einstellungen: eigene Verknüpfungen ansehen und lösen. */
export function createOidcApiRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/identities', (req, res) => {
    const rows = oidcRepo.listForUser(req.session.userId!);
    res.json({
      identities: rows.map((r) => ({
        id: r.id,
        issuer: r.issuer,
        subject: r.subject,
        createdAt: r.created_at,
      })),
    });
  });

  router.delete('/identities/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !oidcRepo.deleteById(req.session.userId!, id)) {
      res.status(404).json({ error: 'Verknüpfung nicht gefunden' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
