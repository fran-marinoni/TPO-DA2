import { randomUUID } from "node:crypto";
import type { Repositorio } from "../datos/repositorio.js";
import type { Penalty } from "../dominio/tipos.js";
import { CoreNoDisponible, EventoRechazado, type EventoUadenet } from "../integracion/core.js";
import type { Contexto } from "./comun.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** El contrato pide correlationId UUID; los de jobs ("job-<uuid>") o del gateway se normalizan. */
export function correlacionUuid(id: string): string {
  if (UUID.test(id)) return id;
  const interno = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(id)?.[0];
  return interno ?? randomUUID();
}

/** library.penalty.applied.v1 con el envelope del contrato (§9 y §11). */
export function eventoSancion(s: Penalty, correlationId: string): EventoUadenet {
  return {
    specVersion: "1.0",
    eventId: randomUUID(),
    eventType: "library.penalty.applied.v1",
    source: "library",
    occurredAt: new Date().toISOString(),
    subject: `user/${s.userId}`,
    correlationId: correlacionUuid(correlationId),
    causationId: null,
    actor: { type: "service", id: "library-service" },
    data: { userId: s.userId, loanId: s.loanId, daysLate: s.diasAtraso, amount: s.monto.toFixed(2), currency: "ARS" },
  };
}

/** Guarda el evento en la outbox. Se llama dentro de la transaccion que crea la sancion. */
export async function encolarSancion(r: Repositorio, s: Penalty, correlationId: string): Promise<void> {
  const e = eventoSancion(s, correlationId);
  await r.encolarEvento({ eventId: e.eventId, eventType: e.eventType, envelope: e });
}

/**
 * Manda al CORE los eventos pendientes de la outbox. Un fallo transitorio (CORE
 * caido, 5xx, 429) se reintenta con espera creciente; un rechazo por contenido
 * (4xx) se aparca para revisar a mano. Devuelve cuantos se publicaron.
 */
export async function publicarPendientes(ctx: Contexto, limite = 50): Promise<number> {
  let publicados = 0;
  for (const p of await ctx.repo.eventosPendientes(limite)) {
    const e = p.envelope as EventoUadenet;
    try {
      await ctx.core.publicarEvento(e, e.correlationId);
      await ctx.repo.marcarEventoPublicado(p.eventId);
      publicados++;
    } catch (err) {
      await ctx.repo.registrarFalloEvento(p.eventId, (err as Error).message, err instanceof EventoRechazado);
      if (err instanceof CoreNoDisponible) break; // si el CORE no responde, no tiene sentido seguir probando ahora
    }
  }
  return publicados;
}
