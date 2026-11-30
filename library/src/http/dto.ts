/*
 * Dominio -> JSON del contrato publico.
 * - Dias calendario (vencimientos, prestamos): ISO 8601 "2026-08-26".
 * - Instantes (actividad): ISO 8601 con zona, "2026-08-26T11:20:00-03:00".
 * - Dinero: string con dos decimales y la moneda aparte, como el contrato del CORE.
 */
import { DESFASE_UTC, montoContrato } from "../dominio/reglas.js";
import type {
  Activity, Book, BookWithStock, Copy, FechaISO, Lector, Loan, LoanView, Location, Notification,
  PaymentReceipt, Penalty, PenaltyView, Sede,
} from "../dominio/tipos.js";

const fecha = (iso: FechaISO): string => iso;
const fechaONull = (iso: FechaISO | null) => iso;

function mapa(tabla: Record<string, string>, valor: string): string {
  return tabla[valor] ?? valor;
}

export const bookDto = (b: Book) => ({
  isbn: b.isbn, title: b.titulo, author: b.autor, publisher: b.editorial, year: b.anio,
  category: b.categoria, description: b.descripcion, active: b.activo, coverUrl: b.portadaUrl,
});

export const bookConStockDto = (b: BookWithStock) => ({
  ...bookDto(b),
  stock: { total: b.totales, available: b.disponibles, loaned: b.prestados, bySite: b.porSede },
});

export const copyDto = (c: Copy) => ({
  code: c.codigo, isbn: c.isbn, siteId: c.sede,
  status: mapa({ disponible: "available", prestado: "loaned", mantenimiento: "maintenance", baja: "retired" }, c.estado),
});

export const lectorDto = (l: Lector) => ({
  id: l.id, name: l.nombre, email: l.email, studentId: l.legajo, nationalId: l.dni,
  role: l.rol === "bibliotecario" ? "librarian" : "student",
  defaultSiteId: l.sedeDefault, initials: l.iniciales, label: l.etiqueta,
});

export const siteDto = (s: Sede) => ({ id: s.id, code: s.codigo, name: s.nombre, city: s.ciudad, address: s.direccion ?? null, active: s.activa });

export const locationDto = (l: Location) => ({
  locationId: l.locationId, siteId: l.siteId, name: l.name, capacity: l.capacity, status: l.status,
});

export const penaltySimpleDto = (p: Penalty) => ({
  id: p.id, code: p.codigo, loanId: p.loanId, loanCode: p.loanCodigo, userId: p.userId, isbn: p.isbn, amount: montoContrato(p.monto), currency: "ARS" as const,
  daysLate: p.diasAtraso, originalDueAt: fecha(p.fechaLimiteOriginal), detectedAt: fecha(p.fechaDeteccion),
  paidAt: fechaONull(p.fechaCobro), status: p.estado === "cobrada" ? "paid" : "pending",
});

export const penaltyDto = (p: PenaltyView) => ({
  ...penaltySimpleDto(p), book: bookDto(p.libro), student: lectorDto(p.estudiante),
});

/** Prestamo sin enriquecer (alta, renovacion, devolucion). */
export const loanSimpleDto = (l: Loan) => ({
  id: l.id, code: l.codigo, isbn: l.isbn, copyCode: l.copia, userId: l.userId, siteId: l.sede,
  loanedAt: fecha(l.fechaPrestamo), dueAt: fecha(l.fechaLimite), returnedAt: fechaONull(l.fechaDevolucion),
  renewals: l.renovaciones, pickupCode: l.codigoRetiro,
});

export const loanDto = (l: LoanView) => ({
  ...loanSimpleDto(l),
  status: mapa({ en_curso: "active", proximo_a_vencer: "dueSoon", vencido: "overdue", sancionado: "penalized", devuelto: "returned" }, l.estado),
  daysLeft: l.diasRestantes, daysLate: l.diasAtraso,
  book: bookDto(l.libro), student: lectorDto(l.estudiante),
  penalty: l.sancion ? penaltySimpleDto(l.sancion) : null,
  renewal: { allowed: l.renovacion.puede, reason: l.renovacion.puede ? null : l.renovacion.motivo },
  penaltyPreview: l.multaPrevista === null ? null : { amount: montoContrato(l.multaPrevista), currency: "ARS" as const },
});

export const notificationDto = (n: Notification) => ({
  id: n.id, type: mapa({ sancion: "penalty", vencimiento: "dueDate", comprobante: "receipt" }, n.tipo),
  title: n.titulo, body: n.cuerpo, createdAt: fecha(n.fecha), read: n.leida,
});

export const activityDto = (a: Activity) => ({
  id: a.id,
  type: mapa({ devolucion: "return", prestamo: "loan", sancion: "penalty", alta_ejemplar: "copyAdded" }, a.tipo),
  text: a.texto,
  // fecha y hora se registran en hora de Buenos Aires
  createdAt: `${a.fecha}T${a.hora}:00${DESFASE_UTC}`,
});

export const receiptDto = (r: PaymentReceipt) => ({
  operationId: r.operacion, penaltyId: r.penaltyId, penaltyCode: r.penaltyCodigo, amount: montoContrato(r.monto), currency: "ARS",
  method: "institutionalBalance" as const, paidAt: fecha(r.fecha),
});

export const indicatorsDto = (i: import("../servicios/panel.js").Indicadores) => ({
  titles: i.titulos, copies: i.ejemplares, available: i.disponibles, loaned: i.prestados,
  maintenance: i.mantenimiento, overdue: i.vencidos,
});
