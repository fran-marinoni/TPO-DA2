import { randomUUID } from "node:crypto";
import amqplib from "amqplib";

const [tipo, ...args] = process.argv.slice(2);
const url = process.env.RABBITMQ_URL || "amqp://guest:guest@127.0.0.1:5672";
const backofficeUrl = process.env.BACKOFFICE_URL || "http://127.0.0.1:4002";
const SEDES: Record<string, string> = {
  monserrat: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", belgrano: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a02", pinamar: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03",
};
/** Acepta el siteId (UUID) o el nombre corto de una sede de la demo. */
const siteId = (v: string) => SEDES[v] ?? v;
/**
 * effectiveFrom es date-time, como en Rate.effectiveFrom del Backoffice. Una fecha
 * sola se toma como el comienzo de ese dia en Buenos Aires; sin fecha, ahora.
 */
const instante = (v?: string) => (v ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00-03:00` : v) : new Date()).toISOString();

let clave: string;
let cuerpo: string;
if (tipo === "rate") {
  // Multa de biblioteca = base + diaria x (dias de atraso - 7). siteId opcional: sin sede = todas.
  const [base = "5000.00", diaria = "500.00", sede, desde] = args;
  const dos = (v: string) => Number(v).toFixed(2);
  const sitio = sede && sede !== "global" ? siteId(sede) : null;
  const effectiveFrom = instante(desde);
  clave = "backoffice.rate.changed.v1";
  cuerpo = JSON.stringify({
    rateType: "LIBRARY_LATE_FEE", amount: dos(base), baseAmount: dos(base), dailyAmount: dos(diaria), currency: "ARS",
    effectiveFrom, ...(sitio ? { siteId: sitio } : {}),
  });
  // Como el Backoffice real: la tarifa queda vigente en su API (GET /rates/library-late-fee) y ademas sale el evento.
  try {
    const r = await fetch(`${backofficeUrl}/mock/library-late-fee`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ base: dos(base), daily: dos(diaria), siteId: sitio, effectiveFrom }), signal: AbortSignal.timeout(3000),
    });
    console.log(r.ok ? `[backoffice] multa vigente actualizada en ${backofficeUrl}` : `[backoffice] el Backoffice simulado respondió ${r.status}`);
  } catch {
    console.warn(`[backoffice] el Backoffice simulado no responde en ${backofficeUrl}: solo se publica el evento`);
  }
} else if (tipo === "location") {
  clave = "backoffice.location.upserted.v1";
  cuerpo = JSON.stringify({ locationId: `loc-${randomUUID().slice(0, 8)}`, siteId: siteId(args[0] ?? "monserrat"), name: args[1] ?? "Biblioteca - PB", capacity: Number(args[2] ?? 100), status: "ACTIVE" });
} else if (tipo === "invalid") {
  clave = "backoffice.rate.changed.v1";
  cuerpo = "{esto no es json";
} else {
  console.error("Uso: publish:rate -- <base> <diaria> [monserrat|<siteId>|global] [YYYY-MM-DD o date-time] | publish:location -- <sede o siteId> <nombre> <capacidad> | publish:invalid");
  process.exit(1);
}

try {
  const con = await amqplib.connect(url);
  const ch = await con.createConfirmChannel();
  await ch.assertExchange("backoffice.events", "topic", { durable: true });
  ch.publish("backoffice.events", clave, Buffer.from(cuerpo), { persistent: true, contentType: "application/json", messageId: randomUUID() });
  await ch.waitForConfirms();
  console.log(`[backoffice] publicado ${clave}: ${cuerpo}`);
  await con.close();
} catch (e) {
  console.error(`[backoffice] No se pudo publicar: RabbitMQ no responde en ${url} (${(e as Error).message}). Levantalo con "docker compose up -d".`);
  process.exit(1);
}
