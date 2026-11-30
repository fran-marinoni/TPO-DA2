# CORE simulado (`@uadenet/core`)

Simula el CORE de UADEnet: login, Gateway hacia la Biblioteca, billetera y eventos. Todo en memoria.

## Expone
- `POST /api/v1/auth/login` `{email, password}` -> `{token, user}`. Contrasena de todos: `uade1234`.
- `GET /api/v1/wallets/me` (Bearer) -> `{balance, currency}`.
- `ALL /api/v1/library/*` (Bearer): Gateway. Valida el JWT y reenvia a la Biblioteca con `X-User-Id`, `X-User-Roles`, `X-User-Permissions`, `X-Gateway-Key`, `X-Correlation-Id`. Descarta los `X-User-*` del cliente. Biblioteca caida -> 502 `LIBRARY_UNAVAILABLE`.
- `POST /api/v1/wallets/me/top-ups` (Bearer): carga de saldo (`Idempotency-Key`, pago simulado `mock-approved`).
- `/internal/v1/*` (token de servicio, ver abajo): `POST service-auth/token`, `POST wallets/{userId}/debits`, `GET wallet-transactions/by-reference`, `POST|GET events`.

## Consume
La Biblioteca en `LIBRARY_URL` (por defecto `http://127.0.0.1:4001`).

## Saldos
`u-ana` 2500 (alcanza para una sola multa de la demo), `u-laura` 0, **`u-camila` 0 (estudiante sin saldo, para probar el rechazo `WALLET_INSUFFICIENT_FUNDS`)**, el resto 2500. Para cargar saldo: `npm run cargar-saldo -w @uadenet/core -- <mail> <monto>` (usa `POST /api/v1/wallets/me/top-ups`, como el Portal del Estudiante).

## Correr
Copiar `.env.example` a `.env` y completar `JWT_SECRET`, `GATEWAY_KEY` y `SERVICE_CLIENTS` (el CORE no arranca sin ellas).

Las rutas `/internal/v1/*` siguen el contrato del CORE real: token de servicio
(`POST /internal/v1/service-auth/token` con `clientId`/`clientSecret`), permisos por
ruta, `problem+json`, débito con `Idempotency-Key` (422 sin saldo, 409
`DUPLICATE_REFERENCE`), `by-reference` y eventos con envelope. El token de `library-service`
trae `backoffice:read`, que pide el Backoffice para sus lecturas internas.
`npm run dev -w @uadenet/core` · `npm test -w @uadenet/core`
