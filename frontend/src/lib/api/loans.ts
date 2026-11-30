import type { Activity, Loan, LoanView, Penalty, SedeId } from "@/lib/domain/types";
import {
  aActividad,
  aPagina,
  aPrestamo,
  aSancion,
  aVistaPrestamo,
  type ActivityDto,
  type LoanDto,
  type LoanDtoSimple,
  type Pagina,
  type PenaltyDtoSimple,
} from "./adaptadores";
import type { components } from "./esquema";
import { consulta, pedir } from "./http";

/* ---------------------------------------------------------------
   GET  /api/v1/library/loans          (paginado)
   GET  /api/v1/library/loans/stats    (cantidades por estado)
   POST /api/v1/library/loans
   POST /api/v1/library/loans/{id}/renew
   POST /api/v1/library/loans/{id}/return
   El backend filtra por el token: el estudiante ve solo lo propio.
   --------------------------------------------------------------- */

export interface FiltroPrestamos {
  /** Busca por codigo de prestamo, DNI, legajo, nombre, titulo, ISBN o codigo de retiro. */
  q?: string;
  estado?: "activos" | "vencidos" | "devueltos" | "todos";
  sede?: SedeId | "todas";
  limite?: number;
}

const ESTADO = { activos: "active", vencidos: "overdue", devueltos: "returned", todos: "all" } as const;

const parametros = ({ q, estado, sede, limite }: FiltroPrestamos, cursor?: string) =>
  consulta({
    q: q?.trim(),
    status: estado && ESTADO[estado],
    siteId: sede === "todas" ? undefined : sede,
    limit: limite === undefined ? undefined : String(limite),
    cursor,
  });

export async function getLoans(filtro: FiltroPrestamos = {}, cursor?: string): Promise<Pagina<LoanView>> {
  return aPagina(await pedir<components["schemas"]["LoanPage"]>("GET", `/loans${parametros(filtro, cursor)}`), aVistaPrestamo);
}

export interface ConteoPrestamos { activos: number; vencidos: number; devueltos: number; todos: number }

/** Cantidades por estado para la misma busqueda (pestanas y badges), calculadas en el backend. */
export async function getLoanStats(filtro: Omit<FiltroPrestamos, "estado" | "limite"> = {}): Promise<ConteoPrestamos> {
  const c = await pedir<components["schemas"]["LoanStats"]>("GET", `/loans/stats${parametros(filtro)}`);
  return { activos: c.active, vencidos: c.overdue, devueltos: c.returned, todos: c.all };
}

export async function getLoan(id: string): Promise<LoanView> {
  return aVistaPrestamo(await pedir<LoanDto>("GET", `/loans/${encodeURIComponent(id)}`));
}

/** Actividad reciente del panel del bibliotecario. */
export async function getActividad(limite = 20): Promise<Activity[]> {
  return (await pedir<ActivityDto[]>("GET", `/activities?limit=${limite}`)).map(aActividad);
}

/**
 * Genera un prestamo: el backend reserva el primer ejemplar disponible en la
 * sede, calcula la fecha limite y emite el codigo de retiro. El usuario sale del token.
 */
export async function createLoan(isbn: string, sede: SedeId): Promise<Loan> {
  return aPrestamo(await pedir<LoanDtoSimple>("POST", "/loans", { isbn, siteId: sede }));
}

/** Extiende la fecha limite si el prestamo admite renovacion. */
export async function renewLoan(id: string): Promise<Loan> {
  return aPrestamo(await pedir<LoanDtoSimple>("POST", `/loans/${encodeURIComponent(id)}/renew`));
}

export interface ResultadoDevolucion {
  prestamo: Loan;
  /** Sancion recien generada, o null si la devolucion entro en plazo. */
  sancion: Penalty | null;
}

/** Cierra el prestamo en el mostrador; el backend genera la sancion si corresponde. */
export async function returnLoan(id: string): Promise<ResultadoDevolucion> {
  const r = await pedir<{ loan: LoanDtoSimple; penalty: PenaltyDtoSimple | null }>(
    "POST",
    `/loans/${encodeURIComponent(id)}/return`,
  );
  return { prestamo: aPrestamo(r.loan), sancion: r.penalty ? aSancion(r.penalty) : null };
}
