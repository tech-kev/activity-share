import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, dataDir, startApp, type RunningApp } from './support/harness.js';
import { startMockIdp, type MockIdp } from './support/mockIdp.js';

const PASSWORD = 'notfall-passwort-123';
const SUB = 'a'.repeat(64);
const OTHER_SUB = 'b'.repeat(64);
const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function oidcEnv(idp: MockIdp, extra: Record<string, string> = {}): Record<string, string> {
  return {
    OIDC_ENABLED: 'true',
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: idp.clientId,
    OIDC_CLIENT_SECRET: idp.clientSecret,
    ...extra,
  };
}

/**
 * Läuft den kompletten Browser-Weg: App → Authentik → Callback.
 * Liefert, wohin die App am Ende umleitet.
 */
async function oidcRoundTrip(
  browser: Browser,
  app: RunningApp,
  opts: { link?: boolean; tamper?: (callback: URL) => void } = {},
): Promise<URL> {
  const start = await browser.get(`${app.origin}/auth/oidc/login${opts.link ? '?link=1' : ''}`);
  assert.equal(start.status, 303);
  const location = start.headers.get('location')!;
  if (!location.startsWith('http://127.0.0.1') || location.startsWith(app.origin)) {
    return new URL(location, app.origin);
  }
  const authorize = await fetch(location, { redirect: 'manual' });
  assert.equal(authorize.status, 302, await authorize.clone().text());
  const callback = new URL(authorize.headers.get('location')!);
  opts.tamper?.(callback);
  const done = await browser.get(callback.href);
  assert.equal(done.status, 303, await done.clone().text());
  return new URL(done.headers.get('location')!, app.origin);
}

async function status(browser: Browser, app: RunningApp) {
  const res = await browser.get(`${app.origin}/api/auth/status`);
  assert.equal(res.status, 200);
  return (await res.json()) as {
    setupComplete: boolean;
    authenticated: boolean;
    username: string | null;
    authMethod: string | null;
    oidc: { enabled: boolean; buttonLabel: string; only: boolean; linked: boolean };
  };
}

async function passwordLogin(browser: Browser, app: RunningApp, password = PASSWORD) {
  return browser.post(`${app.origin}/api/auth/login`, { password });
}

function cli(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', path.join(backendDir, 'src', 'cli.ts'), ...args],
      { cwd: backendDir, env: { ...process.env, DATA_DIR: dataDir, ...env } },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}

let idp: MockIdp;
let app: RunningApp;

before(async () => {
  idp = await startMockIdp();
  app = await startApp(oidcEnv(idp));
  // Lokales Admin-Konto per Setup anlegen (wie beim ersten Start im Browser).
  const setup = await new Browser().post(`${app.origin}/api/auth/setup`, { password: PASSWORD });
  assert.equal(setup.status, 200);
});

after(async () => {
  await app.close();
  await idp.close();
});

describe('Passwort-Login (Notfallzugang)', () => {
  test('funktioniert weiter und vergibt eine neue Session-ID', async () => {
    const b = new Browser();
    await b.get(`${app.origin}/api/auth/status`);
    const wrong = await passwordLogin(b, app, 'falsch-falsch');
    assert.equal(wrong.status, 401);
    const ok = await passwordLogin(b, app);
    assert.equal(ok.status, 200);
    const s = await status(b, app);
    assert.equal(s.authenticated, true);
    assert.equal(s.username, 'admin');
    assert.equal(s.authMethod, 'password');
    assert.equal(s.oidc.enabled, true);
    assert.equal(s.oidc.buttonLabel, 'Mit Authentik anmelden');
  });

  test('Session-Cookie ist HttpOnly, SameSite=Lax und hinter HTTPS-Proxy Secure', async () => {
    const b = new Browser();
    await b.post(`${app.origin}/api/auth/login`, { password: PASSWORD }, { headers: { 'X-Forwarded-Proto': 'https' } });
    const cookie = b.lastSetCookie.find((c) => c.startsWith('activity-share.sid='))!;
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    assert.match(cookie, /Secure/i);
  });
});

describe('Login über Authentik', () => {
  test('Authorize-Anfrage nutzt PKCE S256, state, nonce und die Redirect-URI aus APP_BASE_URL', async () => {
    const b = new Browser();
    const start = await b.get(`${app.origin}/auth/oidc/login`);
    const url = new URL(start.headers.get('location')!);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('code_challenge'));
    assert.ok(url.searchParams.get('state'));
    assert.ok(url.searchParams.get('nonce'));
    assert.equal(url.searchParams.get('redirect_uri'), `${app.origin}/auth/oidc/callback`);
    assert.equal(url.searchParams.get('scope'), 'openid profile email');
    assert.equal(url.searchParams.get('response_type'), 'code');
  });

  test('unbekannter sub wird abgelehnt, auch bei gleicher E-Mail', async () => {
    const b = new Browser();
    idp.identity = { sub: OTHER_SUB, email: 'admin@example.test', preferred_username: 'admin' };
    const target = await oidcRoundTrip(b, app);
    assert.equal(target.pathname, '/login');
    assert.equal(target.searchParams.get('oidc_error'), 'no_account');
    assert.equal((await status(b, app)).authenticated, false);
  });

  test('link-oidc per CLI, danach meldet der verknüpfte sub an', async () => {
    const linked = await cli(['link-oidc', 'admin', SUB], { OIDC_ISSUER: idp.issuer });
    assert.equal(linked.code, 0, linked.stderr);
    assert.match(linked.stdout, /Verknüpft: admin/);

    const list = await cli(['list-oidc']);
    assert.match(list.stdout, new RegExp(`admin\\t${SUB}`));

    const b = new Browser();
    await b.get(`${app.origin}/api/auth/status`);
    idp.identity = { sub: SUB, email: 'activityshare@kevin-theil.de', name: 'Jemand Anderes' };
    const sidBefore = b.sid;
    const target = await oidcRoundTrip(b, app);
    assert.equal(target.pathname, '/');
    assert.notEqual(b.sid, sidBefore, 'Session-ID muss nach dem Login neu vergeben werden');
    const s = await status(b, app);
    assert.equal(s.authenticated, true);
    assert.equal(s.authMethod, 'oidc');
    // Lokale Daten werden nicht aus dem Token übernommen.
    assert.equal(s.username, 'admin');
    assert.equal(s.oidc.linked, true);

    // Geschützte API ist erreichbar.
    const settings = await b.get(`${app.origin}/api/settings`);
    assert.equal(settings.status, 200);
  });

  test('falscher state wird abgelehnt', async () => {
    const b = new Browser();
    idp.identity = { sub: SUB };
    const target = await oidcRoundTrip(b, app, { tamper: (cb) => cb.searchParams.set('state', 'manipuliert') });
    assert.equal(target.searchParams.get('oidc_error'), 'failed');
    assert.equal((await status(b, app)).authenticated, false);
  });

  test('Callback ohne begonnenen Login (fremde Session) wird abgelehnt', async () => {
    const b = new Browser();
    idp.identity = { sub: SUB };
    const start = await b.get(`${app.origin}/auth/oidc/login`);
    const authorize = await fetch(start.headers.get('location')!, { redirect: 'manual' });
    // Anderer Browser ruft den Callback auf.
    const attacker = new Browser();
    const res = await attacker.get(authorize.headers.get('location')!);
    assert.equal(new URL(res.headers.get('location')!, app.origin).searchParams.get('oidc_error'), 'state');
    assert.equal((await status(attacker, app)).authenticated, false);
  });

  test('Callback lässt sich nicht wiederholen', async () => {
    const b = new Browser();
    idp.identity = { sub: SUB };
    const start = await b.get(`${app.origin}/auth/oidc/login`);
    const authorize = await fetch(start.headers.get('location')!, { redirect: 'manual' });
    const cbUrl = authorize.headers.get('location')!;
    const first = await b.get(cbUrl);
    assert.equal(first.headers.get('location'), '/');
    const replay = await new Browser().get(cbUrl);
    assert.equal(new URL(replay.headers.get('location')!, app.origin).searchParams.get('oidc_error'), 'state');
  });

  for (const [name, overrides] of [
    ['falscher nonce', { nonce: 'anderer-nonce' }],
    ['falsches aud', { aud: 'andere-app' }],
    ['falscher iss', { iss: 'https://evil.example/application/o/activityshare/' }],
    ['abgelaufenes Token', { expIn: -120 }],
    ['Signatur mit fremdem Schlüssel', { wrongKey: true }],
  ] as const) {
    test(`${name} wird abgelehnt`, async () => {
      const b = new Browser();
      idp.identity = { sub: SUB };
      idp.next = { ...overrides };
      const target = await oidcRoundTrip(b, app);
      assert.equal(target.pathname, '/login');
      assert.equal(target.searchParams.get('oidc_error'), 'failed');
      assert.equal((await status(b, app)).authenticated, false);
    });
  }

  test('Token innerhalb der 60 s Toleranz wird akzeptiert', async () => {
    const b = new Browser();
    idp.identity = { sub: SUB };
    idp.next = { expIn: -30 };
    const target = await oidcRoundTrip(b, app);
    assert.equal(target.pathname, '/');
  });

  test('Abbruch bei Authentik ergibt eine verständliche Meldung', async () => {
    const b = new Browser();
    idp.next = { authorizeError: 'access_denied' };
    const target = await oidcRoundTrip(b, app);
    assert.equal(target.searchParams.get('oidc_error'), 'denied');
  });

  test('Logout meldet ab Werk nur lokal ab', async () => {
    const b = new Browser();
    idp.identity = { sub: SUB };
    await oidcRoundTrip(b, app);
    const res = await b.post(`${app.origin}/api/auth/logout`);
    const body = (await res.json()) as { redirect?: string };
    assert.equal(body.redirect, undefined);
    assert.equal((await status(b, app)).authenticated, false);
  });

  test('unlink-oidc per CLI, danach wird der sub abgelehnt', async () => {
    const res = await cli(['unlink-oidc', 'admin', SUB, '--issuer', idp.issuer]);
    assert.equal(res.code, 0, res.stderr);
    const b = new Browser();
    idp.identity = { sub: SUB };
    const target = await oidcRoundTrip(b, app);
    assert.equal(target.searchParams.get('oidc_error'), 'no_account');

    const again = await cli(['unlink-oidc', 'admin', SUB, '--issuer', idp.issuer]);
    assert.notEqual(again.code, 0);
    const unknownUser = await cli(['link-oidc', 'gibtsnicht', SUB, '--issuer', idp.issuer]);
    assert.notEqual(unknownUser.code, 0);
    assert.match(unknownUser.stderr, /nicht gefunden/);
  });
});

describe('Selbst verknüpfen (Einstellungen)', () => {
  test('angemeldet per Passwort → Mit Authentik verbinden → Login per Authentik geht', async () => {
    const b = new Browser();
    assert.equal((await passwordLogin(b, app)).status, 200);
    idp.identity = { sub: OTHER_SUB };
    const target = await oidcRoundTrip(b, app, { link: true });
    assert.equal(target.pathname, '/settings');
    assert.equal(target.searchParams.get('oidc'), 'linked');

    const list = (await (await b.get(`${app.origin}/api/auth/oidc/identities`)).json()) as {
      identities: Array<{ id: number; subject: string }>;
    };
    const entry = list.identities.find((i) => i.subject === OTHER_SUB);
    assert.ok(entry);

    const fresh = new Browser();
    assert.equal((await oidcRoundTrip(fresh, app)).pathname, '/');

    // Verknüpfung in den Einstellungen lösen.
    const del = await b.request(`${app.origin}/api/auth/oidc/identities/${entry.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal((await oidcRoundTrip(new Browser(), app)).searchParams.get('oidc_error'), 'no_account');
  });

  test('ohne Anmeldung führt ?link=1 zum Login', async () => {
    const res = await new Browser().get(`${app.origin}/auth/oidc/login?link=1`);
    assert.equal(res.headers.get('location'), '/login');
  });

  test('Identitäten-API ist ohne Anmeldung gesperrt', async () => {
    const res = await new Browser().get(`${app.origin}/api/auth/oidc/identities`);
    assert.equal(res.status, 401);
  });
});

describe('Konfiguration', () => {
  test('ohne OIDC_ENABLED gibt es weder Button noch Routen', async () => {
    const plain = await startApp({ OIDC_ISSUER: idp.issuer, OIDC_CLIENT_ID: idp.clientId });
    try {
      const b = new Browser();
      const s = await status(b, plain);
      assert.equal(s.oidc.enabled, false);
      assert.equal((await b.get(`${plain.origin}/auth/oidc/login`)).status, 404);
      assert.equal((await b.get(`${plain.origin}/auth/oidc/callback?code=x&state=y`)).status, 404);
      assert.equal((await b.get(`${plain.origin}/api/auth/oidc/identities`)).status, 404);
      assert.equal((await passwordLogin(b, plain)).status, 200);
    } finally {
      await plain.close();
    }
  });

  test('Authentik nicht erreichbar: App startet, Passwort-Login geht, Button meldet Fehler', async () => {
    // Freien Port ermitteln und wieder schließen → dort läuft dann nichts.
    const ghost = await startMockIdp({ slug: 'activityshare' });
    const ghostPort = ghost.port;
    const ghostIssuer = ghost.issuer;
    await ghost.close();

    const down = await startApp({
      OIDC_ENABLED: 'true',
      OIDC_ISSUER: ghostIssuer,
      OIDC_CLIENT_ID: idp.clientId,
      OIDC_CLIENT_SECRET: idp.clientSecret,
    });
    try {
      const b = new Browser();
      const s = await status(b, down);
      assert.equal(s.oidc.enabled, true);
      const start = await b.get(`${down.origin}/auth/oidc/login`);
      assert.equal(start.status, 303);
      assert.equal(start.headers.get('location'), '/login?oidc_error=unavailable');
      assert.equal((await passwordLogin(b, down)).status, 200);

      // Kommt Authentik zurück, klappt der Login ohne Neustart.
      const back = await startMockIdp({ port: ghostPort, clientId: idp.clientId, clientSecret: idp.clientSecret });
      try {
        await cli(['link-oidc', 'admin', 'c'.repeat(64), '--issuer', back.issuer]);
        back.identity = { sub: 'c'.repeat(64) };
        const target = await oidcRoundTrip(new Browser(), down);
        assert.equal(target.pathname, '/');
      } finally {
        await back.close();
      }
    } finally {
      await down.close();
    }
  });

  test('fehlende Client-ID: Button meldet Konfigurationsfehler statt 500', async () => {
    const broken = await startApp({ OIDC_ENABLED: 'true', OIDC_ISSUER: idp.issuer });
    try {
      const res = await new Browser().get(`${broken.origin}/auth/oidc/login`);
      assert.equal(res.headers.get('location'), '/login?oidc_error=config');
    } finally {
      await broken.close();
    }
  });

  test('OIDC_ALLOWED_GROUPS: ohne passende Gruppe kein Login', async () => {
    await cli(['link-oidc', 'admin', SUB, '--issuer', idp.issuer]);
    const grouped = await startApp(oidcEnv(idp, { OIDC_ALLOWED_GROUPS: 'Admins' }));
    try {
      idp.identity = { sub: SUB, groups: ['Familie'] };
      assert.equal((await oidcRoundTrip(new Browser(), grouped)).searchParams.get('oidc_error'), 'group');
      idp.identity = { sub: SUB, groups: ['Familie', 'Admins'] };
      assert.equal((await oidcRoundTrip(new Browser(), grouped)).pathname, '/');
    } finally {
      await grouped.close();
    }
  });

  test('OIDC_ONLY wird im Status gemeldet, Passwort-Login bleibt als Notweg', async () => {
    const only = await startApp(oidcEnv(idp, { OIDC_ONLY: 'true' }));
    try {
      const b = new Browser();
      assert.equal((await status(b, only)).oidc.only, true);
      assert.equal((await passwordLogin(b, only)).status, 200);
    } finally {
      await only.close();
    }
  });

  test('OIDC_RP_LOGOUT: Logout leitet zu Authentik mit id_token_hint', async () => {
    const rp = await startApp(oidcEnv(idp, { OIDC_RP_LOGOUT: 'true' }));
    try {
      const b = new Browser();
      idp.identity = { sub: SUB };
      assert.equal((await oidcRoundTrip(b, rp)).pathname, '/');
      const body = (await (await b.post(`${rp.origin}/api/auth/logout`)).json()) as { redirect?: string };
      assert.ok(body.redirect);
      const url = new URL(body.redirect);
      assert.ok(url.pathname.endsWith('/end-session/'));
      assert.ok(url.searchParams.get('id_token_hint'));
      assert.equal(url.searchParams.get('post_logout_redirect_uri'), `${rp.origin}/login`);

      // Nach Passwort-Login gibt es keinen Umweg über Authentik.
      const p = new Browser();
      await passwordLogin(p, rp);
      const pBody = (await (await p.post(`${rp.origin}/api/auth/logout`)).json()) as { redirect?: string };
      assert.equal(pBody.redirect, undefined);
    } finally {
      await rp.close();
    }
  });
});
