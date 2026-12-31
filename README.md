# Fantasy Commissioner AI

A Yahoo Fantasy Football commissioner assistant for league data, weekly awards, power rankings, and newsletters.

## Current implementation

- Express web server and health endpoint
- Yahoo OAuth 2.0 authorization-code flow (read-only scope: `fspt-r`)
- Encrypted-at-rest token storage using AES-256-GCM
- Automatic access-token refresh
- Initial authenticated Yahoo league-discovery endpoint
- API status and disconnect endpoints

## Requirements

- Node.js 20+
- A Yahoo Developer application with approved Yahoo Fantasy Sports API access
- Yahoo application client ID and client secret
- A callback URL registered exactly as `YAHOO_REDIRECT_URI`

Yahoo's current developer information describes an application submission and review process for Fantasy API access. Creating an OAuth app or obtaining an OAuth token alone does not guarantee the Fantasy Sports API is authorized. See the [Yahoo Fantasy API developer page](https://sports.yahoo.com/developer/) and [official API documentation](https://sports.yahoo.com/developer/docs/).

## Local setup

1. Copy `.env.example` to `.env`.
2. Fill in the Yahoo client ID and secret. Do not commit `.env` or paste secrets into chat.
3. Generate a 32-byte encryption key:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

4. Put that value in `TOKEN_ENCRYPTION_KEY`.
5. In the Yahoo Developer app, register this exact callback URL:

   ```
   http://localhost:3000/auth/yahoo/callback
   ```

6. Install and run:

   ```bash
   npm install
   npm start
   ```

7. Open `http://localhost:3000` and choose Connect Yahoo.

## Environment variables

See `.env.example`. In production, set these as deployment environment variables. Keep the encrypted token file on persistent storage and back it up securely. Do not use an ephemeral filesystem for a long-lived Yahoo connection.

## Endpoints

- `GET /health` — service health
- `GET /api/config-status` — reports which required environment variables are missing (never returns their values)
- `GET /auth/yahoo` — starts Yahoo authorization
- `GET /auth/yahoo/callback` — OAuth callback
- `GET /api/status` — connection status
- `GET /api/leagues` — retrieves the authenticated user's Yahoo leagues
- `POST /api/disconnect` — removes the locally stored token

## Important

This is the first integration milestone, not the completed commissioner application. The league response is currently returned as Yahoo provides it; normalization, league selection, matchup/roster/standings data, award calculations, and newsletter generation are subsequent milestones.

Use the API only within Yahoo's approved access and data-use terms. The app requests read-only access.
