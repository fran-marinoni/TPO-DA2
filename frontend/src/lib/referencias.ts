"use client";

import type { Sede, SedeId } from "@/lib/domain/types";
import { useApi } from "@/lib/api/consultas";
import { getCategorias } from "@/lib/api/books";
import { getReglas, getSedes, type Reglas } from "@/lib/api/referencias";

/* ---------------------------------------------------------------
   Sedes, reglas y categorias vienen de la API. Se piden una vez por
   sesion (cache de TanStack) y AppShell espera a tener las sedes
   antes de mostrar las pantallas, asi nombreSede() es sincronico.
   --------------------------------------------------------------- */

let sedesCargadas: Sede[] = [];

async function cargarSedes(): Promise<Sede[]> {
  sedesCargadas = await getSedes();
  return sedesCargadas;
}

export function useSedes(): { sedes: Sede[] | undefined; error: string | null } {
  const { datos, error } = useApi(["sedes"], cargarSedes);
  return { sedes: datos, error };
}

/** Nombre de una sede; /sites trae solo las activas del Backoffice, asi que una que no esta fue dada de baja. */
export function nombreSede(id: SedeId): string {
  return sedesCargadas.find((s) => s.id === id)?.nombre ?? "Sede dada de baja";
}

export const primeraSede = (): SedeId | undefined => sedesCargadas[0]?.id;

/** true si la sede esta entre las activas que informo el Backoffice. */
export const sedeVigente = (id: SedeId | null | undefined): id is SedeId => !!id && sedesCargadas.some((s) => s.id === id);

export function useReglas(): Reglas | undefined {
  return useApi(["reglas"], getReglas).datos;
}

/** Categorias de titulos activos (filtros) o todas las validas (formulario de alta). */
export function useCategorias(todas = false): string[] | undefined {
  return useApi(["categorias", todas], () => getCategorias(todas)).datos;
}

