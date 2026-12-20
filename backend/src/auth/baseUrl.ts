import type { Request } from 'express';
import type { OidcSettings } from './oidcSettings.js';

/**
 * Öffentliche Basis-URL der App. Bevorzugt APP_BASE_URL; sonst aus der Anfrage,
 * wobei Express wegen `trust proxy = 1` nur die Header des ersten Proxys (NPM)
 * auswertet.
 */
export function appBaseUrl(req: Request, settings: OidcSettings): string {
  if (settings.appBaseUrl) return settings.appBaseUrl;
  return `${req.protocol}://${req.get('host')}`;
}

export const OIDC_CALLBACK_PATH = '/auth/oidc/callback';
export const OIDC_LOGIN_PATH = '/auth/oidc/login';
