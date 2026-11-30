# Backoffice simulado (`@uadenet/backoffice`)

Simula al Backoffice (G8) en lo que la Biblioteca consume de él, con su mismo contrato
(`swagger-backoffice/openapi-internas.yaml` y los eventos acordados en el Trello).

## Servidor: lecturas internas

`npm run dev -w @uadenet/backoffice` (puerto `PORT`, por defecto 4002). Solo acepta un **token de
servicio del CORE** con el permiso `backoffice:read` (lo valida con el `JWT_SECRET` del CORE simulado).
Un token de persona da 403. Errores en `application/problem+json`.

| Ruta | Respuesta |
|---|---|
| `GET /internal/v1/sites?status=` | `{items: Site[], nextCursor}`: Monserrat, Belgrano y Pinamar, con su `siteId` (UUID) |
| `GET /internal/v1/users/{userId}` | `UserDetail` (nombre, DNI, legajo, roles, sede). 404 si no existe |
| `GET /internal/v1/rates/library-late-fee?siteId=` | `{base: Rate, daily: Rate}` vigentes (la de la sede o, si no tiene, la global). `effectiveFrom` es date-time |
| `POST /mock/library-late-fee` | Solo del simulador: cambia la multa vigente (lo usa `publish:rate`) |

## CLI: mensajes en RabbitMQ

Publica en el exchange topic `backoffice.events` (mensajes persistentes). Requiere RabbitMQ
(`docker compose up -d`); URL por `RABBITMQ_URL`.

| Comando | Routing key | Mensaje |
|---|---|---|
| `npm run publish:rate -w @uadenet/backoffice -- 6000 600 [monserrat\|<siteId>\|global] [YYYY-MM-DD]` | `backoffice.rate.changed.v1` | nueva multa `LIBRARY_LATE_FEE` (base y diaria), para una sede o todas, con `effectiveFrom` date-time (la fecha se toma como el inicio del día en Buenos Aires; sin fecha, ahora). Además la deja vigente en el servidor simulado |
| `npm run publish:location -w @uadenet/backoffice -- monserrat "Biblioteca - PB" 120` | `backoffice.location.upserted.v1` | ubicación de una sede (nombre corto de la demo o `siteId`) |
| `npm run publish:invalid -w @uadenet/backoffice` | `backoffice.rate.changed.v1` | JSON roto: termina en la cola `library.dlq` |

Sin RabbitMQ, `publish:rate` igual actualiza la multa en el servidor simulado y la Biblioteca la toma
en su próxima lectura (cada 10 min o al reiniciar).
