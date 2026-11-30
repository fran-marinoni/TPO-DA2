# Contratos del bus de eventos del CORE (G10)

Copia de los contratos que pasó el CORE el 19/11/2026 (los originales están en su repo `contracts/`):

- `event-envelope.schema.json`: envelope obligatorio de todo evento (JSON Schema 2020-12, sin campos extra).
- `catalog.json`: campos obligatorios de `data` por `eventType`.
- `asyncapi.yml`: el bus (RabbitMQ interno de Railway, exchange `uadenet.events.v1`).

`src/integracion/contrato-eventos.test.ts` valida contra estos archivos el evento que publica la
Biblioteca y lo que exige al recibir los eventos del Backoffice. Si el CORE los actualiza, se
reemplazan acá y se corren los tests.
