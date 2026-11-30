import type { Repositorio } from "../datos/repositorio.js";
import { fijarSedes, SEDES_RESPALDO } from "../dominio/reglas.js";
import type { PuertoBackoffice } from "../integracion/backoffice-http.js";

/**
 * Sedes del Backoffice (GET /internal/v1/sites). No tienen evento propio
 * (Trello G5->G8 #23): se consultan al arrancar y cada pocos minutos.
 */

/** Al arrancar: la copia guardada en la base, o la de respaldo si nunca se pudo leer el Backoffice. */
export async function cargarSedesGuardadas(repo: Repositorio): Promise<void> {
  const guardadas = await repo.sedes();
  fijarSedes(guardadas.length ? guardadas : SEDES_RESPALDO);
}

/** Trae las sedes del Backoffice, las guarda y las deja vigentes. Devuelve cuantas llegaron. */
export async function sincronizarSedes(repo: Repositorio, backoffice: PuertoBackoffice, correlationId: string): Promise<number> {
  const sedes = await backoffice.sedes(correlationId);
  if (!sedes.length) return 0; // una lista vacia es casi seguro un error del otro lado: no se pisan las conocidas
  await repo.guardarSedes(sedes);
  fijarSedes(await repo.sedes());
  return sedes.length;
}
