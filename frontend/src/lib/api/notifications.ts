import type { Notification } from "@/lib/domain/types";
import { aNotificacion, aPagina, type NotificationDto, type Pagina } from "./adaptadores";
import type { components } from "./esquema";
import { consulta, leerSesion, pedir } from "./http";

/* ---------------------------------------------------------------
   GET   /api/v1/library/notifications?filter=unread   (paginado)
   GET   /api/v1/library/notifications/unread-count
   POST  /api/v1/library/notifications/read-all
   PATCH /api/v1/library/notifications/{id}
   El backend filtra por el token.
   --------------------------------------------------------------- */

export type FiltroNotificaciones = "todas" | "sin_leer" | "vencimientos" | "sanciones";

const FILTRO = { todas: "all", sin_leer: "unread", vencimientos: "dueDates", sanciones: "penalties" } as const;

const propietario = () => leerSesion()?.usuario.id ?? "";

export async function getNotifications(
  filtro: FiltroNotificaciones = "todas",
  cursor?: string,
  limite?: number,
): Promise<Pagina<Notification>> {
  const pagina = await pedir<components["schemas"]["NotificationPage"]>(
    "GET",
    `/notifications${consulta({ filter: FILTRO[filtro], cursor, limit: limite === undefined ? undefined : String(limite) })}`,
  );
  return aPagina(pagina, (n: NotificationDto) => aNotificacion(n, propietario()));
}

/** Cantidad sin leer, contada en el backend (no se baja la lista para contar). */
export async function getUnreadCount(): Promise<number> {
  return (await pedir<{ count: number }>("GET", "/notifications/unread-count")).count;
}

export async function markAllRead(): Promise<void> {
  await pedir<void>("POST", "/notifications/read-all");
}

export async function markRead(id: string): Promise<void> {
  await pedir<NotificationDto>("PATCH", `/notifications/${encodeURIComponent(id)}`, { read: true });
}
