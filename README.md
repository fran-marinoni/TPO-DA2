# UADEnet · Biblioteca (Módulo 3)

Módulo Biblioteca de UADEnet: catálogo con stock por sede, préstamos y renovaciones,
devolución en mostrador, sanciones por atraso con cobro automático desde la billetera
institucional del CORE, avisos al estudiante y panel de la bibliotecaria.

Desarrollo de Aplicaciones II · UADE · Grupo 3 · Barbieri · Brandt · Buiz · Marinoni · Sanguineti

- **Versión integrada** (CORE de G10 y Backoffice de G8 reales): https://asignia.app/uade-net/
- **Demo** (CORE y Backoffice simulados, la misma que se levanta en local): https://asignia.app/uade-net-demo/
- **Informe de vistas, arquitectura e integraciones:** [`docs/entregas/informe-vistas-arquitectura-integraciones.pdf`](docs/entregas/informe-vistas-arquitectura-integraciones.pdf)

## Arquitectura en una mirada

```
 Portal de la Biblioteca (Next.js 15)
        │  /api/v1/library/*  + JWT
        ▼
 CORE (G10): Auth · API Gateway · Billetera · Bus de eventos
        │  reenvía con X-User-*, X-Correlation-Id y X-Core-Signature (HMAC)
        ▼
 Biblioteca (library/, Express 5 + TypeScript) ──► MariaDB 11.4 (privada del módulo)
        │   ├─ débito de multas idempotente ─────────► Billetera del CORE
        │   ├─ library.penalty.applied.v1 (outbox) ──► Bus de eventos del CORE
        │   └─ sedes, personas y tarifa de la multa ─► Backoffice (G8)
        ◄── eventos del Backoffice por webhook firmado (o cola RabbitMQ en local)
```

- Capas en `library/src`: `http/` (rutas, validación, auth) → `servicios/` (casos de uso) → `dominio/` (reglas puras) → `datos/` (repositorio MariaDB o en memoria) e `integracion/` (clientes del CORE y el Backoffice).
- La Biblioteca no tiene usuarios ni saldos propios: la identidad y el dinero son del CORE; sedes, personas y tarifas, del Backoffice.
- `core/` y `backoffice/` son **simuladores** de los módulos de los otros grupos que respetan sus contratos. Pasar a los reales es cambiar variables de entorno (ver más abajo).
- Detalle completo en el informe y en [`docs/integracion.md`](docs/integracion.md).

## Estructura del repositorio

| Ruta | Contenido |
|---|---|
| `frontend/` | Portal de la Biblioteca (Next.js 15, React 19, TanStack Query, Tailwind 4) |
| `library/` | API de la Biblioteca, migraciones, seed de la demo y contratos OpenAPI (`openapi.yaml`, `openapi-integraciones.yaml`) |
| `core/` | CORE simulado |
| `backoffice/` | Backoffice simulado y publicador de eventos de prueba |
| `docker-compose.yml`, `docker/` | MariaDB y RabbitMQ para desarrollo |
| `docs/` | Contratos de integración, estado de la integración, detalles del proyecto |
| `docs/entregas/` | Entregables de la materia (mockups, planillas, informes en PDF) |
| `docs/informe/` | Fuente HTML y capturas del informe (`generar-pdf.cjs` lo regenera) |

## Qué se levanta

Es un monorepo con npm workspaces. Un solo comando levanta los cuatro procesos:

| Carpeta | Qué es | Puerto |
|---|---|---|
| `frontend/` | Pantallas del estudiante y de la bibliotecaria (Next.js) | 3000 |
| `core/` | CORE simulado: login, Gateway, billetera y eventos | 4000 |
| `library/` | API de la Biblioteca | 4001 |
| `backoffice/` | Backoffice simulado: sedes, personas y tarifa de la multa | 4002 |

RabbitMQ y MariaDB corren en Docker.

## Requisitos

| Herramienta | Versión |
|---|---|
| [Node.js](https://nodejs.org) | 22 o superior (trae npm 10) |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | reciente, con Docker Compose |

Estos puertos tienen que estar libres: **3000**, **4000**, **4001**, **4002**, **3306** (MariaDB), **5672** y **15672** (RabbitMQ).

```bash
node --version      # v22.x o mayor
docker compose version
```

## Instalación (una sola vez)

1. **Instalar las dependencias** en la raíz del proyecto. npm instala las de los cuatro componentes.

   ```bash
   npm install
   ```

2. **Crear los archivos de configuración** copiando los de ejemplo. Los valores de ejemplo ya funcionan en local; no hace falta editarlos.

   En Git Bash, macOS o Linux:

   ```bash
   cp .env.example .env
   cp core/.env.example core/.env
   cp library/.env.example library/.env
   cp backoffice/.env.example backoffice/.env
   cp frontend/.env.example frontend/.env
   ```

   En PowerShell:

   ```powershell
   Copy-Item .env.example .env
   Copy-Item core/.env.example core/.env
   Copy-Item library/.env.example library/.env
   Copy-Item backoffice/.env.example backoffice/.env
   Copy-Item frontend/.env.example frontend/.env
   ```

3. **Abrir Docker Desktop**, esperar a que diga que está corriendo y levantar RabbitMQ y MariaDB. La primera vez descarga las imágenes y tarda unos minutos.

   ```bash
   docker compose up -d
   docker compose ps          # los dos servicios tienen que figurar "running"
   ```

No hay que correr scripts de base de datos. La primera vez que arranca, la Biblioteca crea las tablas y carga los datos de la demo.

## Cómo correrlo

Cada vez que quieras usarlo, con Docker Desktop abierto, desde la raíz del proyecto:

```bash
docker compose up -d       # RabbitMQ y MariaDB (si ya estaban levantados, no hace nada)
npm run dev                # frontend, CORE, Biblioteca y Backoffice en paralelo
```

Arrancó bien si en la terminal aparecen estas líneas:

- `[core] escuchando en 127.0.0.1:4000`
- `[library] escuchando en 127.0.0.1:4001`
- `[backoffice] Backoffice simulado en 127.0.0.1:4002`
- `[library] consumidor RabbitMQ listo (cola library.backoffice)`
- `Ready`, del frontend

Después abrí **http://localhost:3000**. Tiene que ser `localhost` y no `127.0.0.1`, porque el CORE solo acepta pedidos desde ese origen.

### Cuentas de la demo

| Perfil | Mail | Contraseña |
|---|---|---|
| Estudiante | `ana.garcia@uade.edu.ar` | `uade1234` |
| Bibliotecaria | `laura.fernandez@uade.edu.ar` | `uade1234` |
| Estudiante sin saldo | `camila.ruiz@uade.edu.ar` | `uade1234` |

La pantalla de login tiene atajos para las dos primeras.

### Detenerlo

Primero `Ctrl+C` en la terminal de `npm run dev`. Después `docker compose stop` para apagar RabbitMQ y MariaDB; los datos se conservan.

## Tests

```bash
npm test                   # tests de todos los componentes
```

Los tests contra MariaDB real se saltean si no está definida `MARIADB_TEST_URL`. Para correrlos, usá la base `biblioteca_test` que crea Docker:

```bash
MARIADB_TEST_URL=mariadb://biblioteca:biblioteca-dev@127.0.0.1:3306/biblioteca_test npm test -w @uadenet/library
```

## Modo producción

```bash
npm run build              # compila library/ y core/ a dist/ y el frontend
npm start                  # corre los cuatro procesos compilados
```

- En la Biblioteca, con `NODE_ENV=production` **no** se carga la demo aunque `SEED_DEMO=true`. Las migraciones se aplican solas al arrancar (o con `npm run db:migrar -w @uadenet/library`).
- Para servir el frontend bajo un subpath (como `/uade-net`), definir `NEXT_PUBLIC_BASE_PATH` antes del build.
- Las portadas subidas se guardan en `PORTADAS_DIR` (por defecto `library/archivos/portadas`, fuera de git): incluir esa carpeta en el backup junto con la base.

## Conectar con el CORE y el Backoffice reales

Todo se configura en `library/.env` (los nombres están en `library/.env.example`); no hace falta tocar código.

| Variable | Para qué |
|---|---|
| `CORE_URL`, `CORE_CLIENT_ID`, `CORE_CLIENT_SECRET` | URL del CORE y credenciales del cliente de servicio `library-service` (las entrega el CORE) |
| `JWT_JWKS_URL`, `JWT_ISSUER`, `JWT_AUDIENCE` | Validar el JWT del CORE con sus claves públicas (RS256). Con `JWT_JWKS_URL` se apaga el Gateway simulado (`GATEWAY_KEY` se ignora) |
| `GATEWAY_SIGNATURE_SECRET`, `GATEWAY_PATH_PREFIX` | Verificar la firma `X-Core-Signature` del Gateway. Con `JWT_JWKS_URL`, `JWT_ISSUER` y `GATEWAY_SIGNATURE_SECRET` son obligatorias: sin ellas la Biblioteca no arranca |
| `BACKOFFICE_SERVICE_URL` | URL del Backoffice (sedes, personas, tarifa de la multa) |
| `WEBHOOK_SECRETS`, `WEBHOOK_CALLBACK_URL` | Recibir eventos por webhook. Las suscripciones se crean con `npm run suscribir:eventos -w @uadenet/library -- --crear` |
| `RABBITMQ_URL`, `RABBITMQ_COLA`, `RABBITMQ_DECLARAR_TOPOLOGIA` | Alternativa al webhook: cola asignada por el CORE (con el bus real, `RABBITMQ_DECLARAR_TOPOLOGIA=false`) |

En el frontend, `NEXT_PUBLIC_CORE_URL` apunta al CORE (login, Gateway y billetera). `npm run probar:core -w @uadenet/library` verifica el token de servicio y los permisos contra el CORE de `CORE_URL`, sin escribir nada. Las herramientas de línea de comandos usan solo `CORE_URL`; para apuntarlas a otro CORE, pasala explícita (`CORE_URL=https://... npm run probar:core -w @uadenet/library`). El estado de la integración con los módulos reales está en [`docs/estado-integracion.md`](docs/estado-integracion.md).

**Nunca subir los `.env`**: están en `.gitignore`. Los `.env.example` solo traen valores de desarrollo.

## Problemas comunes

| Síntoma | Solución |
|---|---|
| `error during connect … dockerDesktopLinuxEngine` | Docker Desktop no está corriendo. Abrilo, esperá a que inicie y corré `docker compose up -d` |
| La Biblioteca termina con `No se pudo conectar a MariaDB` | MariaDB está apagada. Corré `docker compose up -d` |
| `RabbitMQ no disponible …; reintento en 5 s` en el log | RabbitMQ está apagado. Corré `docker compose up -d`; la Biblioteca se reconecta sola y mientras tanto funciona igual |
| `EADDRINUSE` en 3000, 4000, 4001 o 4002 | Quedó otra instancia corriendo. Cerrá la otra terminal de `npm run dev` y volvé a arrancar |
| El login falla con un error de red o de CORS | Abrí la app en `http://localhost:3000`, no en `127.0.0.1:3000` |
| Los préstamos de la demo aparecen todos vencidos | Los datos se cargaron hace muchos días. Borrá el volumen con `docker compose down -v` y volvé a levantar todo para que se carguen de nuevo |

Más información: los contratos con el CORE y el Backoffice están en `docs/integracion.md`; las reglas de negocio, la base de datos y otros comandos, en `docs/detalles-del-proyecto.md`.
