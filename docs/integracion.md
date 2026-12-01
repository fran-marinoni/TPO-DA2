# Contratos de integración — Biblioteca (Módulo 3)

Los componentes no comparten código: solo estos contratos. Fuente: planilla
`docs/entregas/entrega-1-flujo-de-datos.xlsx` (hoja "Flujo de Datos - Biblioteca"), más dos
filas nuevas marcadas con (*) que no están en la planilla.

Las rutas `/internal/*` exigen un **token de servicio** del CORE (`POST /internal/v1/service-auth/token`
con `clientId`/`clientSecret`, enviado como `Authorization: Bearer`). Los importes viajan como string con
dos decimales y la moneda es siempre `ARS`. Los errores vienen en `application/problem+json`. El estado
de la integración con los módulos reales está en `docs/estado-integracion.md`.

## Tabla de contratos

| Módulo | Dirección | Canal | Identificador | Estructura | Ejemplo |
|---|---|---|---|---|---|
| CORE | CORE → Biblioteca | REST síncrono (Gateway) | `ALL /api/v1/library/*` | El Gateway valida el JWT y reenvía con `X-User-Id`, `X-User-Roles`, `X-User-Permissions`, `X-Gateway-Key`, `X-Correlation-Id`. Las rutas una por una están en [API de la Biblioteca](#api-de-la-biblioteca-apiv1library) | `X-User-Id: u-ana`, `X-User-Roles: student` |
| CORE | Frontend → CORE | REST síncrono | `POST /api/v1/auth/login` | Req `{email, password}`; res `{token, user}` (JWT HS256) | `{"email":"ana.garcia@uade.edu.ar","password":"uade1234"}` |
| CORE | Biblioteca → CORE | REST síncrono | `POST /internal/v1/wallets/{userId}/debits` | Header `Idempotency-Key` (= id de la sanción). Req `{amount, currency, concept, sourceModule, externalReference, description, metadata}`; res 201 `{transactionId, status, balanceAfter, …}`. 422 `WALLET_INSUFFICIENT_FUNDS` si no alcanza; 409 `DUPLICATE_REFERENCE` trae el `transactionId` existente | `{"amount":"5500.00","currency":"ARS","concept":"LIBRARY_FINE","sourceModule":"library","externalReference":"penalty/<uuid>"}` |
| CORE | Biblioteca → CORE | REST síncrono | `POST /internal/v1/events` | Envelope `{specVersion, eventId, eventType, source, occurredAt, subject, correlationId, causationId, actor, data}`, `Idempotency-Key` = `eventId`; res 202. Sale de una outbox con reintentos | `{"eventType":"library.penalty.applied.v1","source":"library","subject":"user/u-ana","data":{"userId":"u-ana","loanId":"<uuid>","daysLate":8,"amount":"5500.00","currency":"ARS"}, …}` |
| CORE | Frontend → CORE | REST síncrono | `GET /api/v1/wallets/me` (Bearer) | Res `{balance, currency}` | `{"balance":"2500.00","currency":"ARS"}` |
| Backoffice | Biblioteca → Backoffice | REST síncrono (directo, sin Gateway) | `GET /internal/v1/sites` | Token de servicio del CORE con `backoffice:read`. Res `{items: Site[], nextCursor}`; `Site = {siteId (uuid), code, name, address, city, province, country, timezone, status: ACTIVE\|INACTIVE, …}`. **Sedes disponibles para cargar stock y prestar** (solo `ACTIVE`); las `INACTIVE` se conservan para mostrar el historial | `{"items":[{"siteId":"8f1d2c3a-…-1a01","code":"MON","name":"Monserrat","city":"CABA","status":"ACTIVE",…}],"nextCursor":null}` |
| Backoffice | Biblioteca → Backoffice | REST síncrono (directo) | `GET /internal/v1/users/{userId}` | Token de servicio con `backoffice:read`. Res `UserDetail = {userId, email, firstName, lastName, documentId, fileNumber (legajo), roles, status, siteId, careers}`. 404 si no existe. **Datos del usuario** (nombre, DNI, legajo, sede) para listados, mostrador y avisos | `GET /internal/v1/users/u-ana` → `{"firstName":"Ana","lastName":"García","documentId":"41.222.333","fileNumber":"1102345",…}` |
| Backoffice | Biblioteca → Backoffice | REST síncrono (directo) | `GET /internal/v1/rates/library-late-fee?siteId=` | Token de servicio con `backoffice:read`. Res `{base: Rate, daily: Rate}`; `Rate = {amount, currency, siteId (null = global), effectiveFrom (date-time), status, …}`. **Monto de la multa por préstamo tardío**; sin tarifa propia de la sede devuelve la global | `{"base":{"amount":"5000.00","effectiveFrom":"2026-11-01T03:00:00Z",…},"daily":{"amount":"500.00",…}}` |
| Backoffice | Backoffice → Biblioteca | Cola asíncrona (AMQP) | `backoffice.rate.changed.v1` | `{rateType, amount, currency, effectiveFrom (date-time), baseAmount?, dailyAmount?, siteId? (uuid)}`. Multa = base + diaria × (días de atraso − 7); `siteId` ausente o null = todas las sedes | `{"rateType":"LIBRARY_LATE_FEE","amount":"5000.00","baseAmount":"5000.00","dailyAmount":"500.00","currency":"ARS","effectiveFrom":"2026-11-01T03:00:00Z"}` |
| Backoffice | Backoffice → Biblioteca | Cola asíncrona (AMQP) | `backoffice.location.upserted.v1` | `{locationId, siteId (uuid), name, capacity, status}` | `{"locationId":"loc-1a2b3c4d","siteId":"8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01","name":"Biblioteca - PB","capacity":120,"status":"ACTIVE"}` |

Reglas del consumidor de `rate.changed.v1`:
- Un `rateType` distinto de `LIBRARY_LATE_FEE` se confirma y se ignora.
- Van a la DLQ:
  - el JSON inválido;
  - los campos faltantes;
  - un monto no numérico;
  - una moneda distinta de ARS;
  - un `siteId` que no es UUID;
  - un `effectiveFrom` que no sea date-time ISO 8601 con zona.
- **`effectiveFrom` es date-time**, el mismo formato que `Rate.effectiveFrom` del Backoffice, por ejemplo `2026-11-01T03:00:00Z`. La tarifa rige desde ese día en hora de Buenos Aires. Por compatibilidad también se acepta una fecha sola (`2026-11-01`).
- Una tarifa con `effectiveFrom` futuro se guarda y entra en vigencia sola.

## Recepción de eventos (bus del CORE)

Los eventos del Backoffice llegan por el bus del CORE. La Biblioteca soporta las dos formas del contrato (§10):

- **Webhook** (propuesto al CORE): `POST https://asignia.app/uade-net/biblioteca-api/internal/v1/eventos`.
  - La verificación de la suscripción (`GET ...?topic=&challenge=`) devuelve el `challenge`.
  - Cada evento se acepta solo con una firma `X-UADEnet-Signature: sha256=<hmac>` válida, calculada sobre el cuerpo crudo.
  - Las suscripciones se crean con `npm run suscribir:eventos -w @uadenet/library -- --crear`. Los secretos que devuelve el CORE van en `WEBHOOK_SECRETS`.
- **Cola propia** asignada por el CORE:
  - se configura con `RABBITMQ_URL`, `RABBITMQ_COLA` y `RABBITMQ_DECLARAR_TOPOLOGIA=false` (no declaramos nada);
  - el ack se hace después de persistir, y los mensajes inválidos van a la DLQ.

En los dos casos se acepta el envelope del CORE (`{eventId, eventType, data}`) y se **deduplica por `eventId`** con la tabla `eventos_recibidos` (inbox), en la misma transacción que el efecto.

## Qué consumimos del Backoffice y cuándo

| Dato | De dónde | Cuándo se lee | Si el Backoffice no responde |
|---|---|---|---|
| Sedes | `GET /internal/v1/sites` | Al arrancar y cada 10 min. Las sedes no tienen evento (Trello G5→G8 #23), así que se consultan | Se usa la copia guardada en la tabla `sedes`, que se actualiza en cada lectura |
| Datos de la persona | `GET /internal/v1/users/{userId}` | Al mostrar préstamos o sanciones, y al buscar en el mostrador por nombre, DNI o legajo. Se cachean 5 min | El listado se muestra con "Estudiante no disponible" en vez de fallar |
| Multa vigente | `GET /internal/v1/rates/library-late-fee` (global y una por sede activa) | Al arrancar y cada 10 min. También llega por `backoffice.rate.changed.v1` | Se usan las tarifas ya guardadas en `tarifas_multa` |

- **Autenticación:** se usa el mismo token de servicio que emite el CORE para `library-service`. Sedes y multa piden `backoffice:read`; la ficha de la persona pide `backoffice:people:read`, porque tiene datos personales (card #78 de G8, confirmado por el CORE el 18/11). El Backoffice permite 120 pedidos por minuto por módulo; la caché de 5 minutos de las personas evita llegar al límite.
- **Legajo:** el del Backoffice tiene seis dígitos (`000123`). Se guarda y se busca como texto.
- **URL:** la toma de `BACKOFFICE_SERVICE_URL`. Hoy apunta al Backoffice simulado (`backoffice/`, `npm run dev -w @uadenet/backoffice`). El real, conectado al CORE real, está en `https://backend-integracion-41b2dbda.up.railway.app` (mismo contrato y mismos ids de sedes y espacios; la URL anterior, `https://backend-production-e464.up.railway.app`, sólo acepta tokens del CORE simulado hasta la entrega).
- **Búsqueda por nombre, DNI o legajo:** el Backoffice no tiene una búsqueda interna. La Biblioteca busca entre las personas que tienen préstamos, que son las únicas que pueden aparecer en el mostrador.

## API de la Biblioteca (`/api/v1/library/*`)

Es la API pública del módulo y el contrato completo está en `library/openapi.yaml` (Swagger en `/docs`). Siempre se entra por el Gateway del CORE: `https://<core>/api/v1/library/...` con el JWT de la persona. Abreviaturas de la tabla:

- **Todos** = estudiante o bibliotecaria.
- **E** = estudiante.
- **B** = bibliotecaria.
- **Propios** = un estudiante solo ve sus propios préstamos, sanciones y avisos. Si pide los de otro, recibe 404.

| Método y ruta | Quién | Para qué |
|---|---|---|
| `GET /books?q=&siteId=&category=&inStock=&sort=&cursor=` | Todos | Catálogo paginado, con disponibles por sede |
| `GET /books/{isbn}` | Todos | Ficha de un libro con su stock por sede |
| `POST /books` · `PUT /books/{isbn}` · `PATCH /books/{isbn}` | B | Alta, edición y baja lógica de un título |
| `PUT /books/{isbn}/cover` · `DELETE /books/{isbn}/cover` · `GET /covers/{archivo}` | B / Todos | Tapa del libro |
| `GET /books/{isbn}/copies` · `POST /books/{isbn}/copies` · `PATCH /books/{isbn}/copies/{code}` | B | Ejemplares de un título. **El alta pide `siteId` de una sede activa del Backoffice** |
| `GET /copies?siteId=&q=` | B | Stock por sede, ejemplar por ejemplar |
| `GET /sites` | Todos | Sedes activas (copia de `GET /internal/v1/sites` del Backoffice) |
| `GET /locations` · `GET /categories` · `GET /rules` | Todos | Ubicaciones, categorías y reglas de préstamo y multa |
| `GET /rates/late-fee?siteId=` | Todos | Multa vigente en una sede (base + diaria) |
| `GET /loans?status=&q=&siteId=` · `GET /loans/stats` | Todos (propios) | Préstamos y sus contadores |
| `GET /loans/{loanId}` | Todos (propios) | **Detalle de un préstamo**: libro, sede, vencimiento, estado, multa prevista y sanción si la tiene |
| `POST /loans` | E | Pedir un préstamo `{isbn, siteId}` |
| `POST /loans/{loanId}/renew` | E | Renovar (hasta 2 veces, 3 días cada una) |
| `POST /loans/{loanId}/return` | B | Registrar la devolución en el mostrador |
| `GET /penalties?status=&q=` · `GET /penalties/stats` | Todos (propios) | Sanciones y sus contadores |
| `GET /penalties/{penaltyId}` | Todos (propios) | **Detalle de una sanción**: monto, días de atraso, estado, `transactionId` si se cobró |
| `POST /penalties/{penaltyId}/payments` | E | Pagar la multa con el saldo (débito en el CORE) y obtener el comprobante |
| `GET /notifications` · `GET /notifications/unread-count` · `POST /notifications/read-all` · `PATCH /notifications/{id}` | E | Avisos del estudiante |
| `GET /indicators` · `GET /activities` | B | Panel de la bibliotecaria |

### A dónde redirigir desde el Portal del Estudiante

El Portal del Estudiante (G1) y la notificación que el CORE arma con `library.penalty.applied.v1` llevan al estudiante a las pantallas de la Biblioteca. Los links usan el `loanId` o el `penaltyId` (UUID) que devuelve la API o que viaja en el evento.

| Qué quiere ver | URL del portal de la Biblioteca | Dato que lo alimenta |
|---|---|---|
| Detalle de un préstamo | `https://asignia.app/uade-net/prestamos/{loanId}` | `GET /api/v1/library/loans/{loanId}` |
| Detalle de una sanción | `https://asignia.app/uade-net/sanciones/{penaltyId}` | `GET /api/v1/library/penalties/{penaltyId}` |
| Pagar una sanción | `https://asignia.app/uade-net/sanciones/{penaltyId}/pago` | `POST /api/v1/library/penalties/{penaltyId}/payments` |
| Comprobante de pago | `https://asignia.app/uade-net/comprobante/{loanId}` | `GET /api/v1/library/loans/{loanId}` |
| Mis préstamos / mis sanciones | `https://asignia.app/uade-net/prestamos` · `…/sanciones` | `GET /loans` · `GET /penalties` |

- **El evento de sanción** trae el `loanId`. Por eso el link de la notificación va al detalle del préstamo, que muestra la sanción con su botón de pago.
- **Sin sesión iniciada:** la Biblioteca pide login y después vuelve a la pantalla pedida (`/login?next=...`).
- **Si un portal prefiere mostrar los datos él mismo**, puede llamar a la API por el Gateway con el JWT del estudiante.

## Dueño de cada contrato

| Contrato | Dueño (define y versiona) | Consumidor |
|---|---|---|
| Gateway `/api/v1/library/*`, login, `wallets/me`, `wallets/{id}/debits`, `events` | `core/` (CORE) | Frontend, Biblioteca |
| `/internal/v1/sites`, `/internal/v1/users/{userId}`, `/internal/v1/rates/library-late-fee` | `backoffice/` (Backoffice) | `library/` |
| `library/openapi.yaml` (API pública de la Biblioteca) | `library/` | Frontend vía Gateway |
| `backoffice.rate.changed.v1`, `backoffice.location.upserted.v1` | `backoffice/` (publica) | `library/` (consume) |
| `library.penalty.applied.v1` | `library/` (publica) | CORE |

## Topología de RabbitMQ (solo en la simulación local)

**En el sistema real no existe el exchange `backoffice.events`.** El Backoffice publica por el bus del CORE (`POST /internal/v1/events`) y el CORE le arma a cada módulo su cola, o una suscripción por webhook. El módulo no declara colas ni bindings. Lo que sigue describe solo cómo se simula en local con `backoffice/`.

La declara la Biblioteca al arrancar (es la consumidora); el Backoffice solo
declara el exchange y publica. Mensajes persistentes, ack explícito después de
aplicar el cambio.

| Elemento | Nombre | Detalle |
|---|---|---|
| Exchange | `backoffice.events` | topic, durable. Routing keys `backoffice.rate.changed.v1` y `backoffice.location.upserted.v1` |
| Cola | `library.backoffice` | durable, binding `backoffice.#`, `x-dead-letter-exchange: library.dlx`, prefetch 10 |
| DLX | `library.dlx` | fanout, durable |
| DLQ | `library.dlq` | durable, enlazada al DLX. Recibe los `nack` sin reencolar (mensajes inválidos) |

Si RabbitMQ no está levantado, la Biblioteca arranca igual y reintenta la
conexión cada 5 s. Para ver la DLQ: `http://localhost:15672` (guest/guest).

## Ids: UUID + código legible

Como pide el contrato del CORE, préstamos y sanciones se identifican con un
**UUID v4** (`id`, `loanId`, `penaltyId`, y la `externalReference`
`penalty/{uuid}` del cobro). Para las personas se agrega un **código legible**
(`code`, `loanCode`, `penaltyCode`: `PRE-1003`, `SAN-00031`) que es lo que se
muestra en pantalla y se busca en el mostrador; nunca se usa como referencia
entre sistemas.

Las **sedes** ya usan el `siteId` (UUID) del Backoffice; la migración 005 pasó
los ids viejos (`monserrat`, `belgrano`, `pinamar`) a los UUID de la demo. Sigue
pendiente que los **usuarios** usen el UUID del Backoffice (hoy `u-ana`, ...):
los emite el login del CORE y cambia cuando se conecte el CORE real.

## Base de datos

MariaDB es **privada de la Biblioteca**: ningún otro módulo la lee ni la
escribe. El CORE y el Backoffice se enteran de lo que pasa solo por los
contratos de arriba. Es el principio de "no integración por datos": compartir
base es acoplamiento fuerte.

## Seguir un `X-Correlation-Id`

El Gateway reusa el `X-Correlation-Id` del cliente o genera uno, lo reenvía a la
Biblioteca, y la Biblioteca lo propaga en cada llamada al CORE. Se ve en la
terminal de `npm run dev` (cada línea empieza con `[core]` o `[library]` y luego viene el id):

```
[core] 7c1e…  → library POST /api/v1/library/penalties/SAN-00031/payments 201
[library] 7c1e… POST /api/v1/library/penalties/SAN-00031/payments 201 42ms
```

Para seguir un caso, mandar el header propio (`curl -H "X-Correlation-Id: demo-1" …`)
y buscar `demo-1` en las dos salidas. El CORE también lo devuelve en la respuesta.
