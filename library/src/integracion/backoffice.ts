import amqplib from "amqplib";
import { fechaEnZona, hoyReal } from "../dominio/reglas.js";
import type { FechaISO, Location, SedeId } from "../dominio/tipos.js";
import type { Repositorio } from "../datos/repositorio.js";
import type { Logger } from "../log.js";

export type Resultado = "aplicado" | "ignorado" | "invalido" | "duplicado";

export const RATE_KEY = "backoffice.rate.changed.v1";
export const LOCATION_KEY = "backoffice.location.upserted.v1";
const REINTENTO_MS = 5000;

/** siteId del Backoffice: UUID. No se exige que ya este en nuestra lista: puede ser una sede recien creada. */
const esSiteId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const esTexto = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const esObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Efecto de un mensaje valido, para aplicarlo dentro de una transaccion. */
type Efecto = { tipo: "ignorar" } | { tipo: "aplicar"; hacer: (r: Repositorio) => Promise<void> };

function efectoDe(eventType: string, m: Record<string, unknown>): Efecto | "invalido" {
  if (eventType === RATE_KEY) {
    // Formato acordado con G8: baseAmount + dailyAmount (+ siteId opcional, null = global).
    // `amount` sigue siendo obligatorio en el contrato y, si no vienen los nuevos, es la base sin diaria.
    if (!esTexto(m.rateType) || !esTexto(m.amount) || !esTexto(m.currency) || !esTexto(m.effectiveFrom)) return "invalido";
    if (m.rateType !== "LIBRARY_LATE_FEE") return { tipo: "ignorar" };
    const monto = (v: unknown) => (typeof v === "string" && /^\d+(\.\d{1,2})?$/.test(v) ? Number(v) : undefined);
    const base = monto(m.baseAmount ?? m.amount);
    const diaria = m.dailyAmount === undefined ? 0 : monto(m.dailyAmount);
    // effectiveFrom viene como date-time (Rate.effectiveFrom del Backoffice): rige desde ese dia en Buenos Aires.
    const vigenteDesde = fechaEnZona(m.effectiveFrom);
    if (base === undefined || !(base > 0) || diaria === undefined || m.currency !== "ARS" || !vigenteDesde) return "invalido";
    let sede: SedeId | null = null;
    if (m.siteId !== undefined && m.siteId !== null) {
      if (!esSiteId(m.siteId)) return "invalido";
      sede = m.siteId;
    }
    return { tipo: "aplicar", hacer: (r) => r.guardarTarifa({ base, diaria, sede, vigenteDesde }) };
  }
  if (eventType === LOCATION_KEY) {
    const sede = esSiteId(m.siteId) ? m.siteId : undefined;
    if (!esTexto(m.locationId) || !sede || !esTexto(m.name) || typeof m.status !== "string") return "invalido";
    if (typeof m.capacity !== "number" || !Number.isInteger(m.capacity) || m.capacity < 0) return "invalido";
    const ubicacion: Location = { locationId: m.locationId, siteId: sede, name: m.name, capacity: m.capacity, status: m.status };
    return { tipo: "aplicar", hacer: (r) => r.guardarUbicacion(ubicacion) };
  }
  return "invalido"; // un tipo que no esperamos no debería llegar a nuestra cola: va a la DLQ para revisarlo
}

/**
 * Valida y aplica un evento del Backoffice. Acepta dos formas:
 *  - envelope del CORE (§9): `{ eventId, eventType, data: {...} }`. Se deduplica por eventId
 *    con la tabla inbox, en la misma transaccion que el efecto (§10.3);
 *  - mensaje plano (el simulador local por RabbitMQ): los campos en la raiz, sin eventId.
 * Sin AMQP ni HTTP, para poder probarlo y usarlo desde la cola y desde el webhook.
 */
export async function procesarMensaje(repo: Repositorio, routingKey: string, contenido: Buffer, _hoy?: FechaISO): Promise<Resultado> {
  let m: Record<string, unknown>;
  try {
    const j: unknown = JSON.parse(contenido.toString("utf8"));
    if (!esObjeto(j)) return "invalido";
    m = j;
  } catch {
    return "invalido";
  }
  const conEnvelope = esObjeto(m.data) && esTexto(m.eventId);
  const eventType = conEnvelope && esTexto(m.eventType) ? m.eventType : routingKey;
  const efecto = efectoDe(eventType, conEnvelope ? (m.data as Record<string, unknown>) : m);
  if (efecto === "invalido") return "invalido";
  const resultado: Resultado = efecto.tipo === "ignorar" ? "ignorado" : "aplicado";
  if (!conEnvelope) {
    if (efecto.tipo === "aplicar") await repo.transaccion((r) => efecto.hacer(r));
    return resultado;
  }
  return repo.transaccion(async (r) => {
    if (!(await r.registrarEventoRecibido(m.eventId as string, eventType, resultado))) return "duplicado";
    if (efecto.tipo === "aplicar") await efecto.hacer(r);
    return resultado;
  });
}

export interface Consumidor {
  detener(): Promise<void>;
  estado(): "conectado" | "desconectado";
}

export interface OpcionesConsumidor {
  /** Cola a consumir. En el sistema real la crea el CORE (contrato §10.1). */
  cola: string;
  /**
   * true solo con el simulador local: declara exchange, cola y DLQ. Con el bus real va en
   * false: el contrato prohibe declarar exchanges, colas o bindings desde el modulo.
   */
  declararTopologia: boolean;
}

/**
 * Conecta y consume. Nunca lanza: ante error o cierre reintenta cada 5 s.
 * Ack manual despues de persistir; invalidos a la DLQ (nack sin reencolar).
 */
export function iniciarConsumidor(url: string, repo: Repositorio, log: Logger, o: OpcionesConsumidor = { cola: "library.backoffice", declararTopologia: true }): Consumidor {
  let detenido = false;
  let timer: NodeJS.Timeout | undefined;
  let conexion: amqplib.ChannelModel | undefined;

  const reintentar = (motivo: string) => {
    if (detenido || timer) return;
    log.warn({ motivo }, `RabbitMQ no disponible; reintento en ${REINTENTO_MS / 1000} s`);
    conexion = undefined;
    timer = setTimeout(() => { timer = undefined; void conectar(); }, REINTENTO_MS);
  };

  async function conectar(): Promise<void> {
    try {
      const con = await amqplib.connect(url);
      if (detenido) { await con.close().catch(() => {}); return; }
      conexion = con;
      con.on("error", (e: Error) => log.warn({ err: e }, "error en la conexión a RabbitMQ")); // el "close" posterior dispara el reintento
      con.on("close", () => reintentar("conexion cerrada"));
      const ch = await con.createChannel();
      ch.on("error", (e: Error) => log.error({ err: e }, "error en el canal de RabbitMQ"));
      ch.on("close", () => void con.close().catch(() => {})); // dispara el reintento
      if (o.declararTopologia) {
        // Solo simulador local (backoffice/): en el bus del CORE la topologia la administra el CORE.
        await ch.assertExchange("backoffice.events", "topic", { durable: true });
        await ch.assertExchange("library.dlx", "fanout", { durable: true });
        await ch.assertQueue("library.dlq", { durable: true });
        await ch.bindQueue("library.dlq", "library.dlx", "");
        await ch.assertQueue(o.cola, { durable: true, arguments: { "x-dead-letter-exchange": "library.dlx" } });
        await ch.bindQueue(o.cola, "backoffice.events", "backoffice.#");
      }
      await ch.prefetch(10);
      await ch.consume(o.cola, async (msg) => {
        if (!msg) { void con.close().catch(() => {}); return; } // consumidor cancelado
        const clave = msg.fields.routingKey;
        let resultado: Resultado | "reintentar";
        try {
          resultado = await procesarMensaje(repo, clave, msg.content, hoyReal());
        } catch (e) {
          // Un mensaje valido que fallo por la base (caida, deadlock) no es basura: vuelve a la cola.
          // Si ya se reentrego una vez, va a la DLQ para no quedar en un bucle.
          log.error({ err: e, routingKey: clave, reentregado: msg.fields.redelivered }, "error procesando mensaje del Backoffice");
          resultado = msg.fields.redelivered ? "invalido" : "reintentar";
        }
        log.info({ routingKey: clave, resultado }, "mensaje del Backoffice");
        try {
          if (resultado === "invalido") ch.nack(msg, false, false);
          else if (resultado === "reintentar") setTimeout(() => { try { ch.nack(msg, false, true); } catch { /* canal cerrado: se reentrega al reconectar */ } }, REINTENTO_MS);
          else ch.ack(msg);
        } catch (e) {
          log.error({ err: e, routingKey: clave }, "no se pudo confirmar el mensaje"); // se reentrega al reconectar
        }
      });
      log.info(`consumidor RabbitMQ listo (cola ${o.cola})`);
    } catch (e) {
      await conexion?.close().catch(() => {});
      reintentar((e as Error).message);
    }
  }

  void conectar();
  return {
    async detener() {
      detenido = true;
      clearTimeout(timer);
      await conexion?.close().catch(() => {});
    },
    estado: () => (conexion ? "conectado" : "desconectado"),
  };
}
