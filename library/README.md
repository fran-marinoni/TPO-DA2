# @uadenet/library

Modulo Biblioteca de UADEnet. Escucha solo en `127.0.0.1:4001`; el unico acceso es a traves del Gateway del CORE.

## Expone
- API REST `/api/v1/library/*` (contrato en `openapi.yaml`, Swagger en `/docs`). Exige `X-Gateway-Key` y las cabeceras de identidad del Gateway (`X-User-Id`, `X-User-Roles`, `X-Correlation-Id`).

## Consume
- CORE, con token de servicio (`CORE_CLIENT_ID`/`CORE_CLIENT_SECRET`): `/internal/v1/wallets/{userId}/debits` (cobro de multas, con `Idempotency-Key`), `/internal/v1/wallet-transactions/by-reference` (conciliar tras un timeout) y `/internal/v1/events` (evento `library.penalty.applied.v1`, desde una outbox con reintentos).
- Backoffice (`BACKOFFICE_SERVICE_URL`, con el mismo token de servicio): `GET /internal/v1/sites` (sedes, al arrancar y cada 10 min, con copia en la tabla `sedes`), `GET /internal/v1/users/{userId}` (nombre, DNI, legajo y sede de cada persona) y `GET /internal/v1/rates/library-late-fee` (multa base + diaria vigente, global y por sede).
- Job de atrasos: al arrancar y cada 1 h sanciona los prestamos con 8 dias o mas de atraso y reintenta el debito de las multas pendientes. La outbox de eventos se vacia cada 1 min.

## Ejecutar
```
cp .env.example .env
npm run dev -w @uadenet/library     # o npm run dev en la raiz para todo el sistema
npm test -w @uadenet/library
```

## Variables de entorno
| Variable | Defecto | Uso |
|---|---|---|
| `PORT` | 4001 | puerto (siempre en 127.0.0.1) |
| `CORE_URL` | http://127.0.0.1:4000 | URL del CORE |
| `CORE_CLIENT_ID` / `CORE_CLIENT_SECRET` | (obligatorias) | credenciales del token de servicio del CORE (`library-service`) |
| `BACKOFFICE_SERVICE_URL` | `http://127.0.0.1:4002` | backend del Backoffice: sedes, personas y multa vigente |
| `GATEWAY_KEY` | - | `X-Gateway-Key` del Gateway simulado (local/demo). Se ignora si hay `JWT_JWKS_URL` |
| `JWT_JWKS_URL` | - | JWKS del CORE real: activa el Gateway real y apaga el simulado |
| `JWT_ISSUER` / `GATEWAY_SIGNATURE_SECRET` | (obligatorias con `JWT_JWKS_URL`) | emisor esperado del JWT y secreto de la firma `X-Core-Signature`; sin ellas no arranca |
| `DATABASE_URL` | (obligatoria) | conexión a MariaDB (`mariadb://usuario:clave@host:3306/base`) |
| `RABBITMQ_URL` | amqp://guest:guest@127.0.0.1:5672 | broker para los eventos del Backoffice |
| `PORTADAS_DIR` | ./archivos/portadas | dónde se guardan las portadas subidas (datos de usuario: fuera de git, con backup) |
| `SEED_DEMO` | false | `true` carga los datos de demo si la base está vacía. Nunca en producción |
