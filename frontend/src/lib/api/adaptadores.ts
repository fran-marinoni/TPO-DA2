import type {
  Activity,
  Book,
  BookWithStock,
  Copy,
  EstadoEjemplar,
  EstadoPrestamo,
  Loan,
  LoanView,
  Notification,
  PaymentReceipt,
  Penalty,
  PenaltyView,
  Sede,
  TipoActividad,
  TipoNotificacion,
  User,
} from "@/lib/domain/types";
import type { components } from "./esquema";

/* ---------------------------------------------------------------
   DTO de la API -> modelo de vista. Los DTO salen del OpenAPI
   (esquema.d.ts), asi que un cambio de contrato rompe la compilacion
   aca y no en una pantalla.
   --------------------------------------------------------------- */

type S = components["schemas"];
export type BookDto = S["Book"];
export type BookWithStockDto = S["BookWithStock"];
export type CopyDto = S["Copy"];
export type CopyWithBookDto = S["CopyWithBook"];
export type LectorDto = S["Reader"];
export type PenaltyDtoSimple = S["Penalty"];
export type PenaltyDto = S["PenaltyView"];
export type LoanDtoSimple = S["Loan"];
export type LoanDto = S["LoanView"];
export type NotificationDto = S["Notification"];
export type ActivityDto = S["Activity"];
export type ReceiptDto = S["PaymentReceipt"];
export type IndicatorsDto = S["Indicators"];
export type SiteDto = S["Site"];
export type RulesDto = S["Rules"];

/** Pagina de una lista: los items y el cursor para pedir la siguiente (null si no hay). */
export interface Pagina<T> {
  items: T[];
  siguiente: string | null;
}

export const aPagina = <D, T>(p: { items: D[]; nextCursor?: string | null }, a: (d: D) => T): Pagina<T> => ({
  items: p.items.map(a),
  siguiente: p.nextCursor ?? null,
});

/** Dinero del contrato ("2500.00") a numero para mostrar. Los totales los suma el backend. */
export const aMonto = (s: string): number => Number(s);

/**
 * Valor de un enum del contrato al del portal. Si llega uno que no
 * conocemos, falla: inventar un estado ("en curso" para un vencido)
 * es peor que mostrar el error.
 */
function traducir<T extends string>(tabla: Record<string, T>, valor: string, que: string): T {
  const t = tabla[valor];
  if (!t) throw new Error(`La API devolvió un ${que} desconocido: "${valor}".`);
  return t;
}

export const aUsuario = (d: LectorDto): User => ({
  id: d.id,
  nombre: d.name,
  email: d.email,
  legajo: d.studentId,
  dni: d.nationalId,
  rol: traducir({ librarian: "bibliotecario", student: "estudiante" } as const, d.role, "rol"),
  sedeDefault: d.defaultSiteId,
  iniciales: d.initials,
  etiqueta: d.label,
});

export const aSede = (d: SiteDto): Sede => ({ id: d.id, nombre: d.name, ciudad: d.city, direccion: d.address ?? undefined });

export const aLibro = (d: BookDto): Book => ({
  isbn: d.isbn,
  titulo: d.title,
  autor: d.author,
  editorial: d.publisher,
  anio: d.year,
  categoria: d.category,
  descripcion: d.description,
  activo: d.active,
  portadaUrl: d.coverUrl ?? null,
});

export const aLibroConStock = (d: BookWithStockDto): BookWithStock => ({
  ...aLibro(d),
  totales: d.stock.total,
  disponibles: d.stock.available,
  prestados: d.stock.loaned,
  porSede: d.stock.bySite,
});

const ESTADOS_EJEMPLAR = {
  available: "disponible", loaned: "prestado", maintenance: "mantenimiento", retired: "baja",
} as const satisfies Record<CopyDto["status"], EstadoEjemplar>;

export const aEjemplar = (d: CopyDto): Copy => ({
  codigo: d.code,
  isbn: d.isbn,
  sede: d.siteId,
  estado: traducir(ESTADOS_EJEMPLAR, d.status, "estado de ejemplar"),
});

export const aEjemplarConLibro = (d: CopyWithBookDto): EjemplarConLibro => ({ ...aEjemplar(d), titulo: d.book.title, libroActivo: d.book.active });

/** Ejemplar con los datos de su titulo (stock por sede). */
export type EjemplarConLibro = Copy & { titulo: string; libroActivo: boolean };

export const aSancion = (d: PenaltyDtoSimple): Penalty => ({
  id: d.id,
  codigo: d.code,
  loanId: d.loanId,
  loanCodigo: d.loanCode,
  userId: d.userId,
  isbn: d.isbn,
  monto: aMonto(d.amount),
  diasAtraso: d.daysLate,
  fechaLimiteOriginal: d.originalDueAt,
  fechaDeteccion: d.detectedAt,
  fechaCobro: d.paidAt ?? null,
  estado: traducir({ paid: "cobrada", pending: "pendiente" } as const, d.status, "estado de sanción"),
});

export const aVistaSancion = (d: PenaltyDto): PenaltyView => ({
  ...aSancion(d),
  libro: aLibro(d.book),
  estudiante: aUsuario(d.student),
});

export const aPrestamo = (d: LoanDtoSimple): Loan => ({
  id: d.id,
  codigo: d.code,
  isbn: d.isbn,
  copia: d.copyCode,
  userId: d.userId,
  sede: d.siteId,
  fechaPrestamo: d.loanedAt,
  fechaLimite: d.dueAt,
  fechaDevolucion: d.returnedAt ?? null,
  renovaciones: d.renewals,
  codigoRetiro: d.pickupCode,
});

const ESTADOS_PRESTAMO = {
  active: "en_curso", dueSoon: "proximo_a_vencer", overdue: "vencido", penalized: "sancionado", returned: "devuelto",
} as const satisfies Record<LoanDto["status"], EstadoPrestamo>;

export const aVistaPrestamo = (d: LoanDto): LoanView => ({
  ...aPrestamo(d),
  libro: aLibro(d.book),
  estudiante: aUsuario(d.student),
  estado: traducir(ESTADOS_PRESTAMO, d.status, "estado de préstamo"),
  diasRestantes: d.daysLeft,
  diasAtraso: d.daysLate,
  sancion: d.penalty ? aSancion(d.penalty) : null,
  renovacion: { puede: d.renewal.allowed, motivo: d.renewal.reason ?? null },
  multaPrevista: d.penaltyPreview ? aMonto(d.penaltyPreview.amount) : null,
});

const TIPOS_NOTIFICACION = {
  penalty: "sancion", dueDate: "vencimiento", receipt: "comprobante",
} as const satisfies Record<NotificationDto["type"], TipoNotificacion>;

export const aNotificacion = (d: NotificationDto, userId: string): Notification => ({
  id: d.id,
  userId,
  tipo: traducir(TIPOS_NOTIFICACION, d.type, "tipo de notificación"),
  titulo: d.title,
  cuerpo: d.body,
  fecha: d.createdAt,
  leida: d.read,
});

const TIPOS_ACTIVIDAD = {
  return: "devolucion", loan: "prestamo", penalty: "sancion", copyAdded: "alta_ejemplar",
} as const satisfies Record<ActivityDto["type"], TipoActividad>;

/** createdAt viene con la zona de Buenos Aires ("2026-08-26T11:20:00-03:00"): fecha y hora salen tal cual. */
export const aActividad = (d: ActivityDto): Activity => ({
  id: d.id,
  tipo: traducir(TIPOS_ACTIVIDAD, d.type, "tipo de actividad"),
  texto: d.text,
  fecha: d.createdAt.slice(0, 10),
  hora: d.createdAt.slice(11, 16),
});

export const aComprobante = (d: ReceiptDto): PaymentReceipt => ({
  operacion: d.operationId,
  penaltyId: d.penaltyId,
  penaltyCodigo: d.penaltyCode,
  monto: aMonto(d.amount),
  metodo: traducir({ institutionalBalance: "saldo" } as const, d.method, "medio de pago"),
  fecha: d.paidAt,
});

export const aIndicadores = (d: IndicatorsDto) => ({
  titulos: d.titles,
  ejemplares: d.copies,
  disponibles: d.available,
  prestados: d.loaned,
  mantenimiento: d.maintenance,
  vencidos: d.overdue,
});

export type Indicadores = ReturnType<typeof aIndicadores>;
