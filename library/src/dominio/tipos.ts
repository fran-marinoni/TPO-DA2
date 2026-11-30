/* ---------------------------------------------------------------
   Modelo de dominio del modulo Biblioteca.
   Las formas internas de la Biblioteca; el contrato publico con el
   resto del sistema es el JSON de la API (ver library/src/http).
   --------------------------------------------------------------- */

/** Fecha en formato ISO corto: "2026-08-26". */
export type FechaISO = string;

/** siteId del Backoffice (UUID). Las sedes no se fijan en el codigo: vienen de GET /internal/v1/sites. */
export type SedeId = string;

export interface Sede {
  id: SedeId;
  /** Codigo corto del Backoffice (ej. "MON"). */
  codigo: string;
  nombre: string;
  ciudad: string;
  direccion?: string;
  /** Las sedes dadas de baja siguen en la lista del Backoffice (baja logica) para poder mostrar su nombre. */
  activa: boolean;
}

export type Rol = "estudiante" | "bibliotecario";

/** Lector de la Biblioteca: lo entrega el CORE, aca solo se usa su forma. */
export interface Lector {
  id: string;
  nombre: string;
  email: string;
  legajo: string;
  dni: string;
  rol: Rol;
  sedeDefault: SedeId;
  /** Iniciales para el avatar del sidebar, ej. "AG". */
  iniciales: string;
  /** Etiqueta que se muestra bajo el nombre, ej. "Estudiante". */
  etiqueta: string;
}

export type Categoria =
  | "Programación"
  | "Arquitectura"
  | "Bases de datos"
  | "Sistemas"
  | "UX"
  | "Redes"
  | "Algoritmos";

export interface Book {
  isbn: string;
  titulo: string;
  autor: string;
  editorial: string;
  anio: number;
  categoria: Categoria;
  descripcion: string;
  /** false cuando el titulo fue dado de baja del catalogo (se puede reactivar). */
  activo: boolean;
  /** URL de la portada (archivo subido o externa); null si no tiene. */
  portadaUrl: string | null;
}

export type EstadoEjemplar =
  | "disponible"
  | "prestado"
  | "mantenimiento"
  | "baja";

export interface Copy {
  /** Codigo de inventario, ej. "BA-014". */
  codigo: string;
  isbn: string;
  sede: SedeId;
  estado: EstadoEjemplar;
}

export type EstadoPrestamo =
  | "en_curso"
  | "proximo_a_vencer"
  | "vencido"
  | "sancionado"
  | "devuelto";

export interface Loan {
  /** UUID: la clave del prestamo en rutas, sanciones y eventos. */
  id: string;
  /** Codigo legible para personas, ej. "PRE-1003". Lo asigna la base al crear. */
  codigo: string;
  isbn: string;
  /** Codigo del ejemplar asignado. */
  copia: string;
  userId: string;
  sede: SedeId;
  fechaPrestamo: FechaISO;
  fechaLimite: FechaISO;
  fechaDevolucion: FechaISO | null;
  renovaciones: number;
  /** Codigo que el estudiante presenta en el mostrador, ej. "RET-482910". */
  codigoRetiro: string;
}

export type EstadoSancion = "pendiente" | "cobrada";

export interface Penalty {
  /** UUID; arma la externalReference del cobro (penalty/{id}). */
  id: string;
  /** Codigo legible, ej. "SAN-00031". Lo asigna la base al crear. */
  codigo: string;
  loanId: string;
  /** Codigo legible del prestamo sancionado (derivado, para mostrar). */
  loanCodigo: string;
  userId: string;
  isbn: string;
  monto: number;
  diasAtraso: number;
  fechaLimiteOriginal: FechaISO;
  fechaDeteccion: FechaISO;
  fechaCobro: FechaISO | null;
  estado: EstadoSancion;
  /** transactionId del debito en el CORE (null mientras no se cobro). */
  transaccionId: string | null;
}

export type TipoNotificacion = "sancion" | "vencimiento" | "comprobante";

export interface Notification {
  id: string;
  userId: string;
  tipo: TipoNotificacion;
  titulo: string;
  cuerpo: string;
  fecha: FechaISO;
  leida: boolean;
}

export type TipoActividad =
  | "devolucion"
  | "prestamo"
  | "sancion"
  | "alta_ejemplar";

/** Feed de actividad reciente del panel del bibliotecario. */
export interface Activity {
  id: string;
  tipo: TipoActividad;
  texto: string;
  fecha: FechaISO;
  hora: string;
}

/** Las multas solo se cobran con debito sobre el saldo institucional. */
export type MetodoPago = "saldo";

export interface PaymentReceipt {
  /** Nro. de operacion, ej. "OP-77301148". */
  operacion: string;
  penaltyId: string;
  penaltyCodigo: string;
  monto: number;
  metodo: MetodoPago;
  fecha: FechaISO;
}

/* --- Tipos derivados que consumen las vistas --- */

/** Libro con sus contadores de ejemplares ya calculados. */
export interface BookWithStock extends Book {
  totales: number;
  disponibles: number;
  prestados: number;
  /** Ejemplares disponibles por sede. */
  porSede: Record<SedeId, number | undefined>;
}

/** Prestamo enriquecido con libro, estudiante, estado calculado y dias. */
export interface LoanView extends Loan {
  libro: Book;
  estudiante: Lector;
  estado: EstadoPrestamo;
  diasRestantes: number;
  diasAtraso: number;
  sancion: Penalty | null;
  /** Si se puede renovar hoy y, si no, por que (lo decide el backend, no la UI). */
  renovacion: { puede: boolean; motivo: string };
  /** Multa que se generaria si se devuelve hoy (abierto, sin sancion y con 8+ dias de atraso); si no, null. */
  multaPrevista: number | null;
}

/** Sancion enriquecida con libro y estudiante. */
export interface PenaltyView extends Penalty {
  libro: Book;
  estudiante: Lector;
}

/** Ubicacion fisica (sala o deposito) de una sede, sincronizada desde el Backoffice. */
export interface Location {
  locationId: string;
  siteId: SedeId;
  name: string;
  capacity: number;
  status: string;
}

/**
 * Tarifa de la multa por devolucion tardia, definida por el Backoffice (G8):
 * multa = base + diaria x (dias de atraso - 7). `sede` null = rige en todas
 * las sedes; una tarifa de una sede le gana a la global. Rige la ultima con
 * vigenteDesde <= hoy.
 */
export interface Tarifa {
  base: number;
  diaria: number;
  sede: SedeId | null;
  vigenteDesde: FechaISO;
}
