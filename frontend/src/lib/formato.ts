import type { EstadoPrestamo, FechaISO, LoanView } from "@/lib/domain/types";

/* ---------------------------------------------------------------
   Formato de presentacion. Sin reglas de negocio: los estados, dias
   de atraso, si se puede renovar y la multa los calcula el backend.
   --------------------------------------------------------------- */

/** "2026-08-26" -> "26/08/2026". */
export function formatFecha(iso: FechaISO): string {
  const [anio, mes, dia] = iso.split("-");
  return `${dia}/${mes}/${anio}`;
}

const PESOS = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const PESOS_CON_CENTAVOS = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2 });

/** 2500 -> "$ 2.500"; 2500.5 -> "$ 2.500,50" (con centavos solo si los hay). */
export function formatMonto(monto: number): string {
  return (Number.isInteger(monto) ? PESOS : PESOS_CON_CENTAVOS).format(monto);
}

/** 1 -> "1 día", 3 -> "3 días". */
export function enDias(cantidad: number): string {
  return `${cantidad} ${Math.abs(cantidad) === 1 ? "día" : "días"}`;
}

/** Segunda linea de la pill de estado: "2 días restantes", "3 días de atraso" o "Devuelto 29/07/2026". */
export function detalleEstadoPrestamo(p: Pick<LoanView, "fechaDevolucion" | "diasAtraso" | "diasRestantes">): string {
  if (p.fechaDevolucion) return `Devuelto ${formatFecha(p.fechaDevolucion)}`;
  if (p.diasAtraso > 0) return `${enDias(p.diasAtraso)} de atraso`;
  return `${enDias(p.diasRestantes)} restantes`;
}

export const ETIQUETA_ESTADO: Record<EstadoPrestamo, string> = {
  en_curso: "En curso",
  proximo_a_vencer: "Próximo a vencer",
  vencido: "Vencido",
  sancionado: "Sancionado",
  devuelto: "Devuelto",
};

/** Suma dias a una fecha ISO (solo para mostrar una fecha estimada; la real la fija el backend). */
export function sumarDias(iso: FechaISO, dias: number): FechaISO {
  const [a, m, d] = iso.split("-").map(Number);
  const f = new Date(Date.UTC(a, m - 1, d + dias));
  return f.toISOString().slice(0, 10);
}
