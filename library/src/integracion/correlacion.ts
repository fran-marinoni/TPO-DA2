import { randomUUID } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * El contrato pide correlationId UUID (envelope de eventos y X-Correlation-Id hacia el CORE).
 * Un id con un UUID adentro (por ejemplo "job-<uuid>") se reduce a ese UUID; cualquier otro texto, a uno nuevo.
 */
export function correlacionUuid(id: string): string {
  if (UUID.test(id)) return id;
  const interno = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(id)?.[0];
  return interno ?? randomUUID();
}
