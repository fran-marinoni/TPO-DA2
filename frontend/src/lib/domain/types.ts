/* ---------------------------------------------------------------
   Modelo de vista del portal (en castellano, como las pantallas).
   No es una copia del backend: lib/api/adaptadores.ts lo arma a
   partir de los DTO de la API, tipados con lib/api/esquema.d.ts
   (generado desde library/openapi.yaml con `npm run gen:api`).
   Si el contrato cambia, TypeScript marca el adaptador.
   --------------------------------------------------------------- */

/** Fecha en formato ISO corto: "2026-08-26". */
export type FechaISO = string;

/** Id de sede: las sedes vienen de la API (/sites), no se fijan en el front. */
export type SedeId = string;

export interface Sede {
  id: SedeId;
  nombre: string;
  ciudad: string;
  /** Domicilio de la sede. Opcional: la maqueta solo trae el de dos de las tres. */
  direccion?: string;
}

export type Rol = "estudiante" | "bibliotecario";

export interface User {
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

/** Categoria del catalogo: la lista valida la da la API (/categories?all=true). */
export type Categoria = string;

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
  /** URL de la portada; null si el titulo no tiene. */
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
  /** UUID: va en las rutas (/prestamos/{id}) y en las llamadas a la API. */
  id: string;
  /** Codigo legible para mostrar, ej. "PRE-1003". */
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
  /** UUID: va en las rutas (/sanciones/{id}) y en las llamadas a la API. */
  id: string;
  /** Codigo legible para mostrar, ej. "SAN-00031". */
  codigo: string;
  loanId: string;
  /** Codigo legible del prestamo, ej. "PRE-1001". */
  loanCodigo: string;
  userId: string;
  isbn: string;
  monto: number;
  diasAtraso: number;
  fechaLimiteOriginal: FechaISO;
  fechaDeteccion: FechaISO;
  fechaCobro: FechaISO | null;
  estado: EstadoSancion;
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
  estudiante: User;
  estado: EstadoPrestamo;
  diasRestantes: number;
  diasAtraso: number;
  sancion: Penalty | null;
  /** Lo decide el backend: si se puede renovar hoy y, si no, por que. */
  renovacion: { puede: boolean; motivo: string | null };
  /** Multa que generaria devolverlo hoy, calculada por el backend con la tarifa de la sede; null si no corresponde. */
  multaPrevista: number | null;
}

/** Sancion enriquecida con libro y estudiante. */
export interface PenaltyView extends Penalty {
  libro: Book;
  estudiante: User;
}
