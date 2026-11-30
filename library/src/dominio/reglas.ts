import { randomInt } from "node:crypto";
import type {
  Categoria,
  EstadoPrestamo,
  FechaISO,
  Loan,
  Penalty,
  Sede,
  SedeId,
} from "./tipos.js";

/* ---------------------------------------------------------------
   Unica fuente de verdad de las reglas del modulo Biblioteca.
   Los valores salen de la maqueta y del PDF de la Entrega 1:
   prestamo de 14 dias (26/08 -> 09/09), sancion al dia 8 de atraso
   (limite 08/08, deteccion 17/08 = 9 dias) y multa de $2.500.
   --------------------------------------------------------------- */

/** Dias corridos que dura un prestamo desde la solicitud. */
export const DIAS_PRESTAMO = 14;

/** A partir de cuantos dias de atraso se genera la sancion. */
export const DIAS_PARA_SANCION = 8;

/** Dias de tolerancia sobre la fecha limite antes de la sancion. */
export const DIAS_TOLERANCIA = DIAS_PARA_SANCION - 1;

/**
 * Tarifa que se usa si el Backoffice todavia no informo ninguna: los valores del
 * ejemplo que dio G8 (base $5.000 + $500 por dia). En cuanto llega una tarifa, manda esa.
 */
export const TARIFA_INICIAL = { base: 5000, diaria: 500 } as const;

/**
 * Multa acordada con el Backoffice (Trello, G3<->G8): base + diaria x (dias de
 * atraso - dias de gracia), y solo si el atraso supera la gracia. Con 8 dias de
 * atraso: base + 1 diaria. Sin tope maximo.
 */
export function calcularMulta(t: { base: number; diaria: number }, diasDeAtraso: number): number {
  if (diasDeAtraso < DIAS_PARA_SANCION) return 0;
  return Math.round((t.base + t.diaria * (diasDeAtraso - DIAS_TOLERANCIA)) * 100) / 100;
}

/** Dias que suma cada renovacion. */
export const DIAS_RENOVACION = 3;

/** Cantidad maxima de renovaciones por prestamo. */
export const MAX_RENOVACIONES = 2;

/** Cuando faltan estos dias o menos, el prestamo esta proximo a vencer. */
export const DIAS_PROXIMO_A_VENCER = 3;

/**
 * Zona horaria de la Biblioteca. "Hoy" (vencimientos, atrasos, sanciones) es
 * el dia en Buenos Aires aunque el servidor corra en UTC: a las 22 h de
 * Argentina todavia no es "mañana".
 */
export const ZONA_HORARIA = "America/Argentina/Buenos_Aires";

/** Partes de fecha y hora de `instante` en la zona de la Biblioteca. */
function partesEnZona(instante: Date): Record<"year" | "month" | "day" | "hour" | "minute", string> {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: ZONA_HORARIA, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(instante);
  return Object.fromEntries(partes.map((p) => [p.type, p.value])) as Record<"year" | "month" | "day" | "hour" | "minute", string>;
}

/** Fecha de hoy en Buenos Aires; las reglas la reciben por parametro para poder testearlas. */
export function hoyReal(ahora = new Date()): FechaISO {
  const p = partesEnZona(ahora);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Hora actual "HH:MM" en Buenos Aires. */
/**
 * Dia de Buenos Aires de un instante ISO 8601 con zona ("2026-11-01T03:00:00Z",
 * "2026-11-01T00:00:00-03:00"), como manda el Backoffice en `effectiveFrom`.
 * Una fecha sola ("2026-11-01") se acepta tal cual. Devuelve undefined si no es valida.
 */
export function fechaEnZona(valor: string): FechaISO | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    return new Date(`${valor}T00:00:00Z`).toISOString().startsWith(valor) ? valor : undefined;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(valor)) return undefined;
  const instante = new Date(valor);
  return Number.isNaN(instante.getTime()) ? undefined : hoyReal(instante);
}

export function horaReal(ahora = new Date()): string {
  const p = partesEnZona(ahora);
  return `${p.hour}:${p.minute}`;
}

/** Desfase de Buenos Aires respecto de UTC (Argentina no usa horario de verano desde 2009). */
export const DESFASE_UTC = "-03:00";

/**
 * Categorias del catalogo, en el orden en que se ofrecen en los formularios.
 * El Record obliga a TypeScript a avisar si el dominio agrega una categoria.
 */
const ORDEN_CATEGORIAS: Record<Categoria, true> = {
  "Programación": true,
  Arquitectura: true,
  "Bases de datos": true,
  Sistemas: true,
  UX: true,
  Redes: true,
  Algoritmos: true,
};

export const CATEGORIAS = Object.keys(ORDEN_CATEGORIAS) as Categoria[];

/* --- Sedes ------------------------------------------------------ */

/** siteId de las sedes del Backoffice simulado (y de la demo). */
export const SEDE = {
  monserrat: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01",
  belgrano: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a02",
  pinamar: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03",
} as const;

/**
 * Lista de respaldo: solo se usa si el Backoffice nunca respondio y la base
 * todavia no tiene una copia de sus sedes (primer arranque sin Backoffice).
 */
export const SEDES_RESPALDO: Sede[] = [
  { id: SEDE.monserrat, codigo: "MON", nombre: "Monserrat", ciudad: "CABA", direccion: "Lima 717", activa: true },
  { id: SEDE.belgrano, codigo: "BEL", nombre: "Belgrano", ciudad: "CABA", activa: true },
  { id: SEDE.pinamar, codigo: "PIN", nombre: "Pinamar", ciudad: "Buenos Aires", direccion: "Av. Bunge 450", activa: true },
];

/*
 * Sedes vigentes en memoria: las carga el servidor desde el Backoffice (o de su
 * copia en la base) al arrancar y las refresca cada pocos minutos. Se guardan
 * aca para que validar una sede o mostrar su nombre no requiera un pedido HTTP.
 */
let sedesVigentes: Sede[] = SEDES_RESPALDO;

export function fijarSedes(lista: Sede[]): void {
  if (lista.length) sedesVigentes = lista;
}

/** Todas las sedes conocidas, incluidas las dadas de baja. */
export function sedesConocidas(): Sede[] {
  return sedesVigentes;
}

/** Las que se ofrecen para prestar o cargar stock. */
export function sedesActivas(): Sede[] {
  return sedesVigentes.filter((s) => s.activa);
}

export function buscarSede(id: SedeId): Sede | undefined {
  return sedesVigentes.find((s) => s.id === id);
}

export function nombreSede(id: SedeId): string {
  return buscarSede(id)?.nombre ?? "Sede no disponible";
}

/* --- Fechas --------------------------------------------------- */

/*
 * Las fechas del dominio son dias calendario ("2026-08-26"), sin hora ni zona.
 * La aritmetica se hace en UTC para que no dependa de la zona del proceso.
 */

/** "2026-08-26" -> Date a las 00:00 UTC de ese dia. */
export function parseFecha(iso: FechaISO): Date {
  const [anio, mes, dia] = iso.split("-").map(Number);
  return new Date(Date.UTC(anio, mes - 1, dia));
}

/** Date (00:00 UTC) -> "2026-08-26". */
export function aISO(fecha: Date): FechaISO {
  return fecha.toISOString().slice(0, 10);
}

export function sumarDias(iso: FechaISO, dias: number): FechaISO {
  const fecha = parseFecha(iso);
  fecha.setUTCDate(fecha.getUTCDate() + dias);
  return aISO(fecha);
}

/** Dias calendario entre dos fechas (positivo si `hasta` es posterior). */
export function diasEntre(desde: FechaISO, hasta: FechaISO): number {
  const MS_DIA = 86_400_000;
  return Math.round((parseFecha(hasta).getTime() - parseFecha(desde).getTime()) / MS_DIA);
}

/** Muestra una fecha ISO como dd/mm/aaaa. */
export function formatFecha(iso: FechaISO): string {
  const [anio, mes, dia] = iso.split("-");
  return `${dia}/${mes}/${anio}`;
}

/** Formatea importes para textos: 2500 -> "$2.500", 2500.5 -> "$2.500,50". */
export function formatMonto(monto: number): string {
  const decimales = Number.isInteger(monto) ? 0 : 2;
  return `$${monto.toLocaleString("es-AR", { minimumFractionDigits: decimales, maximumFractionDigits: 2 })}`;
}

/** Importe para el contrato: string con dos decimales ("2500.00"), nunca float. */
export function montoContrato(monto: number): string {
  return (Math.round(monto * 100) / 100).toFixed(2);
}

/* --- Estados de prestamo -------------------------------------- */

/** Fecha limite de un prestamo solicitado en `fechaPrestamo`. */
export function calcularFechaLimite(fechaPrestamo: FechaISO): FechaISO {
  return sumarDias(fechaPrestamo, DIAS_PRESTAMO);
}

/** Dias que faltan para la fecha limite. Negativo si ya vencio. */
export function diasRestantes(loan: Loan, hoy: FechaISO): number {
  return diasEntre(hoy, loan.fechaLimite);
}

/** Dias de atraso sobre la fecha limite. 0 si todavia esta en plazo. */
export function diasAtraso(loan: Loan, hoy: FechaISO): number {
  const referencia = loan.fechaDevolucion ?? hoy;
  return Math.max(0, diasEntre(loan.fechaLimite, referencia));
}

/** true cuando el atraso ya alcanza el umbral de sancion. */
export function correspondeSancion(loan: Loan, hoy: FechaISO): boolean {
  return diasAtraso(loan, hoy) >= DIAS_PARA_SANCION;
}

/**
 * Estado visible del prestamo. `sancionado` gana sobre `vencido` porque es
 * la situacion mas grave y es la que la maqueta muestra en la tabla.
 */
export function estadoPrestamo(
  loan: Loan,
  sancion: Penalty | null,
  hoy: FechaISO,
): EstadoPrestamo {
  if (loan.fechaDevolucion) return "devuelto";
  if (sancion) return "sancionado";
  const restantes = diasRestantes(loan, hoy);
  if (restantes < 0) return "vencido";
  if (restantes <= DIAS_PROXIMO_A_VENCER) return "proximo_a_vencer";
  return "en_curso";
}

/* --- Renovacion ----------------------------------------------- */

export interface ResultadoRenovacion {
  puede: boolean;
  motivo: string;
}

/** Evalua si un prestamo admite una renovacion mas y por que. */
export function puedeRenovar(
  loan: Loan,
  sancion: Penalty | null,
  hoy: FechaISO,
): ResultadoRenovacion {
  if (loan.fechaDevolucion) {
    return { puede: false, motivo: "El préstamo ya fue devuelto." };
  }
  if (sancion && sancion.estado === "pendiente") {
    return { puede: false, motivo: "Tenés una sanción pendiente de pago sobre este préstamo." };
  }
  if (loan.renovaciones >= MAX_RENOVACIONES) {
    return {
      puede: false,
      motivo: `Ya usaste las ${MAX_RENOVACIONES} renovaciones disponibles.`,
    };
  }
  if (diasRestantes(loan, hoy) < 0) {
    return { puede: false, motivo: "El préstamo está vencido, no se puede renovar." };
  }
  return {
    puede: true,
    motivo: `Podés extender la devolución ${DIAS_RENOVACION} días.`,
  };
}

/* --- Validaciones -------------------------------------------- */

/** El ISBN del alta de libro debe tener entre 10 y 13 digitos. */
/** ISBN sin espacios ni guiones, con la X del ISBN-10 en mayuscula. */
export const normalizarIsbn = (valor: string) => valor.replace(/[\s-]/g, "").toUpperCase();

/** ISBN-10 (con X como digito de control) o ISBN-13, con su digito verificador. */
export function validarIsbn(valor: string): string | null {
  const limpio = normalizarIsbn(valor);
  if (!limpio) return "El ISBN es obligatorio.";
  if (!/^(\d{9}[\dX]|\d{13})$/.test(limpio)) return "El ISBN tiene que tener 10 o 13 dígitos (el ISBN-10 puede terminar en X).";
  const d = [...limpio].map((c) => (c === "X" ? 10 : Number(c)));
  const valido = limpio.length === 10
    ? d.reduce((t, x, i) => t + x * (10 - i), 0) % 11 === 0
    : d.reduce((t, x, i) => t + x * (i % 2 === 0 ? 1 : 3), 0) % 10 === 0;
  return valido ? null : "El ISBN no es válido: revisá que no falte ni sobre ningún dígito.";
}

/* --- Generadores de identificadores --------------------------- */

/** Aleatorio criptografico: el codigo habilita el retiro en el mostrador, no tiene que ser adivinable. */
export function nuevoCodigoRetiro(): string {
  return `RET-${randomInt(100_000, 1_000_000)}`;
}
