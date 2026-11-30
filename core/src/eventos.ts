/*
 * Eventos recibidos por POST /internal/v1/events, con la semantica del CORE
 * real: idempotentes por eventId (mismo contenido -> 202 de nuevo; distinto ->
 * EVENT_ID_CONFLICT). Aca no se reparten a RabbitMQ: quedan en memoria.
 */
export interface Evento {
  specVersion: "1.0"; eventId: string; eventType: string; source: string; occurredAt: string; subject: string;
  correlationId: string; causationId: string | null; actor: { type: string; id: string }; data: Record<string, unknown>;
}

const eventos = new Map<string, { evento: Evento; huella: string }>();

export function publicar(e: Evento): "aceptado" | "repetido" | "conflicto" {
  const huella = JSON.stringify(e);
  const previo = eventos.get(e.eventId);
  if (previo) return previo.huella === huella ? "repetido" : "conflicto";
  eventos.set(e.eventId, { evento: e, huella });
  return "aceptado";
}

export const listar = (): Evento[] => [...eventos.values()].map((x) => x.evento).reverse().slice(0, 100);
