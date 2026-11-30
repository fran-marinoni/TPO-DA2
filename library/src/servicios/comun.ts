import { randomUUID } from "node:crypto";
import type { Repositorio } from "../datos/repositorio.js";
import { horaReal, sedesActivas } from "../dominio/reglas.js";
import type { Book, FechaISO, Lector, TipoActividad } from "../dominio/tipos.js";
import { CoreNoDisponible, type PuertoCore } from "../integracion/core.js";

export async function registrarActividad(
  repo: Repositorio,
  tipo: TipoActividad,
  texto: string,
  hoy: FechaISO,
): Promise<void> {
  await repo.registrarActividad({ id: randomUUID(), tipo, texto, fecha: hoy, hora: horaReal() });
}

export interface Contexto {
  repo: Repositorio;
  core: PuertoCore;
  hoy: FechaISO;
  correlationId: string;
}

/**
 * Lectores por id en un solo pedido; los que falten quedan como desconocidos.
 * Si el directorio de personas no responde, el listado igual se muestra (con
 * "Estudiante no disponible") en vez de fallar entero.
 */
export async function lectoresPorId(ctx: Contexto, ids: string[]): Promise<(id: string) => Lector> {
  const unicos = [...new Set(ids)];
  let lectores: Lector[] = [];
  try {
    lectores = unicos.length ? await ctx.core.lectores(unicos, ctx.correlationId) : [];
  } catch (e) {
    if (!(e instanceof CoreNoDisponible)) throw e;
  }
  return (id) => lectores.find((l) => l.id === id) ?? estudianteDesconocido(id);
}

/**
 * Ids de las personas cuyo nombre, DNI o legajo coincide con `q`, para sumarlas
 * a una busqueda. Sin directorio disponible se busca solo por los demas campos.
 */
export async function usuariosQueCoinciden(ctx: Contexto, q: string | undefined): Promise<string[] | undefined> {
  const t = q?.trim();
  if (!t || t.length < 2) return undefined;
  try {
    return (await ctx.core.buscarLectores(t, ctx.correlationId)).map((l) => l.id);
  } catch (e) {
    if (e instanceof CoreNoDisponible) return undefined;
    throw e;
  }
}

/** Nombre para textos de actividad: si el CORE no responde, no bloquea la operacion. */
export async function nombreDe(ctx: Contexto, userId: string): Promise<string> {
  try {
    return (await ctx.core.lectores([userId], ctx.correlationId))[0]?.nombre ?? "Estudiante";
  } catch {
    return "Estudiante";
  }
}

function estudianteDesconocido(id: string): Lector {
  return {
    id,
    nombre: "Estudiante no disponible",
    email: "—",
    legajo: "—",
    dni: "—",
    rol: "estudiante",
    sedeDefault: sedesActivas()[0]?.id ?? "",
    iniciales: "??",
    etiqueta: "Estudiante",
  };
}

/** Marcador para un ISBN sin ficha, para que la UI nunca reviente. */
export function libroDesconocido(isbn: string): Book {
  return {
    isbn,
    titulo: "Título no disponible",
    autor: "—",
    editorial: "—",
    anio: 0,
    categoria: "Sistemas",
    descripcion: "",
    activo: false,
    portadaUrl: null,
  };
}
