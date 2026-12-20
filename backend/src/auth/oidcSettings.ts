import fs from 'node:fs';

/**
 * Einstellungen für den Login über Authentik (OIDC). Namen einheitlich mit den
 * übrigen eigenen Apps, siehe README "Login über Authentik".
 */
export interface OidcSettings {
  enabled: boolean;
  /** Fehlt Issuer oder Client-ID, bleibt der Button sichtbar, meldet aber einen Konfigurationsfehler. */
  misconfigured: boolean;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  scopes: string;
  buttonLabel: string;
  /** Wird bewusst nicht unterstützt (Single-User-App), siehe README. */
  autoCreate: boolean;
  allowedGroups: string[];
  only: boolean;
  rpLogout: boolean;
  appBaseUrl?: string;
}

function bool(value: string | undefined, fallback = false): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on', 'ja'].includes(value.trim().toLowerCase());
}

function readSecret(env: NodeJS.ProcessEnv): string | undefined {
  const file = env.OIDC_CLIENT_SECRET_FILE?.trim();
  if (file) {
    try {
      return fs.readFileSync(file, 'utf8').trim() || undefined;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(`[oidc] OIDC_CLIENT_SECRET_FILE nicht lesbar: ${file}`, e);
      return undefined;
    }
  }
  return env.OIDC_CLIENT_SECRET?.trim() || undefined;
}

export function loadOidcSettings(env: NodeJS.ProcessEnv = process.env): OidcSettings {
  const enabled = bool(env.OIDC_ENABLED);
  const issuer = env.OIDC_ISSUER?.trim() ?? '';
  const clientId = env.OIDC_CLIENT_ID?.trim() ?? '';
  const settings: OidcSettings = {
    enabled,
    misconfigured: enabled && (!issuer || !clientId),
    issuer,
    clientId,
    clientSecret: readSecret(env),
    scopes: env.OIDC_SCOPES?.trim() || 'openid profile email',
    buttonLabel: env.OIDC_BUTTON_LABEL?.trim() || 'Mit Authentik anmelden',
    autoCreate: bool(env.OIDC_AUTO_CREATE),
    allowedGroups: (env.OIDC_ALLOWED_GROUPS ?? '')
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean),
    only: bool(env.OIDC_ONLY),
    rpLogout: bool(env.OIDC_RP_LOGOUT),
    appBaseUrl: env.APP_BASE_URL?.trim().replace(/\/+$/, '') || undefined,
  };

  if (settings.enabled) {
    if (settings.misconfigured) {
      // eslint-disable-next-line no-console
      console.error('[oidc] OIDC_ENABLED=true, aber OIDC_ISSUER oder OIDC_CLIENT_ID fehlt.');
    }
    if (settings.autoCreate) {
      // eslint-disable-next-line no-console
      console.warn(
        '[oidc] OIDC_AUTO_CREATE wird ignoriert: Activity Share hat nur ein Konto, ' +
          'neue Konten über Authentik werden nicht angelegt.',
      );
    }
    if (!settings.appBaseUrl) {
      // eslint-disable-next-line no-console
      console.warn(
        '[oidc] APP_BASE_URL ist nicht gesetzt. Die Redirect-URI wird aus der Anfrage abgeleitet ' +
          '(X-Forwarded-Proto/-Host vom ersten Proxy).',
      );
    }
  }
  return settings;
}
