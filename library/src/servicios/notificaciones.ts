import type { Pagina, Repositorio, Resultado } from "../datos/repositorio.js";
import type { FechaISO, Notification, TipoNotificacion } from "../dominio/tipos.js";
import { ErrorNegocio } from "./errores.js";
import { randomUUID } from "node:crypto";

export type FiltroNotificaciones = "todas" | "sin_leer" | "vencimientos" | "sanciones";

/** De la mas reciente a la mas vieja, paginadas en la base. */
export async function listarNotificaciones(
  repo: Repositorio,
  userId: string,
  filtro: FiltroNotificaciones = "todas",
  pagina: Pagina = { desde: 0, limite: 50 },
): Promise<Resultado<Notification>> {
  const tipo = { todas: undefined, sin_leer: "sin_leer", vencimientos: "vencimiento", sanciones: "sancion" } as const;
  return repo.buscarNotificaciones(userId, tipo[filtro], pagina);
}

export async function marcarLeida(repo: Repositorio, userId: string, id: string): Promise<Notification> {
  const n = (await repo.notificaciones(userId)).find((x) => x.id === id);
  if (!n) throw new ErrorNegocio("NOT_FOUND", "No encontramos esa notificación.", 404);
  await repo.marcarNotificacionesLeidas(userId, [id]);
  return { ...n, leida: true };
}

export async function marcarTodasLeidas(repo: Repositorio, userId: string): Promise<void> {
  await repo.marcarNotificacionesLeidas(userId);
}

export async function notificar(
  repo: Repositorio,
  userId: string,
  tipo: TipoNotificacion,
  titulo: string,
  cuerpo: string,
  hoy: FechaISO,
): Promise<void> {
  await repo.crearNotificacion({ id: randomUUID(), userId, tipo, titulo, cuerpo, fecha: hoy, leida: false });
}
