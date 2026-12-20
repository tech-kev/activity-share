import type { NextFunction, Request, Response } from 'express';

/**
 * Meldet die Sitzung an. Die Session-ID wird dabei neu vergeben (Schutz vor
 * Session Fixation), danach werden die Daten gespeichert.
 */
export function establishSession(
  req: Request,
  data: { userId: number; authMethod: 'password' | 'oidc'; idToken?: string },
): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.userId = data.userId;
      req.session.authMethod = data.authMethod;
      if (data.idToken) req.session.idToken = data.idToken;
      req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.session?.userId) {
    next();
    return;
  }
  res.status(401).json({ error: 'Nicht angemeldet' });
}

declare module 'express-session' {
  interface SessionData {
    userId?: number;
    /** Wie die Sitzung zustande kam. */
    authMethod?: 'password' | 'oidc';
    /** Nur gesetzt, wenn OIDC_RP_LOGOUT aktiv ist (für id_token_hint). Bleibt serverseitig. */
    idToken?: string;
    /** Laufender OIDC-Flow (PKCE-Verifier, state, nonce). */
    oidcFlow?: {
      state: string;
      nonce: string;
      codeVerifier: string;
      mode: 'login' | 'link';
      createdAt: number;
    };
  }
}
