import { LECTORES } from "../datos/seed.js";
import type { Lector } from "../dominio/tipos.js";
import type { PuertoBackoffice } from "./backoffice-http.js";
import { ClienteServicio, CoreNoDisponible, type Respuesta } from "./servicio.js";

/**
 * Envelope de eventos de UADEnet (contrato §9). `eventId` y `correlationId` son
 * UUID; `occurredAt` es el momento del hecho de negocio, no el del envio.
 */
export interface EventoUadenet {
  specVersion: "1.0";
  eventId: string;
  eventType: "library.penalty.applied.v1";
  source: "library";
  occurredAt: string;
  subject: string; // "user/{userId}"
  correlationId: string;
  causationId: string | null;
  actor: { type: "service"; id: "library-service" };
  data: { userId: string; loanId: string; daysLate: number; amount: string; currency: "ARS" };
}

export interface DetalleDebito {
  loanId: string;
  codigo: string;
}

export interface PuertoCore {
  lectores(ids: string[], correlationId: string): Promise<Lector[]>;
  buscarLectores(q: string, correlationId: string): Promise<Lector[]>;
  debitar(userId: string, monto: number, penaltyId: string, correlationId: string, detalle?: DetalleDebito): Promise<{ transaccion: string }>;
  publicarEvento(evento: EventoUadenet, correlationId: string): Promise<void>;
}

export class SaldoInsuficiente extends Error {}
export class SinBilletera extends Error {}
/** El CORE rechazo el evento por su contenido (4xx): reintentar no sirve. */
export class EventoRechazado extends Error {}
export { CoreNoDisponible };

/** Doble de prueba del CORE: en memoria, con saldos, eventos y un interruptor de caida. */
export class CoreFalso implements PuertoCore {
  saldos = new Map<string, number>();
  eventos: EventoUadenet[] = [];
  /** externalReference ya debitados (idempotencia). */
  debitos: string[] = [];
  caido = false;
  private operaciones = new Map<string, string>();

  private verificar(): void {
    if (this.caido) throw new CoreNoDisponible("CORE no disponible");
  }

  async lectores(ids: string[], _correlationId?: string): Promise<Lector[]> {
    this.verificar();
    return LECTORES.filter((l) => ids.includes(l.id));
  }

  async buscarLectores(q: string, _correlationId?: string): Promise<Lector[]> {
    this.verificar();
    const t = q.trim().toLowerCase();
    return LECTORES.filter((l) => [l.nombre, l.email, l.legajo, l.dni].some((c) => c.toLowerCase().includes(t)));
  }

  async debitar(userId: string, monto: number, penaltyId: string, _correlationId?: string): Promise<{ transaccion: string }> {
    this.verificar();
    const ref = `penalty/${penaltyId}`;
    const previa = this.operaciones.get(ref);
    if (previa) return { transaccion: previa };
    const saldo = this.saldos.get(userId) ?? 0;
    if (saldo < monto) throw new SaldoInsuficiente("Saldo insuficiente");
    this.saldos.set(userId, saldo - monto);
    const transaccion = `00000000-0000-4000-a000-${String(this.debitos.length + 1).padStart(12, "0")}`;
    this.debitos.push(ref);
    this.operaciones.set(ref, transaccion);
    return { transaccion };
  }

  async publicarEvento(evento: EventoUadenet, _correlationId?: string): Promise<void> {
    this.verificar();
    // Idempotente por eventId, como el CORE real.
    if (!this.eventos.some((e) => e.eventId === evento.eventId)) this.eventos.push(evento);
  }
}

/**
 * Cliente HTTP del CORE con el contrato real (contrato §4, §7 y §9): token de
 * servicio, Idempotency-Key, externalReference estable y envelope de eventos.
 *
 * Los datos de las personas (`lectores`) NO son del CORE: los da el Backoffice
 * (GET /internal/v1/users/{userId}); este cliente se los delega.
 */
export class CoreHttp implements PuertoCore {
  constructor(
    private core: { url: string; cliente: ClienteServicio },
    private personas: Pick<PuertoBackoffice, "lectores" | "buscarLectores">,
  ) {}

  lectores(ids: string[], correlationId: string) {
    return this.personas.lectores(ids, correlationId);
  }

  buscarLectores(q: string, correlationId: string) {
    return this.personas.buscarLectores(q, correlationId);
  }

  /** Movimiento ya registrado para esa referencia (para reconciliar despues de un timeout o un 5xx). */
  private async porReferencia(externalReference: string, correlationId: string): Promise<string | undefined> {
    const q = new URLSearchParams({ sourceModule: "library", externalReference }).toString();
    const r = await this.core.cliente.pedir("GET", `${this.core.url}/internal/v1/wallet-transactions/by-reference?${q}`, { correlationId });
    return r.status === 200 && typeof r.datos.transactionId === "string" ? r.datos.transactionId : undefined;
  }

  /**
   * Debita la multa. Idempotency-Key = id de la sancion (un UUID por hecho), asi
   * un reintento con el mismo body devuelve el mismo movimiento.
   * - 201 -> transactionId.
   * - 409 DUPLICATE_REFERENCE -> ese hecho ya se cobro: se adopta el transactionId existente.
   * - 422 WALLET_INSUFFICIENT_FUNDS -> SaldoInsuficiente (caso de negocio, no se reintenta).
   * - 404 WALLET_NOT_FOUND -> SinBilletera.
   * - timeout o 5xx -> antes de rendirse se consulta by-reference: el debito pudo haber entrado.
   */
  async debitar(userId: string, monto: number, penaltyId: string, correlationId: string, detalle?: DetalleDebito) {
    const externalReference = `penalty/${penaltyId}`;
    let r: Respuesta;
    try {
      r = await this.core.cliente.pedir("POST", `${this.core.url}/internal/v1/wallets/${encodeURIComponent(userId)}/debits`, {
        correlationId,
        headers: { "idempotency-key": penaltyId },
        body: {
          amount: monto.toFixed(2), currency: "ARS", concept: "LIBRARY_FINE", sourceModule: "library", externalReference,
          ...(detalle ? { description: `Multa de biblioteca ${detalle.codigo}`, metadata: { penaltyId, loanId: detalle.loanId } } : {}),
        },
      });
    } catch (e) {
      const ya = await this.porReferencia(externalReference, correlationId).catch(() => undefined);
      if (ya) return { transaccion: ya };
      throw e;
    }
    const code = String(r.datos.code ?? "");
    if (r.status === 201 || r.status === 200) {
      if (typeof r.datos.transactionId !== "string") throw new CoreNoDisponible("El CORE respondió el débito sin transactionId");
      return { transaccion: r.datos.transactionId };
    }
    if (r.status === 409 && code === "DUPLICATE_REFERENCE") {
      const id = typeof r.datos.transactionId === "string" ? r.datos.transactionId : await this.porReferencia(externalReference, correlationId);
      if (id) return { transaccion: id };
    }
    if (r.status === 422 || code === "WALLET_INSUFFICIENT_FUNDS") throw new SaldoInsuficiente("Saldo insuficiente");
    if (r.status === 404 && code === "WALLET_NOT_FOUND") throw new SinBilletera("El usuario no tiene billetera en el CORE");
    if (r.status >= 500 || r.status === 429) {
      const ya = await this.porReferencia(externalReference, correlationId).catch(() => undefined);
      if (ya) return { transaccion: ya };
      throw new CoreNoDisponible(`El CORE respondió ${r.status} al débito`);
    }
    throw new Error(`El CORE rechazó el débito: ${r.status} ${code}`);
  }

  /** POST /internal/v1/events con el envelope completo; Idempotency-Key = eventId (reintentar es seguro). */
  async publicarEvento(evento: EventoUadenet, correlationId: string) {
    const r = await this.core.cliente.pedir("POST", `${this.core.url}/internal/v1/events`, {
      correlationId, headers: { "idempotency-key": evento.eventId }, body: evento,
    });
    if (r.status === 202 || r.status === 200) return;
    if (r.status >= 500 || r.status === 429) throw new CoreNoDisponible(`El CORE respondió ${r.status} al evento`);
    throw new EventoRechazado(`El CORE rechazó el evento ${evento.eventId}: ${r.status} ${String(r.datos.code ?? "")}`);
  }
}
