import type { Sede } from "@/lib/domain/types";
import { aMonto, aSede, type RulesDto, type SiteDto } from "./adaptadores";
import { pedir } from "./http";

/* ---------------------------------------------------------------
   Datos de referencia que el portal NO fija en el codigo:
   GET /api/v1/library/sites   sedes
   GET /api/v1/library/rules   reglas vigentes y la fecha de hoy (Buenos Aires)
   --------------------------------------------------------------- */

export async function getSedes(): Promise<Sede[]> {
  return (await pedir<SiteDto[]>("GET", "/sites")).map(aSede);
}

export interface Reglas {
  /** Hoy en Buenos Aires, segun el backend (no el reloj del navegador). */
  hoy: string;
  diasPrestamo: number;
  diasRenovacion: number;
  maxRenovaciones: number;
  diasParaSancion: number;
  /** Tarifa global vigente: multa = base + diaria x (dias de atraso - diasGracia). */
  multa: { base: number; diaria: number; diasGracia: number };
}

export async function getReglas(): Promise<Reglas> {
  const r = await pedir<RulesDto>("GET", "/rules");
  return {
    hoy: r.today,
    diasPrestamo: r.loanDays,
    diasRenovacion: r.renewalDays,
    maxRenovaciones: r.maxRenewals,
    diasParaSancion: r.penaltyAfterDaysLate,
    multa: { base: aMonto(r.lateFee.baseAmount), diaria: aMonto(r.lateFee.dailyAmount), diasGracia: r.lateFee.graceDays },
  };
}
