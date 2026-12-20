/**
 * Verwaltungs-CLI für Activity Share.
 *
 * Im Container:  node backend/dist/cli.js <befehl> …
 * Lokal (Dev):   npm --workspace backend run cli -- <befehl> …
 *
 * Nutzt dieselbe Datenbank wie der Server (DATA_DIR). Der Issuer kommt aus
 * OIDC_ISSUER oder aus --issuer <url>.
 */
import { normalizeIssuer, oidcRepo, userRepo } from './db/index.js';

const USAGE = `Activity Share – Verwaltung

Befehle:
  link-oidc <benutzername> <sub> [--issuer <url>]    Konto mit einem Authentik-Login verknüpfen
  unlink-oidc <benutzername> [<sub>] [--issuer <url>] Verknüpfung lösen (ohne <sub>: alle des Issuers)
  list-oidc                                          Alle Verknüpfungen anzeigen
  list-users                                         Alle Konten anzeigen

Der Issuer wird aus OIDC_ISSUER gelesen, falls --issuer fehlt.
Das lokale Konto heißt "admin".`;

function parseArgs(argv: string[]): { positional: string[]; issuer?: string } {
  const positional: string[] = [];
  let issuer: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--issuer') {
      issuer = argv[++i];
    } else if (arg.startsWith('--issuer=')) {
      issuer = arg.slice('--issuer='.length);
    } else {
      positional.push(arg);
    }
  }
  return { positional, issuer: issuer ?? process.env.OIDC_ISSUER?.trim() ?? undefined };
}

function out(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

function die(msg: string, code = 1): never {
  process.stderr.write(`Fehler: ${msg}\n`);
  process.exit(code);
}

function requireIssuer(issuer: string | undefined): string {
  if (!issuer) die('Kein Issuer. OIDC_ISSUER setzen oder --issuer <url> angeben.');
  return normalizeIssuer(issuer);
}

function requireUser(username: string | undefined) {
  if (!username) die('Benutzername fehlt.\n\n' + USAGE);
  const user = userRepo.getByUsername(username);
  if (!user) {
    const known = userRepo.list().map((u) => u.username);
    die(
      `Konto "${username}" nicht gefunden.` +
        (known.length ? ` Vorhanden: ${known.join(', ')}` : ' Es gibt noch kein Konto (Setup im Browser durchführen).'),
    );
  }
  return user;
}

function main(argv: string[]): void {
  const [command, ...rest] = argv;
  const { positional, issuer } = parseArgs(rest);

  switch (command) {
    case 'link-oidc': {
      const [username, subject] = positional;
      const user = requireUser(username);
      if (!subject) die('sub fehlt.\n\n' + USAGE);
      const iss = requireIssuer(issuer);
      if (!/^[0-9a-f]{64}$/.test(subject)) {
        process.stderr.write(
          'Hinweis: Authentik-sub hat normalerweise 64 Hex-Zeichen. Wird trotzdem gespeichert.\n',
        );
      }
      const result = oidcRepo.link(user.id, iss, subject);
      if (result === 'taken') die(`Dieser sub ist bereits mit einem anderen Konto verknüpft.`);
      out(
        result === 'exists'
          ? `Bereits verknüpft: ${user.username} ↔ ${subject}`
          : `Verknüpft: ${user.username} ↔ ${subject} (${iss})`,
      );
      return;
    }
    case 'unlink-oidc': {
      const [username, subject] = positional;
      const user = requireUser(username);
      const iss = requireIssuer(issuer);
      const n = oidcRepo.unlink(user.id, iss, subject);
      if (n === 0) die('Keine passende Verknüpfung gefunden.');
      out(`${n} Verknüpfung(en) von ${user.username} gelöst.`);
      return;
    }
    case 'list-oidc': {
      const rows = oidcRepo.listAll();
      if (rows.length === 0) {
        out('Keine Verknüpfungen.');
        return;
      }
      for (const r of rows) {
        out(`${r.username}\t${r.subject}\t${r.issuer}\t${new Date(r.created_at * 1000).toISOString()}`);
      }
      return;
    }
    case 'list-users': {
      for (const u of userRepo.list()) out(`${u.id}\t${u.username}`);
      return;
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      out(USAGE);
      return;
    default:
      die(`Unbekannter Befehl "${command}".\n\n${USAGE}`);
  }
}

main(process.argv.slice(2));
