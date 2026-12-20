import * as client from 'openid-client';
import type { OidcSettings } from './oidcSettings.js';

export interface OidcClientOptions {
  /** Zeit, in der nach einem fehlgeschlagenen Discovery-Versuch nicht erneut angefragt wird. */
  retryCooldownMs?: number;
  /** Nach dieser Zeit wird die Discovery neu geladen (alte Konfiguration bleibt bei Fehlern). */
  refreshAfterMs?: number;
  /** Timeout je HTTP-Anfrage an Authentik in Sekunden. */
  timeoutSeconds?: number;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Lädt Discovery und JWKS erst bei Bedarf (nicht beim Start), mit Cache und
 * Retry. Ist Authentik nicht erreichbar, wirft `getConfiguration()` einen Fehler,
 * die App selbst läuft weiter.
 */
export class OidcClient {
  private cached?: { config: client.Configuration; loadedAt: number };
  private pending?: Promise<client.Configuration>;
  private lastFailureAt = 0;
  private readonly retryCooldownMs: number;
  private readonly refreshAfterMs: number;
  private readonly timeoutSeconds: number;

  constructor(
    private readonly settings: OidcSettings,
    options: OidcClientOptions = {},
  ) {
    this.retryCooldownMs = options.retryCooldownMs ?? 10_000;
    this.refreshAfterMs = options.refreshAfterMs ?? 60 * 60 * 1000;
    this.timeoutSeconds = options.timeoutSeconds ?? 5;
  }

  /** Bereits geladene Konfiguration, ohne Netzwerkanfrage (z. B. für den Logout). */
  get current(): client.Configuration | undefined {
    return this.cached?.config;
  }

  async getConfiguration(): Promise<client.Configuration> {
    const now = Date.now();
    if (this.cached && now - this.cached.loadedAt < this.refreshAfterMs) {
      return this.cached.config;
    }
    if (this.pending) return this.pending;
    if (now - this.lastFailureAt < this.retryCooldownMs) {
      if (this.cached) return this.cached.config;
      throw new Error('Authentik ist nicht erreichbar (erneuter Versuch in Kürze).');
    }

    this.pending = this.discoverWithRetry()
      .then((config) => {
        this.cached = { config, loadedAt: Date.now() };
        this.lastFailureAt = 0;
        return config;
      })
      .catch((err: unknown) => {
        this.lastFailureAt = Date.now();
        // eslint-disable-next-line no-console
        console.error('[oidc] Discovery fehlgeschlagen:', err instanceof Error ? err.message : err);
        // Eine ältere Konfiguration ist besser als keine.
        if (this.cached) return this.cached.config;
        throw err;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }

  private async discoverWithRetry(attempts = 2): Promise<client.Configuration> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        return await this.discover();
      } catch (e) {
        lastError = e;
        if (i < attempts - 1) await new Promise((r) => setTimeout(r, 300));
      }
    }
    throw lastError;
  }

  private async discover(): Promise<client.Configuration> {
    const issuerUrl = new URL(this.settings.issuer);
    const execute: Array<(config: client.Configuration) => void> = [
      // Signatur des ID-Tokens auch bei der Antwort vom Token-Endpunkt über JWKS prüfen.
      client.enableNonRepudiationChecks,
    ];
    // Nur für lokale Tests mit einem Mock-IdP: http auf Loopback erlauben.
    if (issuerUrl.protocol === 'http:' && LOOPBACK_HOSTS.has(issuerUrl.hostname)) {
      execute.push(client.allowInsecureRequests);
    }

    const metadata: Partial<client.ClientMetadata> = {
      id_token_signed_response_alg: 'RS256',
      [client.clockTolerance]: 60,
    };
    if (this.settings.clientSecret) metadata.client_secret = this.settings.clientSecret;

    return client.discovery(
      issuerUrl,
      this.settings.clientId,
      metadata,
      this.settings.clientSecret ? client.ClientSecretBasic(this.settings.clientSecret) : client.None(),
      { execute, timeout: this.timeoutSeconds },
    );
  }
}
