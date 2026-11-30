import { z } from "zod";
import type { Pagina, Resultado } from "../datos/repositorio.js";
import { ErrorNegocio } from "../servicios/errores.js";

/*
 * Paginacion del contrato UADEnet: `?cursor=<opaco>&limit=20` (maximo 100) y
 * respuesta `{ items: [], nextCursor: null }`. El cursor es opaco para el
 * cliente: hoy codifica la posicion, y se puede cambiar por un keyset sin
 * romper a nadie.
 */
export const LIMITE_DEFECTO = 50;
export const LIMITE_MAXIMO = 100;

const consulta = z.object({
  limit: z.coerce.number({ error: "limit debe ser un número." }).int().min(1, "limit debe ser al menos 1.")
    .max(LIMITE_MAXIMO, `limit no puede superar ${LIMITE_MAXIMO}.`).optional(),
  cursor: z.string().max(200).optional(),
});

const codificar = (desde: number) => Buffer.from(JSON.stringify({ d: desde })).toString("base64url");

export function leerPagina(query: unknown): Pagina {
  const { limit = LIMITE_DEFECTO, cursor } = consulta.parse(query);
  if (!cursor) return { desde: 0, limite: limit };
  try {
    const { d } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { d: unknown };
    if (Number.isInteger(d) && (d as number) >= 0) return { desde: d as number, limite: limit };
  } catch {
    /* cae al error de abajo */
  }
  throw new ErrorNegocio("VALIDATION_ERROR", "El cursor no es válido: pedí la primera página de nuevo.");
}

export function pagina<T, U>(r: Resultado<T>, p: Pagina, dto: (x: T) => U): { items: U[]; nextCursor: string | null } {
  return { items: r.items.map(dto), nextCursor: r.hayMas ? codificar(p.desde + p.limite) : null };
}
