/** Deutsche Meldungen zu den Fehlercodes des Backends (?oidc_error=…). */
const MESSAGES: Record<string, string> = {
  no_account: 'Kein Konto mit diesem Authentik-Login verknüpft. Bitte an den Admin wenden.',
  unavailable:
    'Authentik ist gerade nicht erreichbar. Bitte später erneut versuchen oder mit Passwort anmelden.',
  config: 'Der Login über Authentik ist nicht vollständig eingerichtet. Bitte an den Admin wenden.',
  state: 'Die Anmeldung ist abgelaufen oder ungültig. Bitte erneut versuchen.',
  denied: 'Die Anmeldung bei Authentik wurde abgebrochen.',
  group: 'Dein Authentik-Konto hat keinen Zugriff auf Activity Share.',
  taken: 'Dieser Authentik-Login ist bereits mit einem anderen Konto verknüpft.',
  failed: 'Die Anmeldung über Authentik ist fehlgeschlagen. Bitte erneut versuchen.',
};

export function oidcErrorMessage(code: unknown): string | null {
  if (typeof code !== 'string' || !code) return null;
  return MESSAGES[code] ?? MESSAGES.failed!;
}
