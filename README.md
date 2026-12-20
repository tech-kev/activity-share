# Activity Share

> Selbst gehostete Web-App zum Erstellen hochwertiger Übersichts-Grafiken aus GPX-Aktivitäten — im Stil von _adidas Running_.
> Foto als Hintergrund + Aktivitätsname + Routen-Umriss + Stats.

![Login mit Authentik](screenshots/login-authentik.png)

Activity Share ist ein **Fork und kompletter Neubau** des Open-Source-Projekts
**[InstaGPX](https://github.com/alterebro/instagpx)** von Jorge Moreno
([@alterebro](https://twitter.com/alterebro)). Der Original-Code (Vue 2 + Parcel)
liegt unter `reference/` als Referenz für GPX-Parsing- und Rendering-Logik.

## Stack

- **Frontend**: Vue 3 (Composition API, `<script setup>`), Vite, TypeScript (strict), Pinia, Vue Router, TailwindCSS, VueUse
- **Backend**: Node.js + Express, better-sqlite3, express-session, bcrypt, multer, openid-client
- **Deployment**: Docker (Multi-Stage Build), docker-compose

## Quickstart (Entwicklung)

```bash
npm install
npm run dev   # startet Frontend (5173) und Backend (3000) parallel
```

Öffne <http://localhost:5173>. Beim ersten Start wirst du zum Setup-Bildschirm
geleitet und vergibst dein Login-Passwort.

## Tests

```bash
npm test          # Backend-Tests (node:test, Mock-IdP für den Authentik-Login)
npm run typecheck
```

## Build (lokal)

```bash
npm run build
npm start    # serviert Frontend + API auf Port 3000
```

## Docker

```bash
docker compose up -d --build
```

Anschließend auf `http://<host>:3000` erreichbar. Daten (SQLite + Uploads) liegen
im benannten Volume `activity-share-data`.

## Deployment via Portainer

Portainer ≥ 2.x kann Activity Share direkt aus diesem Repository deployen
("Stacks → Add stack → Repository"):

1. **Repository URL**: `https://github.com/tech-kev/activity-share`
2. **Reference**: `refs/heads/main`
3. **Compose path**: `docker-compose.yml`
4. (optional) **Environment variables** → `EXTERNAL_PORT = 8080` (oder beliebig),
   um den nach außen exponierten Host-Port zu ändern (Default: `3000`).
5. **Deploy the stack**.

Portainer klont das Repo, baut das Image (Multi-Stage, dauert beim ersten Mal
~2 Minuten) und startet den Container auf Port 3000. Persistente Daten landen
im Named Volume `activity-share-data`.

### Default-Bilder

Optional: Lege Bilder in `default-photos/` im geklonten Repo ab — sie erscheinen
sofort als auswählbare Hintergründe im Editor. Beim Bind-Mount des Verzeichnisses
in Portainer können die Dateien live aktualisiert werden, ohne neu zu deployen.

### Setup nach erstem Start

Öffne `http://<host>:3000` und vergib beim ersten Aufruf dein Login-Passwort.
Danach landest du direkt im Editor.

## Login über Authentik

Neben dem Passwort kann man sich über Authentik (OpenID Connect) anmelden. Der
Login läuft komplett über das Backend (Authorization Code Flow mit PKCE, `state`
und `nonce`, Bibliothek `openid-client`). Tokens landen nie im Browser, nach dem
Login gibt es eine normale Server-Session wie beim Passwort-Login.

### Variablen

| Variable | Standard | Zweck |
|---|---|---|
| `OIDC_ENABLED` | `false` | Schaltet Button und Routen frei. Ohne `true` gibt es `/auth/oidc/*` nicht. |
| `OIDC_ISSUER` | – | `https://auth.techkev.de/application/o/activityshare/` (exakt wie in Authentik, mit Slash am Ende) |
| `OIDC_CLIENT_ID` | – | aus Authentik |
| `OIDC_CLIENT_SECRET` / `OIDC_CLIENT_SECRET_FILE` | – | Client-Secret direkt oder als Datei (Docker-Secret) |
| `OIDC_SCOPES` | `openid profile email` | |
| `OIDC_BUTTON_LABEL` | `Mit Authentik anmelden` | Text des Buttons |
| `OIDC_AUTO_CREATE` | `false` | Wird nicht unterstützt (siehe unten), `true` wird ignoriert |
| `OIDC_ALLOWED_GROUPS` | leer | optional, kommagetrennt, z. B. `Admins`. Prüft zusätzlich den `groups`-Claim. |
| `OIDC_ONLY` | `false` | `true` blendet das Passwort-Formular aus (Notweg siehe unten) |
| `OIDC_RP_LOGOUT` | `false` | `true` meldet beim Abmelden auch bei Authentik ab |
| `APP_BASE_URL` | – | `https://activityshare.techkev.de`, daraus wird die Redirect-URI gebaut |

Alle Variablen stehen ohne Werte in `docker-compose.yml` und `.env.example`.

- **Callback-URL (Redirect-URI):** `https://activityshare.techkev.de/auth/oidc/callback`
- **Login-Start:** `/auth/oidc/login`
- Ohne `APP_BASE_URL` wird die URL aus der Anfrage abgeleitet (nur Header des ersten Proxys werden ausgewertet). Hinter NPM deshalb `APP_BASE_URL` setzen.
- Das Session-Cookie ist HttpOnly, `SameSite=Lax` und Secure, sobald die Anfrage per HTTPS über den Proxy kommt.

### Konten verknüpfen

Activity Share hat genau ein lokales Konto, es heißt `admin`. Authentik-Logins
werden ausschließlich über `(issuer, sub)` zugeordnet (Tabelle `oidc_identities`),
nie über die E-Mail. Name, E-Mail oder Rollen aus dem Token werden nicht übernommen.

Neue Konten werden über Authentik nicht angelegt, auch nicht mit
`OIDC_AUTO_CREATE=true`: Es gibt keine Benutzerrollen, jedes Konto hätte vollen
Zugriff. Ein unbekannter Login bekommt „Kein Konto mit diesem Authentik-Login
verknüpft. Bitte an den Admin wenden.“

**Per CLI** (im Container, ohne dass sich jemand anmelden muss):

```bash
docker exec activity-share node backend/dist/cli.js link-oidc admin <sub>
docker exec activity-share node backend/dist/cli.js unlink-oidc admin [<sub>]
docker exec activity-share node backend/dist/cli.js list-oidc
```

Der Issuer kommt aus `OIDC_ISSUER`, alternativ `--issuer <url>`. Lokal geht
dasselbe mit `npm --workspace backend run cli -- link-oidc admin <sub>`.

**Selbst verknüpfen:** Mit Passwort anmelden → Einstellungen → „Login über
Authentik“ → „Mit Authentik verbinden“. Dort lässt sich die Verknüpfung auch
wieder lösen.

### Notfallzugang

Der Passwort-Login bleibt immer nutzbar, auch wenn Authentik ausfällt. Discovery
und Schlüssel werden erst beim ersten Klick geladen (mit Cache und Retry). Ist
Authentik nicht erreichbar, startet die App trotzdem und der Button zeigt eine
Fehlermeldung.

Mit `OIDC_ONLY=true` ist das Passwort-Formular ausgeblendet. Es bleibt über
`/login?local=1` erreichbar. Alternativ `OIDC_ONLY` zurücksetzen und neu deployen.

### Android / native Apps

Eine native App gibt es nicht. Falls später eine dazukommt: Login über den Server
(Custom Tab auf `/auth/oidc/login`, Server-Flow mit dem bestehenden confidential
Client, danach einmaliger kurzlebiger Code an die App). Kein Client-Secret in der
APK, keine WebView.

![Einstellungen: Login über Authentik](screenshots/settings-authentik.png)

## Verzeichnisstruktur

```
.
├── frontend/        Vue 3 + Vite (UI, GPX-Parsing client-seitig, Canvas-Rendering)
├── backend/         Express + SQLite (Auth inkl. Authentik/OIDC, Settings, Logo-Upload, CLI)
├── screenshots/     Screenshots für dieses README
├── reference/       Original InstaGPX-Code als Referenz
├── docker-compose.yml
├── Dockerfile       Multi-Stage Build
├── CLAUDE.md        Projektvision & Spezifikation
└── problems.md      Offene Punkte / Entscheidungen
```

## Lizenz

Activity Share steht — wie das Original-Projekt InstaGPX — unter der
[GNU General Public License v3.0](LICENSE).

**InstaGPX** ([instagpx.com](https://instagpx.com)) · Original-Konzept &
Copyright (C) 2019-2020 · Jorge Moreno,
[moro.es](https://moro.es) ([@alterebro](https://twitter.com/alterebro)).

Dieses Programm ist freie Software und kann unter den Bedingungen der
GNU General Public License Version 3 verbreitet und/oder modifiziert werden.
Es wird in der Hoffnung verteilt, dass es nützlich ist, jedoch **ohne jegliche
Gewährleistung**. Details siehe <https://www.gnu.org/licenses/gpl-3.0.html>.
