# Detalles del proyecto — Biblioteca UADEnet

Información complementaria al `README.md` (que solo explica cómo correr el módulo).
Los contratos con otros módulos están en `docs/integracion.md`.

## Recorrido del cobro de multas

Las multas se **debitan solas** del saldo del alumno apenas se generan (y el job las
reintenta). Si no hay saldo, quedan pendientes y el alumno puede pagarlas después
desde "Sanciones" → "Pagar".

La demo arranca preparada para mostrar los dos caminos:

1. **Débito automático:** Ana tiene $2.500, que alcanzan para una de sus dos multas
   de la maqueta. Al arrancar la Biblioteca, esa se cobra sola (queda "cobrada" y a
   Ana le llega el aviso "Multa debitada de tu saldo").
2. **Sin saldo → carga → pago:** la otra queda pendiente. Entrando como Ana a
   "Sanciones" → "Pagar", el sistema avisa que no tiene saldo. Para seguir, se carga
   saldo como lo haría el Portal del Estudiante y se vuelve a pagar:

   ```bash
   npm run cargar-saldo -w @uadenet/core -- ana.garcia@uade.edu.ar 5000
   ```

La multa sigue la fórmula acordada con Backoffice: **base + diaria × (días de atraso − 7)**,
desde el día 8 (con la tarifa de la demo, 8 días = $5.500). Las multas de la maqueta
conservan su monto histórico de $2.500. Camila no tiene saldo: sirve para mostrar
el rechazo por fondos insuficientes.

## Publicar mensajes del Backoffice

Con RabbitMQ levantado y la Biblioteca corriendo:

```bash
npm run publish:rate -w @uadenet/backoffice -- 6000 600 global 2026-11-01   # base, diaria, sede (o global), desde
npm run publish:location -w @uadenet/backoffice -- monserrat "Biblioteca - PB" 120
npm run publish:invalid -w @uadenet/backoffice      # termina en la DLQ
```

Detalle en `backoffice/README.md`.

## Dónde mirar

- **Swagger de la Biblioteca:** `http://127.0.0.1:4001/docs` (API interna) y `http://127.0.0.1:4001/docs/integraciones` (lo que expone, consume y publica hacia el CORE y el Backoffice). Archivos: `library/openapi.yaml` y `library/openapi-integraciones.yaml`.
- **Eventos recibidos por el CORE simulado:** `GET http://localhost:4000/internal/v1/events`
  con un token de servicio que tenga `events:read` (como en el CORE real).
- **Probar la integración con el CORE real:** `npm run probar:core -w @uadenet/library`
  (solo lectura; con `-- --escribir` y un usuario de prueba hace un débito de $1).
- **RabbitMQ:** `http://localhost:15672` (guest/guest): cola `library.backoffice` y DLQ `library.dlq`.
- **Contratos y trazabilidad:** `docs/integracion.md`.

## Base de datos (MariaDB)

La Biblioteca usa MariaDB 11.4 (servicio `mariadb` de `docker-compose.yml`,
conector oficial, sin ORM), implementada como un `Repositorio` más.

- **Esquema:** migraciones versionadas en `library/src/datos/migraciones/`
  (`001_inicial.ts`, `002_...`), registradas en la tabla `schema_migraciones`. Se
  aplican solas al arrancar la Biblioteca (con un lock, así dos instancias no
  chocan) o a mano con `npm run db:migrar -w @uadenet/library`. **Una migración
  aplicada no se edita nunca:** cualquier cambio va en una migración nueva.
- **Seed de demo:** con `SEED_DEMO=true` (o `npm run db:seed -w @uadenet/library`)
  y solo si la base está vacía, relativo a la fecha de arranque. Con
  `NODE_ENV=production` no se siembra nunca.
- **IDs:** préstamos y sanciones usan UUID como clave (rutas, referencias de
  cobro, eventos) y un código legible aparte (`PRE-1009`, `SAN-00032`) que asigna
  la base con `AUTO_INCREMENT`.
- **Reglas en la base:** un préstamo abierto por ejemplar y uno por usuario y
  título, una sanción por préstamo, código de retiro único entre préstamos
  abiertos y FKs compuestas para que `isbn`/`user_id` copiados no diverjan. La
  concurrencia se resuelve con bloqueos por fila (`FOR UPDATE`, `SKIP LOCKED`).
- **Portadas:** `libros.portada_url` guarda `/covers/<archivo>` (imagen subida desde
  el admin, guardada en `PORTADAS_DIR`) o una URL externa `https://`. El portal
  achica la imagen antes de subirla (máx. 900 px, JPEG) y la Biblioteca verifica
  el tipo por el contenido. Las 12 portadas de la demo están en
  `library/src/datos/portadas-demo/` y el seed las copia al almacén.
- **Base de tests:** `biblioteca_test`, aparte porque los tests borran las tablas.
  Los tests de MariaDB se saltean si falta `MARIADB_TEST_URL`; incluyen pruebas
  de concurrencia real (último ejemplar, pago doble) que en memoria no se pueden
  verificar.
- **Resetear los datos de desarrollo:** borrar las tablas de `biblioteca`, o el
  volumen (`docker compose down -v`), y reiniciar la Biblioteca para que corra
  las migraciones y el seed.

```bash
MARIADB_TEST_URL=mariadb://biblioteca:biblioteca-dev@127.0.0.1:3306/biblioteca_test npm test -w @uadenet/library
```

En PowerShell:

```powershell
$env:MARIADB_TEST_URL="mariadb://biblioteca:biblioteca-dev@127.0.0.1:3306/biblioteca_test"; npm test -w @uadenet/library
```

`docker/mariadb-init.sql` crea `biblioteca_test`, pero solo cuando el volumen
`mariadb-datos` es nuevo. Si el volumen ya existía, creala una vez a mano:

```bash
docker compose exec mariadb mariadb -uroot -p<MARIADB_ROOT_PASSWORD> -e "CREATE DATABASE IF NOT EXISTS biblioteca_test; GRANT ALL ON biblioteca_test.* TO 'biblioteca'@'%';"
```

La base es privada de la Biblioteca: ningún otro módulo la lee.

## Escalado y comunicación (ideas de la materia)

- **Componentes con dueño:** cada carpeta es un componente que un equipo podría
  poseer y desplegar por separado (code ownership).
- **Contratos, no código compartido:** los componentes no se importan entre sí;
  se relacionan por `library/openapi.yaml` y `docs/integracion.md`.
- **Acoplamiento débil:** el frontend solo habla con el CORE; el Gateway valida el
  JWT y reenvía a la Biblioteca (que exige `X-Gateway-Key`). El Backoffice solo
  conoce la cola, no a la Biblioteca.
- **Síncrono vs asíncrono:** REST para lo que necesita respuesta ya (login,
  débito de la multa, consulta de usuarios); AMQP para lo que puede esperar
  (tarifas y ubicaciones del Backoffice), con ack explícito y DLQ para no perder
  mensajes. Si RabbitMQ cae, la app sigue funcionando.
- **Trazabilidad:** `X-Correlation-Id` viaja del Gateway a la Biblioteca y de ahí
  al CORE, y aparece en los logs de ambos.

## Reglas de negocio

Viven en `library/` (el frontend solo formatea).

| Regla | Valor |
|---|---|
| Plazo de préstamo | 14 días corridos |
| Próximo a vencer | faltan 3 días o menos |
| Umbral de sanción | día 8 de atraso (un job la detecta al arrancar y cada hora) |
| Monto de la multa | base + diaria × (días de atraso − 7), por sede; demo: $5.000 + $500/día. Lo define el Backoffice (`backoffice.rate.changed.v1`) |
| Renovación | +3 días, máximo 2 |
| Validación de ISBN | ISBN-10 o ISBN-13 con dígito verificador |
| Cobro de la multa | se debita sola del saldo institucional; si no alcanza, queda pendiente y se reintenta |
| Bloqueo por deuda | con una multa impaga no se pueden pedir préstamos |
| Sedes | las define el Backoffice (`GET /internal/v1/sites`); en la demo, Monserrat, Belgrano y Pinamar |

## Identidad visual

Azul institucional `#1A2B4B`, azul secundario `#2D5DA1`, verde `#127453`, rojo
`#D32F2F`, neutro `#F8F9FA`. Tipografías Libre Caslon Text (títulos) y Hanken
Grotesk (texto). Diseñado a 1280px; debajo de 1024px el menú pasa a drawer y
debajo de 768px las tablas se apilan como tarjetas.
