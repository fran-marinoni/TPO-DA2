import type { MetodoPago, PaymentReceipt, PenaltyView } from "@/lib/domain/types";
import { aComprobante, aMonto, aPagina, aVistaSancion, type Pagina, type PenaltyDto, type ReceiptDto } from "./adaptadores";
import type { components } from "./esquema";
import { consulta, pedir } from "./http";

/* ---------------------------------------------------------------
   GET  /api/v1/library/penalties          (paginado)
   GET  /api/v1/library/penalties/stats    (cantidades y montos)
   GET  /api/v1/library/penalties/{id}
   POST /api/v1/library/penalties/{id}/payments
   GET  /api/v1/wallets/me                 (CORE)
   El backend filtra por el token: el estudiante ve solo lo propio.
   --------------------------------------------------------------- */

export interface FiltroSanciones {
  estado?: "todas" | "cobradas" | "pendientes";
  q?: string;
}

const ESTADO = { todas: "all", cobradas: "paid", pendientes: "pending" } as const;

export async function getPenalties(filtro: FiltroSanciones = {}, cursor?: string): Promise<Pagina<PenaltyView>> {
  const { estado, q } = filtro;
  const pagina = await pedir<components["schemas"]["PenaltyPage"]>(
    "GET",
    `/penalties${consulta({ q: q?.trim(), status: estado && ESTADO[estado], cursor })}`,
  );
  return aPagina(pagina, aVistaSancion);
}

export interface ConteoSanciones {
  todas: number;
  pendientes: number;
  cobradas: number;
  montoPendiente: number;
  montoCobrado: number;
}

/** Cantidades y montos para la misma busqueda: los suma el backend, no el navegador. */
export async function getPenaltyStats(q?: string): Promise<ConteoSanciones> {
  const c = await pedir<components["schemas"]["PenaltyStats"]>("GET", `/penalties/stats${consulta({ q: q?.trim() })}`);
  return {
    todas: c.all, pendientes: c.pending, cobradas: c.paid,
    montoPendiente: aMonto(c.pendingAmount), montoCobrado: aMonto(c.paidAmount),
  };
}

export async function getPenalty(id: string): Promise<PenaltyView> {
  return aVistaSancion(await pedir<PenaltyDto>("GET", `/penalties/${encodeURIComponent(id)}`));
}

/** Saldo institucional del usuario, en pesos (lo lleva el CORE). */
export async function getSaldo(): Promise<number> {
  const { balance } = await pedir<{ balance: string }>("GET", "/api/v1/wallets/me");
  return aMonto(balance);
}

/** Unico medio de pago aceptado para las multas de la biblioteca. */
export const METODO_PAGO: { id: MetodoPago; nombre: string; detalle: string } = {
  id: "saldo",
  nombre: "Saldo institucional",
  detalle: "Se debita de tu cuenta UADEnet al confirmar.",
};

/** Regulariza una multa: el backend debita la wallet del alumno y emite el comprobante. */
export async function payPenalty(penaltyId: string): Promise<PaymentReceipt> {
  return aComprobante(await pedir<ReceiptDto>("POST", `/penalties/${encodeURIComponent(penaltyId)}/payments`));
}
