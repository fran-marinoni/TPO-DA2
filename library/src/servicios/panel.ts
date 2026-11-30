import type { Repositorio } from "../datos/repositorio.js";
import type { Activity, FechaISO, SedeId } from "../dominio/tipos.js";

export interface Indicadores {
  titulos: number;
  ejemplares: number;
  disponibles: number;
  prestados: number;
  mantenimiento: number;
  vencidos: number;
}

export async function indicadores(repo: Repositorio, sede: SedeId | "todas", hoy: FechaISO): Promise<Indicadores> {
  return repo.contarEjemplares(sede === "todas" ? undefined : sede, hoy);
}

/** Mas recientes primero (el repositorio ya las devuelve en ese orden). */
export async function actividadReciente(repo: Repositorio, limite = 20): Promise<Activity[]> {
  return repo.actividad({ desde: 0, limite });
}
