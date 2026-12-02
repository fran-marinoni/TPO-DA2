import { randomUUID } from "node:crypto";
import * as mariadb from "mariadb";
import { almacenEnDisco } from "./datos/archivos.js";
import { crearRepositorioMariaDB, sembrarDemo } from "./datos/mariadb.js";
import { migrar } from "./datos/migrar.js";
import { hoyReal } from "./dominio/reglas.js";
import { crearApp } from "./http/app.js";
import { iniciarConsumidor } from "./integracion/backoffice.js";
import { BackofficeHttp } from "./integracion/backoffice-http.js";
import { CoreHttp } from "./integracion/core.js";
import { ClienteServicio } from "./integracion/servicio.js";
import { VerificadorJwt } from "./integracion/jwks.js";
import { publicarPendientes } from "./servicios/eventos.js";
import { reintentarCobros, sincronizarTarifas } from "./servicios/sanciones.js";
import { cargarSedesGuardadas, sincronizarSedes } from "./servicios/sedes.js";
import { crearLogger } from "./log.js";
import { detectarAtrasos } from "./servicios/deteccion.js";

const log = crearLogger();
const env = (k: string, d = "") => process.env[k] || d;
const gatewayKey = env("GATEWAY_KEY");
const databaseUrl = env("DATABASE_URL");
const clientId = env("CORE_CLIENT_ID");
const clientSecret = env("CORE_CLIENT_SECRET");
// JWT del CORE real (contrato §4): si se configura el JWKS, la API acepta el Bearer que reenvía el Gateway real.
const jwksUrl = env("JWT_JWKS_URL");
const verificadorJwt = jwksUrl
  ? new VerificadorJwt({ jwksUrl, issuer: env("JWT_ISSUER"), audience: env("JWT_AUDIENCE", "uadenet") })
  : undefined;
// Con el Gateway real (JWKS) se exige controlar el emisor y la firma del Gateway: sin eso el arranque falla (W-52).
if (verificadorJwt && (!env("JWT_ISSUER") || !env("GATEWAY_SIGNATURE_SECRET"))) {
  log.fatal("Con JWT_JWKS_URL también hacen falta JWT_ISSUER y GATEWAY_SIGNATURE_SECRET.");
  process.exit(1);
}
// Con el Gateway real, el modo simulado (X-Gateway-Key + X-User-*) queda apagado (W-24).
if (verificadorJwt && gatewayKey) log.warn("GATEWAY_KEY se ignora: con JWT_JWKS_URL solo se acepta el Gateway real del CORE.");
if ((!gatewayKey && !verificadorJwt) || !databaseUrl || !clientId || !clientSecret) {
  log.fatal("Faltan GATEWAY_KEY (o JWT_JWKS_URL), DATABASE_URL, CORE_CLIENT_ID o CORE_CLIENT_SECRET. Copiá library/.env.example a library/.env.");
  process.exit(1);
}
const puerto = Number(env("PORT", "4001"));
const host = env("BIND_HOST", "127.0.0.1");
const INTERVALO_JOB_MS = 60 * 60 * 1000;
/** La outbox se vacia seguido: un evento no deberia esperar una hora si el CORE volvio. */
const INTERVALO_OUTBOX_MS = 60 * 1000;
/** Sedes y multa del Backoffice: cambian poco, pero una sede nueva tiene que aparecer sin reiniciar. */
const INTERVALO_BACKOFFICE_MS = 10 * 60 * 1000;

// URL.canParse evita que una DATABASE_URL mal escrita tire una excepcion en vez del mensaje.
const hostBase = URL.canParse(databaseUrl) ? new URL(databaseUrl).host : "(DATABASE_URL inválida)";
const pool = mariadb.createPool(databaseUrl);
// Fuera del repo y con backup aparte: son datos de usuario, no codigo.
const archivos = almacenEnDisco(env("PORTADAS_DIR", "./archivos/portadas"));
const repo = await (async () => {
  // Las migraciones pendientes se aplican al arrancar (con lock: varias instancias no chocan).
  await migrar(pool, (m) => log.info(m));
  if (env("SEED_DEMO") === "true") {
    if (env("NODE_ENV") === "production") log.warn("SEED_DEMO ignorado: NODE_ENV=production");
    else if (await sembrarDemo(pool, hoyReal(), archivos)) log.info("datos de demo cargados");
  }
  return crearRepositorioMariaDB(pool);
})().catch((e: Error) => {
  log.fatal({ err: e }, `No se pudo preparar la base en ${hostBase}. ¿Levantaste \`docker compose up -d\`?`);
  process.exit(1);
});
// CORE: token de servicio con clientId/clientSecret (contrato §4). El mismo token sirve para el
// Backoffice (permiso backoffice:read): sedes, personas y multa vigente (openapi-internas.yaml).
const coreUrl = env("CORE_URL", "http://127.0.0.1:4000");
const clienteCore = new ClienteServicio({ tokenUrl: coreUrl, clientId, clientSecret });
// El token para el Backoffice puede venir de otro CORE (hoy el Backoffice real solo acepta los del
// CORE simulado de G8). Sin BACKOFFICE_TOKEN_URL se usa el mismo token del CORE.
const tokenBackofficeUrl = env("BACKOFFICE_TOKEN_URL");
const clienteBackoffice = tokenBackofficeUrl
  ? new ClienteServicio({ tokenUrl: tokenBackofficeUrl, clientId: env("BACKOFFICE_CLIENT_ID", clientId), clientSecret: env("BACKOFFICE_CLIENT_SECRET", clientSecret) })
  : clienteCore;
const backoffice = new BackofficeHttp({
  url: env("BACKOFFICE_SERVICE_URL", "http://127.0.0.1:4002"),
  cliente: clienteBackoffice,
  candidatos: () => repo.usuariosConPrestamos(),
});
const core = new CoreHttp({ url: coreUrl, cliente: clienteCore }, backoffice);
await cargarSedesGuardadas(repo);
// RabbitMQ: en local, el simulador (declara su topologia). Con el bus del CORE: la cola que asigne el CORE y
// RABBITMQ_DECLARAR_TOPOLOGIA=false. Sin RABBITMQ_URL no se conecta (los eventos pueden llegar por webhook).
const rabbitUrl = env("RABBITMQ_URL");
const consumidor = rabbitUrl
  ? iniciarConsumidor(rabbitUrl, repo, log, { cola: env("RABBITMQ_COLA", "library.backoffice"), declararTopologia: env("RABBITMQ_DECLARAR_TOPOLOGIA", "true") === "true" })
  : undefined;
// Firma del Gateway real (X-Core-Signature). El prefijo es el que nginx le saca a la ruta y el CORE incluye al firmar.
const secretoGateway = env("GATEWAY_SIGNATURE_SECRET");
const firmaGateway = secretoGateway ? { secreto: secretoGateway, prefijo: env("GATEWAY_PATH_PREFIX", "") } : undefined;
const webhookSecretos = env("WEBHOOK_SECRETS").split(",").map((x) => x.trim()).filter(Boolean);
const app = crearApp({ repo, core, archivos, gatewayKey, verificadorJwt, webhookSecretos, firmaGateway, log, estadoMensajeria: consumidor?.estado });
if (verificadorJwt) log.info({ jwksUrl, issuer: env("JWT_ISSUER") }, "se aceptan JWT del CORE real (JWKS)");

/**
 * Deteccion de atrasos. El lock de la base hace que, con varias instancias,
 * corra una sola; y si una corrida tarda mas que el intervalo, la siguiente
 * se saltea en vez de solaparse.
 */
async function jobAtrasos(): Promise<void> {
  const correlationId = randomUUID();
  try {
    const ctx = { repo, core, hoy: hoyReal(), correlationId };
    const r = await repo.conLock("biblioteca_job_atrasos", async () => ({
      sanciones: (await detectarAtrasos(ctx)).length,
      // Multas que quedaron sin debitar (sin saldo o CORE caido): se reintenta el debito automatico.
      cobradas: await reintentarCobros(ctx),
    }));
    if (r === undefined) log.info({ correlationId }, "job atrasos: ya corre en otra instancia");
    else log.info({ correlationId, ...r }, "job atrasos terminado");
  } catch (e) {
    log.error({ correlationId, err: e }, "job atrasos falló");
  }
}

/**
 * Lecturas del Backoffice: sedes (no tienen evento) y multa vigente (complementa
 * a backoffice.rate.changed.v1). Si el Backoffice no responde se sigue con la
 * copia guardada en la base; se reintenta en la proxima vuelta.
 */
async function jobBackoffice(): Promise<void> {
  const correlationId = randomUUID();
  try {
    const sedes = await sincronizarSedes(repo, backoffice, correlationId);
    const tarifas = await sincronizarTarifas(repo, backoffice, correlationId);
    log.info({ correlationId, sedes, tarifasNuevas: tarifas }, "Backoffice: sedes y multa sincronizadas");
  } catch (e) {
    log.warn({ correlationId, err: e }, "Backoffice no disponible: se usan las sedes y tarifas guardadas");
  }
}

const servidor = app.listen(puerto, host, () => {
  log.info(`escuchando en ${host}:${puerto}`);
  // Primero el Backoffice: el job de atrasos calcula multas con su tarifa.
  void jobBackoffice().then(() => jobAtrasos());
});
const intervalo = setInterval(() => void jobAtrasos(), INTERVALO_JOB_MS);
const intervaloBackoffice = setInterval(() => void jobBackoffice(), INTERVALO_BACKOFFICE_MS);
async function jobOutbox(): Promise<void> {
  try {
    const n = await repo.conLock("biblioteca_outbox", () => publicarPendientes({ repo, core, hoy: hoyReal(), correlationId: randomUUID() }));
    if (n) log.info({ publicados: n }, "outbox: eventos publicados en el CORE");
  } catch (e) {
    log.warn({ err: e }, "outbox: no se pudo publicar");
  }
}
const intervaloOutbox = setInterval(() => void jobOutbox(), INTERVALO_OUTBOX_MS);

/** Apagado ordenado: deja de aceptar pedidos, termina los que estan en curso y cierra conexiones. */
let apagando = false;
async function apagar(senal: string): Promise<void> {
  if (apagando) return;
  apagando = true;
  log.info({ senal }, "apagando");
  clearInterval(intervalo);
  clearInterval(intervaloOutbox);
  clearInterval(intervaloBackoffice);
  const corte = setTimeout(() => {
    log.warn("apagado forzado: quedaron pedidos colgados");
    process.exit(1);
  }, 10_000);
  corte.unref();
  await new Promise<void>((ok) => servidor.close(() => ok()));
  await consumidor?.detener().catch(() => undefined);
  await pool.end().catch(() => undefined);
  log.info("apagado completo");
  process.exit(0);
}
process.on("SIGTERM", () => void apagar("SIGTERM"));
process.on("SIGINT", () => void apagar("SIGINT"));
