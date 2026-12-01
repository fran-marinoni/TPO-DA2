# Estado de la integración con los otros módulos

Última verificación: **2026-11-06**. Cada vez que se vuelva a probar, actualizá este archivo.

Mientras CORE y Backoffice no estén terminados, la Biblioteca trabaja contra los
**simuladores** del repo (`core/` y `backoffice/`). La meta es que, el día que
estén listos los módulos reales, el cambio sea sólo de configuración (URLs y
credenciales), sin tocar código.

## Resultado de los pings

### CORE

Base: `https://core-api-production-e458.up.railway.app` (Railway). Lo informó el grupo 10 en "CORE G10 · Novedades", del 04/11/2026.

| Qué | Resultado |
|---|---|
| `/health/live` y `/health/ready` | 200 (base de datos arriba) |
| `/.well-known/jwks.json` | 200: claves RSA para validar los JWT |
| `/docs-json` | 200: OpenAPI con 49 rutas |
| `POST /internal/v1/service-auth/token` con `library-service` | **200.** Token RS256 con `iss` = URL de Railway, `aud = uadenet`, `sub = service:library` y permisos `events:publish`, `wallet:debit:any` y `webhooks:manage` |
| Login con el usuario de prueba STUDENT | **200.** Responde `{accessToken, expiresIn: 900, user: {id, email, roles: ["STUDENT"], permissions, status}}` |
| `GET /api/v1/wallets/me` (STUDENT) | 200. Saldo `"0.00"`; se puede cargar con `/wallets/me/top-ups` (`wallet:credit:self`) |
| Gateway `GET /api/v1/library/books` | **502 GATEWAY_UPSTREAM_FAILURE.** El CORE no tiene configurada la URL de nuestro backend |

Permisos que pide cada ruta que nos interesa: débito `wallet:debit:any` (lo tenemos), eventos `events:publish` (lo tenemos), `by-reference` `wallet:debit:any` (lo tenemos), notificaciones `notifications:write` (**no lo tenemos**).

Los usuarios de prueba (ADMIN, STUDENT y TEACHER) los pasó el CORE por privado y **no se guardan en el repo**. No hay usuario de prueba con rol LIBRARIAN.

### Backoffice

**Actualización (19/11/2026, aviso de G8):** las rutas internas conectadas al CORE real están en
`https://backend-integracion-41b2dbda.up.railway.app/internal/v1/...` (mismo contrato `openapi-internas.yaml` y mismos ids de sedes y espacios).
Permisos: `backoffice:read` para sedes, espacios y tarifas; `backoffice:people:read` para la ficha de personas.
La Biblioteca integrada ya usa esta URL (`BACKOFFICE_SERVICE_URL`): sedes y multa sincronizan bien.
La URL anterior sigue andando sólo con tokens del CORE simulado, hasta la entrega.

Lo que sigue es la prueba del 06/11 contra la URL anterior.

Base anterior: `https://backend-production-e464.up.railway.app` (Railway, desplegado el 02/11/2026).

| Endpoint | Sin token | Interpretación |
|---|---|---|
| `GET /api/v1/health/live` | `200 {"status":"ok"}` | El servicio está vivo |
| `GET /api/v1/health/ready` | `200 {"status":"ok","checks":{"db":"up"}}` | La base de Backoffice responde |
| `GET /internal/v1/sites` | `401 UNAUTHORIZED` "Falta un token válido de CORE.", **incluso con el token de servicio real del CORE** (06/11) | El Backoffice todavía no acepta los tokens del CORE de Railway (su swagger dice que valida los del CORE simulado), y además nuestro token no trae `backoffice:read` |
| `GET /internal/v1/users/{userId}` | `401` | Idem |
| `GET /internal/v1/rates/library-late-fee` | `401` | Idem |
| `GET /api/v1/sites` | `401` | Ruta pública: pide el JWT de una persona |
| Con un token inválido | `401` | Valida la firma (no acepta cualquier cosa) |

Los errores ya vienen en `application/problem+json` con `correlationId`, como pide el contrato.

**Conclusión:** Backoffice está desplegado, pero sin la URL del CORE no se puede
pedir el token de servicio, así que ninguna lectura interna es usable todavía.

## Qué se usa mientras tanto (mocks)

| Dato | Dueño real | Fuente actual (mock) |
|---|---|---|
| Login, tokens y roles | CORE | `core/` simulado |
| Saldo y débito de multas | CORE | billetera en memoria de `core/` |
| Eventos (`library.penalty.applied.v1`) | CORE → RabbitMQ | `core/` los guarda en memoria |
| Notificaciones al alumno | CORE | tabla propia de la Biblioteca |
| Sedes | Backoffice `GET /internal/v1/sites` | `backoffice/` simulado (mismo contrato); la Biblioteca las lee al arrancar y cada 10 min |
| Personas (nombre, DNI, legajo, sede) | Backoffice `GET /internal/v1/users/{id}` | `backoffice/` simulado (mismo contrato) |
| Tarifa de multa | Backoffice `GET /internal/v1/rates/library-late-fee` + evento `backoffice.rate.changed.v1` | `backoffice/` simulado: REST (al arrancar y cada 10 min) y evento por RabbitMQ |
| Ubicaciones | Backoffice, evento `backoffice.location.upserted.v1` | seed + `backoffice/` simulado |

## Reglas que nos pasó CORE (21/10/2026)

- El login y los tokens los emite sólo CORE. Cada módulo pide su token de servicio con `clientId` y `clientSecret`.
- El portal llama a `/api/v1/{modulo}/...`, y CORE reenvía al módulo con el usuario ya verificado.
- La plata (cobros, cargas, devoluciones) la mueve sólo CORE. La Biblioteca pide el débito y no lleva saldos.
- Los eventos se mandan a CORE, que los reparte por RabbitMQ. Los módulos no publican directo ni crean colas: las piden.
- Las notificaciones (campanita y tiempo real) las manda CORE.
- Las consultas de datos pueden ir directo entre módulos (por ejemplo, Biblioteca → Backoffice para sedes y personas), siempre con el token de servicio de CORE. El que recibe lo valida con el JWKS de CORE.

## Respuestas del tablero de consultas (Trello, 09/11/2026)

- **Gateway del CORE.** Reenvía el `Authorization: Bearer <JWT original>`, junto con:
  - `X-User-Id`, `X-User-Roles`, `X-User-Permissions` y `X-User-Career-Ids`;
  - `X-Correlation-Id`, `X-Core-Timestamp` y `X-Core-Signature`. La firma es un HMAC-SHA256 en hex sobre `método\npath\nX-User-Id\nX-Correlation-Id\nX-Core-Timestamp`, con un secreto que se pasa por privado.

  **Hay que validar el JWT con el JWKS igual**: los headers no son credencial. Esto reemplaza a nuestro `X-Gateway-Key`.
- **Reescritura de rutas.** Hay respuestas contradictorias: a G5 le dijeron que se reescribe `/api/v1/store/*` a `/api/v1/*`; a G9, que se reenvía todo lo que esté bajo el prefijo. Hay que confirmar cuál aplica a Biblioteca.
- **`backoffice:read`.** Confirmado para `library-service`; ya viene en el token (verificado el 09/11). El Backoffice **solo acepta tokens del CORE simulado hasta el 18/11**.
- **Multa** (G8):
  - Fórmula: `base + diaria × (días_de_atraso − 7)`, solo si el atraso supera 7 días. Ejemplo: con 8 días, $5.000 + $500 = $5.500.
  - Puede variar por sede; no tiene tope ni varía por tipo de material.
  - El cálculo lo hace Biblioteca.
  - Se lee de `GET /internal/v1/rates/library-late-fee` con token de servicio.
  - El evento `backoffice.rate.changed.v1` suma `baseAmount`, `dailyAmount` y `siteId`, todos opcionales. `siteId` ausente o `null` significa un cambio global.
- **Sedes.** No tienen evento: se consultan con `GET /internal/v1/sites`. Los espacios llegan por `backoffice.location.upserted.v1`, que ahora puede traer `type`.
- **Eventos entrantes.** Hay dos formas de recibirlos:
  - una cola de RabbitMQ propia, con inbox, ACK y reintentos a cargo nuestro;
  - un **webhook**: `POST /internal/v1/subscriptions {eventType, callbackUrl}` (necesita `webhooks:manage`, que ya tenemos). Devuelve un secreto para validar `X-UADEnet-Signature`; reintenta a los 10 s, 60 s y 600 s; el callback tiene que ser HTTPS.

  En los dos casos hay que deduplicar por `eventId`.
- **Idempotency-Key.** Tiene que ser un UUID y dura 24 h. La nuestra ya es el UUID de la sanción.
- **Otros datos del CORE:**
  - Límite de 100 pedidos por minuto por IP en todo el CORE.
  - Cookie de refresh: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/api/v1/auth`, dura 7 días.
  - El JWT dura 15 minutos.

## Pendiente de pedir a los otros grupos (actualizado el 06/11)

- **CORE:**
  - Configurar `LIBRARY_SERVICE_URL` en el gateway con la URL pública de nuestro backend (hoy da 502). Antes hay que definir esa URL.
  - Explicar cómo se autentica el gateway ante el módulo: ¿reenvía `Authorization` para que lo validemos con el JWKS?
  - Agregar `notifications:write` y `backoffice:read` a `library-service`.
  - Crear un usuario de prueba con rol `LIBRARIAN`.
  - Asignar la cola de RabbitMQ para la Biblioteca y explicar cómo nos conectamos.
- **Backoffice:**
  - Validar los tokens del CORE real (`iss` de Railway y JWKS).
  - Dar de alta en el Backoffice a los usuarios de prueba del CORE, para tener nombre, legajo y sede. Hoy "existen solo en CORE".
  - Pendientes de antes: la fórmula de la multa (base + diaria) y la búsqueda por DNI o legajo.
