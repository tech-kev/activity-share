/**
 * Minimaler OIDC-Provider für Tests (Discovery, JWKS, Authorize, Token).
 * Signiert ID-Tokens mit einem Test-Schlüssel (RS256). Über `next` lassen sich
 * einzelne Claims für den nächsten Login verfälschen.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';

export interface IdTokenOverrides {
  aud?: string;
  iss?: string;
  nonce?: string;
  /** exp relativ zu jetzt in Sekunden (Standard: +300). */
  expIn?: number;
  /** Mit einem fremden Schlüssel signieren (gleiche kid). */
  wrongKey?: boolean;
  /** Fehler statt Code an die App zurückgeben. */
  authorizeError?: string;
}

export interface MockIdp {
  issuer: string;
  port: number;
  clientId: string;
  clientSecret: string;
  /** Claims des nächsten Logins (sub, groups, email, …). */
  identity: Record<string, unknown>;
  /** Verfälschungen für den nächsten Login, werden danach zurückgesetzt. */
  next: IdTokenOverrides;
  lastAuthorizeParams?: URLSearchParams;
  close(): Promise<void>;
}

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let keyCache: { good: KeyPair; bad: KeyPair; jwk: JWK } | undefined;

async function keys() {
  if (!keyCache) {
    const good = await generateKeyPair('RS256', { extractable: true });
    const bad = await generateKeyPair('RS256', { extractable: true });
    const jwk = { ...(await exportJWK(good.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
    keyCache = { good, bad, jwk };
  }
  return keyCache;
}

export async function startMockIdp(
  opts: { port?: number; slug?: string; clientId?: string; clientSecret?: string } = {},
): Promise<MockIdp> {
  const { good, bad, jwk } = await keys();
  const slug = opts.slug ?? 'activityshare';
  const codes = new Map<
    string,
    { challenge: string; nonce: string; redirectUri: string; overrides: IdTokenOverrides; identity: Record<string, unknown> }
  >();

  const idp: MockIdp = {
    issuer: '',
    port: 0,
    clientId: opts.clientId ?? 'activityshare-test',
    clientSecret: opts.clientSecret ?? 'test-secret',
    identity: { sub: 'a'.repeat(64) },
    next: {},
    close: async () => {},
  };

  const base = `/application/o/${slug}/`;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', idp.issuer);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === `${base}.well-known/openid-configuration`) {
      const origin = `http://127.0.0.1:${idp.port}`;
      return json(200, {
        issuer: idp.issuer,
        authorization_endpoint: `${origin}/application/o/authorize/`,
        token_endpoint: `${origin}/application/o/token/`,
        jwks_uri: `${origin}${base}jwks/`,
        end_session_endpoint: `${origin}${base}end-session/`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      });
    }

    if (url.pathname === `${base}jwks/`) {
      return json(200, { keys: [jwk] });
    }

    if (url.pathname === '/application/o/authorize/') {
      const p = url.searchParams;
      idp.lastAuthorizeParams = p;
      const redirectUri = p.get('redirect_uri')!;
      const back = new URL(redirectUri);
      const overrides = idp.next;
      idp.next = {};
      if (overrides.authorizeError) {
        back.searchParams.set('error', overrides.authorizeError);
        back.searchParams.set('state', p.get('state') ?? '');
      } else {
        if (p.get('client_id') !== idp.clientId || p.get('code_challenge_method') !== 'S256') {
          return json(400, { error: 'invalid_request' });
        }
        const code = crypto.randomBytes(16).toString('hex');
        codes.set(code, {
          challenge: p.get('code_challenge')!,
          nonce: p.get('nonce')!,
          redirectUri,
          overrides,
          identity: { ...idp.identity },
        });
        back.searchParams.set('code', code);
        back.searchParams.set('state', p.get('state') ?? '');
        back.searchParams.set('iss', idp.issuer);
      }
      res.writeHead(302, { Location: back.href });
      return res.end();
    }

    if (url.pathname === '/application/o/token/' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      // client_secret_basic: Basic base64(urlencode(id):urlencode(secret)), RFC 6749 2.3.1
      const auth = req.headers.authorization ?? '';
      const decoded = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString() : '';
      const [rawId = '', rawSecret = ''] = decoded.split(':');
      const unform = (v: string) => decodeURIComponent(v.replace(/\+/g, ' '));
      if (unform(rawId) !== idp.clientId || unform(rawSecret) !== idp.clientSecret) {
        return json(401, { error: 'invalid_client' });
      }

      const entry = codes.get(body.get('code') ?? '');
      codes.delete(body.get('code') ?? '');
      if (!entry) return json(400, { error: 'invalid_grant' });
      if (body.get('redirect_uri') !== entry.redirectUri) return json(400, { error: 'invalid_grant', error_description: 'redirect_uri' });
      const verifier = body.get('code_verifier') ?? '';
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      if (challenge !== entry.challenge) return json(400, { error: 'invalid_grant', error_description: 'pkce' });

      const o = entry.overrides;
      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({ ...entry.identity, nonce: o.nonce ?? entry.nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer(o.iss ?? idp.issuer)
        .setAudience(o.aud ?? idp.clientId)
        // Abgelaufene Tokens wurden entsprechend früher ausgestellt.
        .setIssuedAt(o.expIn !== undefined && o.expIn < 0 ? now - 600 : now)
        .setExpirationTime(now + (o.expIn ?? 300))
        .sign(o.wrongKey ? bad.privateKey : good.privateKey);
      return json(200, { access_token: 'at-' + crypto.randomBytes(8).toString('hex'), token_type: 'Bearer', expires_in: 300, id_token: idToken });
    }

    json(404, { error: 'not_found' });
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, '127.0.0.1', resolve));
  idp.port = (server.address() as AddressInfo).port;
  idp.issuer = `http://127.0.0.1:${idp.port}${base}`;
  idp.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return idp;
}
