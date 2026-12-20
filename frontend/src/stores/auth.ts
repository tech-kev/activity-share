import { defineStore } from 'pinia';

export interface OidcStatus {
  enabled: boolean;
  buttonLabel: string;
  /** OIDC_ONLY: Passwort-Formular nur noch über /login?local=1. */
  only: boolean;
  linked: boolean;
}

interface AuthState {
  loading: boolean;
  setupComplete: boolean;
  isAuthenticated: boolean;
  username: string | null;
  authMethod: 'password' | 'oidc' | null;
  oidc: OidcStatus;
  error: string | null;
}

export const useAuthStore = defineStore('auth', {
  state: (): AuthState => ({
    loading: true,
    setupComplete: false,
    isAuthenticated: false,
    username: null,
    authMethod: null,
    oidc: { enabled: false, buttonLabel: 'Mit Authentik anmelden', only: false, linked: false },
    error: null,
  }),
  actions: {
    async fetchStatus() {
      // Beim ersten Aufruf zeigt App.vue einen Lade-Screen; spätere Aufrufe
      // (Router-Navigation) sollen die UI nicht blocken — daher Loading-Flag
      // nur beim ersten Mal setzen.
      const initial = this.loading;
      try {
        const res = await fetch('/api/auth/status', { credentials: 'include' });
        if (!res.ok) throw new Error(`Status ${res.status}`);
        const data = await res.json();
        this.setupComplete = !!data.setupComplete;
        this.isAuthenticated = !!data.authenticated;
        this.username = data.username ?? null;
        this.authMethod = data.authMethod ?? null;
        if (data.oidc) this.oidc = data.oidc;
      } catch (e) {
        this.error = e instanceof Error ? e.message : 'Unbekannter Fehler';
      } finally {
        if (initial) this.loading = false;
      }
    },
    async setup(password: string) {
      this.error = null;
      const res = await fetch('/api/auth/setup', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        this.error = body.error ?? 'Setup fehlgeschlagen';
        return false;
      }
      this.setupComplete = true;
      this.isAuthenticated = true;
      return true;
    },
    async login(password: string) {
      this.error = null;
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        this.error = body.error ?? 'Login fehlgeschlagen';
        return false;
      }
      this.isAuthenticated = true;
      return true;
    },
    /**
     * Meldet lokal ab. Liefert eine Ziel-URL, wenn zusätzlich bei Authentik
     * abgemeldet werden soll (OIDC_RP_LOGOUT).
     */
    async logout(): Promise<string | null> {
      const res = await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      this.isAuthenticated = false;
      this.authMethod = null;
      const body = await res.json().catch(() => ({}));
      return typeof body.redirect === 'string' ? body.redirect : null;
    },
    async changePassword(currentPassword: string, newPassword: string) {
      this.error = null;
      const res = await fetch('/api/auth/password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        this.error = body.error ?? 'Passwort konnte nicht geändert werden';
        return false;
      }
      return true;
    },
  },
});
