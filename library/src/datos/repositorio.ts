import type {
  Activity,
  Book,
  BookWithStock,
  FechaISO,
  Copy,
  Loan,
  Location,
  Notification,
  Penalty,
  Sede,
  SedeId,
  Tarifa,
} from "../dominio/tipos.js";

/** Lectura que bloquea la fila hasta el fin de la transaccion (SELECT ... FOR UPDATE). */
export interface Bloqueo {
  bloquear?: boolean;
}

/** Pagina pedida: desde que posicion y cuantos. */
export interface Pagina {
  desde: number;
  limite: number;
}
/** Una pagina de resultados; `hayMas` indica si existe la siguiente. */
export interface Resultado<T> {
  items: T[];
  hayMas: boolean;
}

export interface FiltroLibros {
  /** Busca en titulo, autor e ISBN. */
  texto?: string;
  /** Sede para "solo con stock" (sin sede: en cualquiera). */
  sede?: SedeId;
  categoria?: string;
  soloStock?: boolean;
  incluirInactivos?: boolean;
  orden?: "recientes" | "titulo" | "disponibilidad";
  /** Solo titulos con algun ejemplar (no dado de baja) en esa sede. */
  conEjemplaresEn?: SedeId;
}

/** Ejemplar con el titulo de su libro, para el listado de stock. */
export type EjemplarConLibro = Copy & { titulo: string; libroActivo: boolean };

/** Busqueda de prestamos o sanciones. `texto` se compara con codigos, ISBN y titulo; `userIds` suma los usuarios que coincidieron por nombre/DNI/legajo. */
export interface FiltroPrestamos {
  texto?: string;
  userIds?: string[];
  userId?: string;
  sede?: SedeId;
  estado?: "activos" | "vencidos" | "devueltos" | "todos";
  /** Para "vencidos": fecha_limite < hoy. */
  hoy: FechaISO;
}
export interface FiltroSanciones {
  texto?: string;
  userIds?: string[];
  userId?: string;
  estado?: "todas" | "cobradas" | "pendientes";
}
/** Evento esperando a publicarse en el CORE (outbox). */
export interface EventoSaliente {
  eventId: string;
  eventType: string;
  /** Envelope completo, tal cual se manda. */
  envelope: unknown;
  intentos: number;
}

export interface ConteoPrestamos { activos: number; vencidos: number; devueltos: number; todos: number }
export interface ConteoSanciones { todas: number; pendientes: number; cobradas: number; montoPendiente: number; montoCobrado: number }
export interface ConteoEjemplares {
  titulos: number; ejemplares: number; disponibles: number; prestados: number; mantenimiento: number; vencidos: number;
}

/** Datos para crear un prestamo: el codigo legible lo asigna la base. */
export type NuevoPrestamo = Omit<Loan, "codigo">;
/** Datos para crear una sancion: los codigos legibles los resuelve la base. */
export type NuevaSancion = Omit<Penalty, "codigo" | "loanCodigo">;

/**
 * Una restriccion UNIQUE de la base rechazo el alta (por ejemplo, un segundo
 * prestamo abierto del mismo ejemplar). `restriccion` es el nombre del indice
 * (`uq_prestamos_copia_abierta`, ...) para que el servicio traduzca el error.
 */
export class ErrorDuplicado extends Error {
  constructor(readonly restriccion: string) {
    super(`Valor duplicado (${restriccion})`);
  }
}

/** Se intento modificar una fila que no existe. */
export class ErrorNoExiste extends Error {}

/**
 * Acceso a datos de la Biblioteca. La implementacion real es MariaDB/MySQL; la
 * de memoria replica las mismas restricciones para los tests.
 *
 * - `crearX` inserta y falla con ErrorDuplicado si la clave ya existe: nunca pisa.
 * - `actualizarX` modifica y falla con ErrorNoExiste si la fila no esta.
 * - `{ bloquear: true }` solo tiene efecto dentro de `transaccion`.
 * - Listas: el orden NO esta especificado salvo que se indique.
 * - Dentro de `transaccion` se usa solo el `repo` que recibe el callback; no se
 *   soportan transacciones anidadas.
 */
export interface Repositorio {
  /* --- Catalogo --- */
  libros(): Promise<Book[]>;
  /** Catalogo con stock calculado, filtrado, ordenado y paginado en la base. */
  buscarLibros(f: FiltroLibros, p: Pagina): Promise<Resultado<BookWithStock>>;
  libroConStock(isbn: string): Promise<BookWithStock | undefined>;
  librosPorIsbn(isbns: string[]): Promise<Book[]>;
  /** Categorias de los titulos activos. */
  categoriasEnUso(): Promise<string[]>;
  libro(isbn: string, opciones?: Bloqueo): Promise<Book | undefined>;
  crearLibro(libro: Book): Promise<void>;
  actualizarLibro(libro: Book): Promise<void>;

  ejemplares(isbn?: string): Promise<Copy[]>;
  ejemplar(codigo: string, opciones?: Bloqueo): Promise<Copy | undefined>;
  /**
   * Bloquea y devuelve el primer ejemplar disponible (por codigo) del titulo en
   * la sede. Saltea los que otra transaccion ya tiene bloqueados: dos pedidos
   * simultaneos se llevan ejemplares distintos o uno se queda sin stock.
   */
  tomarEjemplarDisponible(isbn: string, sede: SedeId): Promise<Copy | undefined>;
  crearEjemplares(copias: Copy[]): Promise<void>;
  actualizarEjemplar(copia: Copy): Promise<void>;
  /** Ordenados por titulo y codigo; busca en titulo, ISBN y codigo de inventario. */
  buscarEjemplares(f: { sede?: SedeId; texto?: string }, p: Pagina): Promise<Resultado<EjemplarConLibro>>;
  /** Reserva `cantidad` numeros correlativos para codigos de inventario (BA-xxx). */
  reservarNumerosEjemplar(cantidad: number): Promise<number[]>;

  /* --- Prestamos --- */
  prestamos(): Promise<Loan[]>;
  /** De los mas recientes a los mas viejos (fecha de prestamo y codigo). */
  buscarPrestamos(f: FiltroPrestamos, p: Pagina): Promise<Resultado<Loan>>;
  contarPrestamos(f: Omit<FiltroPrestamos, "estado">): Promise<ConteoPrestamos>;
  /** Prestamos abiertos con fecha_limite anterior a `limite` (candidatos a sancion). */
  prestamosVencidosAntesDe(limite: FechaISO): Promise<Loan[]>;
  /** Contadores del panel del bibliotecario (sin ejemplares dados de baja). */
  contarEjemplares(sede: SedeId | undefined, hoy: FechaISO): Promise<ConteoEjemplares>;
  prestamo(id: string, opciones?: Bloqueo): Promise<Loan | undefined>;
  /** Prestamo sin devolver del usuario para ese titulo, si lo hay. */
  prestamoAbierto(userId: string, isbn: string): Promise<Loan | undefined>;
  crearPrestamo(p: NuevoPrestamo): Promise<Loan>;
  actualizarPrestamo(p: Loan): Promise<void>;

  /* --- Sanciones --- */
  sanciones(): Promise<Penalty[]>;
  /** De la mas nueva a la mas vieja (por codigo). */
  buscarSanciones(f: FiltroSanciones, p: Pagina): Promise<Resultado<Penalty>>;
  contarSanciones(f: Omit<FiltroSanciones, "estado">): Promise<ConteoSanciones>;
  sancionesDePrestamos(loanIds: string[]): Promise<Penalty[]>;
  sancion(id: string, opciones?: Bloqueo): Promise<Penalty | undefined>;
  sancionDe(loanId: string): Promise<Penalty | undefined>;
  tieneSancionPendiente(userId: string): Promise<boolean>;
  /** Pendientes sin transactionId, para reintentar el debito automatico. */
  sancionesPorCobrar(limite: number): Promise<Penalty[]>;
  crearSancion(s: NuevaSancion): Promise<Penalty>;
  actualizarSancion(s: Penalty): Promise<void>;

  /* --- Notificaciones y actividad --- */
  /** De la mas nueva a la mas vieja (fecha y, dentro del dia, orden de alta). */
  notificaciones(userId: string): Promise<Notification[]>;
  buscarNotificaciones(userId: string, tipo: "sin_leer" | "vencimiento" | "sancion" | undefined, p: Pagina): Promise<Resultado<Notification>>;
  crearNotificacion(n: Notification): Promise<void>;
  /** Marca como leidas las indicadas (o todas si no se pasan ids). Devuelve cuantas cambio. */
  marcarNotificacionesLeidas(userId: string, ids?: string[]): Promise<number>;
  /** De la mas nueva a la mas vieja. */
  actividad(p?: Pagina): Promise<Activity[]>;
  registrarActividad(a: Activity): Promise<void>;

  /* --- Outbox de eventos hacia el CORE --- */
  /** Se llama dentro de la misma transaccion que el hecho que el evento cuenta. */
  encolarEvento(e: { eventId: string; eventType: string; envelope: unknown }): Promise<void>;
  /** Los que ya toca intentar, del mas viejo al mas nuevo. */
  eventosPendientes(limite: number): Promise<EventoSaliente[]>;
  marcarEventoPublicado(eventId: string): Promise<void>;
  /** Suma un intento y programa el siguiente con espera creciente; `definitivo` lo deja de intentar. */
  registrarFalloEvento(eventId: string, error: string, definitivo: boolean): Promise<void>;

  /* --- Datos que llegan del Backoffice (upsert legitimo: son reflejo de otro sistema) --- */
  tarifas(): Promise<Tarifa[]>;
  /** Una tarifa de la misma sede (o global) y el mismo `vigenteDesde` reemplaza a la anterior. */
  guardarTarifa(t: Tarifa): Promise<void>;
  ubicaciones(): Promise<Location[]>;
  guardarUbicacion(l: Location): Promise<void>;
  /** Copia local de las sedes del Backoffice (para arrancar sin el y mostrar nombres de sedes dadas de baja). */
  sedes(): Promise<Sede[]>;
  /** Reemplaza la copia local por la lista que devolvio el Backoffice. */
  guardarSedes(lista: Sede[]): Promise<void>;
  /**
   * Inbox de eventos recibidos: registra el eventId y devuelve false si ya estaba
   * (reentrega). Se llama dentro de la misma transaccion que el efecto del evento.
   */
  registrarEventoRecibido(eventId: string, eventType: string, resultado: string): Promise<boolean>;
  /** Personas con algun prestamo: candidatas para buscar por nombre, DNI o legajo en el Backoffice. */
  usuariosConPrestamos(): Promise<string[]>;

  /**
   * Unidad de trabajo: todo lo que se escribe adentro se aplica junto o nada.
   * La consistencia ante concurrencia sale de los bloqueos por fila
   * (`bloquear`, `tomarEjemplarDisponible`) y de las restricciones de la base,
   * no de serializar todas las transacciones.
   */
  transaccion<T>(trabajo: (repo: Repositorio) => Promise<T>): Promise<T>;

  /**
   * Corre `trabajo` solo si nadie mas tiene el lock `nombre` (entre procesos:
   * GET_LOCK de la base). Si esta tomado, no espera: devuelve undefined.
   */
  conLock<T>(nombre: string, trabajo: () => Promise<T>): Promise<T | undefined>;

  /** Comprueba que la base responde (readiness). */
  ping(): Promise<void>;
}

/** "PRE-1009" */
export const codigoPrestamo = (numero: number): string => `PRE-${numero}`;
/** "SAN-00032" */
export const codigoSancion = (numero: number): string => `SAN-${String(numero).padStart(5, "0")}`;
/** "BA-032" */
export const codigoEjemplar = (numero: number): string => `BA-${String(numero).padStart(3, "0")}`;
