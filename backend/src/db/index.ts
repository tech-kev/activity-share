import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { config } from '../config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadsDir, { recursive: true });

/** Name des lokalen Kontos. Die App ist Single-User, das Konto heißt immer so. */
export const DEFAULT_USERNAME = 'admin';

const dbPath = path.join(config.dataDir, 'activity-share.db');
export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Login über Authentik: Konten werden ausschließlich über (issuer, subject)
  -- zugeordnet, nie über die E-Mail.
  CREATE TABLE IF NOT EXISTS oidc_identities (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE UNIQUE INDEX IF NOT EXISTS oidc_identities_issuer_subject_idx
    ON oidc_identities(issuer, subject);
  CREATE INDEX IF NOT EXISTS oidc_identities_user_idx ON oidc_identities(user_id);
`);

// Migration: Ältere Datenbanken kennen keinen Benutzernamen. Das (einzige)
// Konto heißt ab jetzt "admin", damit es per CLI mit Authentik verknüpft werden kann.
{
  const cols = db.prepare("PRAGMA table_info('users')").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'username')) {
    db.exec('ALTER TABLE users ADD COLUMN username TEXT');
  }
  db.exec(`
    UPDATE users
       SET username = CASE WHEN id = (SELECT MIN(id) FROM users) THEN '${DEFAULT_USERNAME}' ELSE 'user' || id END
     WHERE username IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users(username);
  `);
}

// Session-Secret beim ersten Start erzeugen und in meta ablegen
function getOrCreateSessionSecret(): string {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('session_secret') as
    | { value: string }
    | undefined;
  if (row) return row.value;
  const secret = crypto.randomBytes(48).toString('hex');
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('session_secret', secret);
  return secret;
}

export const sessionSecret = getOrCreateSessionSecret();

// Helper für Settings (JSON-Werte)
export const settingsRepo = {
  get<T>(key: string, fallback: T): T {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  },
  set<T>(key: string, value: T): void {
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()`,
    ).run(key, JSON.stringify(value));
  },
  delete(key: string): void {
    db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  },
  all(): Record<string, unknown> {
    const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const out: Record<string, unknown> = {};
    for (const r of rows) {
      try {
        out[r.key] = JSON.parse(r.value);
      } catch {
        out[r.key] = r.value;
      }
    }
    return out;
  },
};

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
}

export const userRepo = {
  exists(): boolean {
    const row = db.prepare('SELECT COUNT(*) as n FROM users').get() as { n: number };
    return row.n > 0;
  },
  getFirst(): UserRow | undefined {
    return db
      .prepare('SELECT id, username, password_hash FROM users ORDER BY id ASC LIMIT 1')
      .get() as UserRow | undefined;
  },
  getById(id: number): UserRow | undefined {
    return db.prepare('SELECT id, username, password_hash FROM users WHERE id = ?').get(id) as
      | UserRow
      | undefined;
  },
  getByUsername(username: string): UserRow | undefined {
    return db
      .prepare('SELECT id, username, password_hash FROM users WHERE username = ?')
      .get(username) as UserRow | undefined;
  },
  list(): Array<{ id: number; username: string }> {
    return db.prepare('SELECT id, username FROM users ORDER BY id ASC').all() as Array<{
      id: number;
      username: string;
    }>;
  },
  create(passwordHash: string, username: string = DEFAULT_USERNAME): number {
    const result = db
      .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
      .run(username, passwordHash);
    return Number(result.lastInsertRowid);
  },
  updatePassword(id: number, passwordHash: string): void {
    db.prepare(
      'UPDATE users SET password_hash = ?, updated_at = unixepoch() WHERE id = ?',
    ).run(passwordHash, id);
  },
};

export interface OidcIdentityRow {
  id: number;
  user_id: number;
  issuer: string;
  subject: string;
  created_at: number;
}

/**
 * Vereinheitlicht die Schreibweise des Issuers (ohne abschließenden Slash), damit
 * `https://auth.example/application/o/x/` und `…/x` als derselbe Issuer gelten.
 */
export function normalizeIssuer(issuer: string): string {
  return issuer.trim().replace(/\/+$/, '');
}

export const oidcRepo = {
  find(issuer: string, subject: string): OidcIdentityRow | undefined {
    return db
      .prepare('SELECT * FROM oidc_identities WHERE issuer = ? AND subject = ?')
      .get(normalizeIssuer(issuer), subject) as OidcIdentityRow | undefined;
  },
  listForUser(userId: number): OidcIdentityRow[] {
    return db
      .prepare('SELECT * FROM oidc_identities WHERE user_id = ? ORDER BY id ASC')
      .all(userId) as OidcIdentityRow[];
  },
  listAll(): Array<OidcIdentityRow & { username: string }> {
    return db
      .prepare(
        `SELECT o.*, u.username FROM oidc_identities o
           JOIN users u ON u.id = o.user_id
          ORDER BY o.id ASC`,
      )
      .all() as Array<OidcIdentityRow & { username: string }>;
  },
  /**
   * Verknüpft (issuer, subject) mit dem Konto. Gehört die Identität schon einem
   * anderen Konto, wird nichts geändert und `taken` zurückgegeben.
   */
  link(userId: number, issuer: string, subject: string): 'linked' | 'exists' | 'taken' {
    const existing = this.find(issuer, subject);
    if (existing) return existing.user_id === userId ? 'exists' : 'taken';
    db.prepare('INSERT INTO oidc_identities (user_id, issuer, subject) VALUES (?, ?, ?)').run(
      userId,
      normalizeIssuer(issuer),
      subject,
    );
    return 'linked';
  },
  /** Löst Verknüpfungen eines Kontos. Ohne `subject` alle des Issuers. Liefert die Anzahl. */
  unlink(userId: number, issuer: string, subject?: string): number {
    const result = subject
      ? db
          .prepare('DELETE FROM oidc_identities WHERE user_id = ? AND issuer = ? AND subject = ?')
          .run(userId, normalizeIssuer(issuer), subject)
      : db
          .prepare('DELETE FROM oidc_identities WHERE user_id = ? AND issuer = ?')
          .run(userId, normalizeIssuer(issuer));
    return result.changes;
  },
  deleteById(userId: number, id: number): boolean {
    return (
      db.prepare('DELETE FROM oidc_identities WHERE id = ? AND user_id = ?').run(id, userId)
        .changes > 0
    );
  },
};
