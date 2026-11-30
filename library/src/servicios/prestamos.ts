import {
  calcularFechaLimite,
  calcularMulta,
  correspondeSancion,
  diasAtraso,
  diasRestantes,
  DIAS_RENOVACION,
  estadoPrestamo,
  formatFecha,
  MAX_RENOVACIONES,
  nombreSede,
  nuevoCodigoRetiro,
  puedeRenovar,
  sumarDias,
} from "../dominio/reglas.js";
import { randomUUID } from "node:crypto";
import { ErrorDuplicado, type ConteoPrestamos, type NuevoPrestamo, type Pagina, type Repositorio, type Resultado } from "../datos/repositorio.js";
import type { Loan, LoanView, Penalty, SedeId } from "../dominio/tipos.js";
import { lectoresPorId, libroDesconocido, nombreDe, registrarActividad, usuariosQueCoinciden, type Contexto } from "./comun.js";
import { ErrorNegocio } from "./errores.js";
import { notificar } from "./notificaciones.js";
import { crearSancion, despuesDeSancionar, elegirTarifa } from "./sanciones.js";

export interface FiltroPrestamos {
  /** Busca por codigo de prestamo, DNI, legajo, nombre, titulo, ISBN, ejemplar o codigo de retiro. */
  q?: string;
  estado?: "activos" | "vencidos" | "devueltos" | "todos";
  userId?: string;
  sede?: SedeId;
}

const noHayPrestamo = () => new ErrorNegocio("NOT_FOUND", "No encontramos ese préstamo.", 404);
/** Numero del codigo legible, para ordenar ("PRE-999" < "PRE-1000"). */
const yaTenesEsteTitulo = () => new ErrorNegocio("LOAN_EXISTS", "Ya tenés un préstamo activo de este título.", 409);

/** Enriquece solo los prestamos de la pagina: libros, sanciones y lectores de esos ids. */
async function vistas(ctx: Contexto, prestamos: Loan[]): Promise<LoanView[]> {
  const [libros, sanciones, lector, tarifas] = await Promise.all([
    ctx.repo.librosPorIsbn([...new Set(prestamos.map((p) => p.isbn))]),
    ctx.repo.sancionesDePrestamos(prestamos.map((p) => p.id)),
    lectoresPorId(ctx, prestamos.map((p) => p.userId)),
    ctx.repo.tarifas(),
  ]);
  return prestamos.map((loan) => {
    const sancion = sanciones.find((s) => s.loanId === loan.id) ?? null;
    return {
      ...loan,
      libro: libros.find((l) => l.isbn === loan.isbn) ?? libroDesconocido(loan.isbn),
      estudiante: lector(loan.userId),
      estado: estadoPrestamo(loan, sancion, ctx.hoy),
      diasRestantes: diasRestantes(loan, ctx.hoy),
      diasAtraso: diasAtraso(loan, ctx.hoy),
      sancion,
      renovacion: puedeRenovar(loan, sancion, ctx.hoy),
      multaPrevista: !loan.fechaDevolucion && !sancion && correspondeSancion(loan, ctx.hoy)
        ? calcularMulta(elegirTarifa(tarifas, ctx.hoy, loan.sede), diasAtraso(loan, ctx.hoy))
        : null,
    };
  });
}

export const PAGINA_INICIAL: Pagina = { desde: 0, limite: 50 };

/** Los mas recientes primero, filtrados y paginados en la base. */
export async function listarPrestamos(ctx: Contexto, filtro: FiltroPrestamos = {}, pagina = PAGINA_INICIAL): Promise<Resultado<LoanView>> {
  const r = await ctx.repo.buscarPrestamos({
    texto: filtro.q, userIds: await usuariosQueCoinciden(ctx, filtro.q), userId: filtro.userId, sede: filtro.sede,
    estado: filtro.estado, hoy: ctx.hoy,
  }, pagina);
  return { items: await vistas(ctx, r.items), hayMas: r.hayMas };
}

/** Cantidades por estado para la misma busqueda (pestanas y badges). */
export async function contarPrestamos(ctx: Contexto, filtro: Omit<FiltroPrestamos, "estado"> = {}): Promise<ConteoPrestamos> {
  return ctx.repo.contarPrestamos({
    texto: filtro.q, userIds: await usuariosQueCoinciden(ctx, filtro.q), userId: filtro.userId, sede: filtro.sede, hoy: ctx.hoy,
  });
}

/** Con userId (estudiante), un prestamo ajeno responde igual que uno inexistente. */
export async function obtenerPrestamo(ctx: Contexto, id: string, userId?: string): Promise<LoanView> {
  const prestamo = await ctx.repo.prestamo(id);
  if (!prestamo || (userId && prestamo.userId !== userId)) throw noHayPrestamo();
  return (await vistas(ctx, [prestamo]))[0];
}

/**
 * Toma el primer ejemplar disponible en la sede, con limite a 14 dias y codigo de retiro.
 *
 * Concurrencia: tomarEjemplarDisponible bloquea el ejemplar y saltea los que
 * otro pedido ya tomo; si aun asi dos pedidos chocan, las restricciones de la
 * base (un prestamo abierto por ejemplar y por usuario+titulo) rechazan el segundo.
 */
export async function solicitarPrestamo(ctx: Contexto, isbn: string, sede: SedeId, userId: string): Promise<Loan> {
  const nombre = await nombreDe(ctx, userId);
  return ctx.repo.transaccion(async (r) => {
    // Bloqueado: una baja del titulo en paralelo espera (o este pedido la ve).
    const libro = await r.libro(isbn, { bloquear: true });
    if (!libro) throw new ErrorNegocio("NOT_FOUND", "No encontramos ese título.", 404);
    if (!libro.activo) {
      throw new ErrorNegocio("BOOK_INACTIVE", "El título está dado de baja y no se puede solicitar.", 409);
    }
    if (await r.tieneSancionPendiente(userId)) {
      throw new ErrorNegocio(
        "SANCTION_PENDING",
        "Tenés una sanción pendiente de pago. Regularizá la multa para volver a solicitar préstamos.",
        409,
      );
    }
    if (await r.prestamoAbierto(userId, isbn)) throw yaTenesEsteTitulo();
    const ejemplar = await r.tomarEjemplarDisponible(isbn, sede);
    if (!ejemplar) {
      throw new ErrorNegocio("NO_COPIES", `No hay ejemplares disponibles de ${libro.titulo} en ${nombreSede(sede)}.`, 409);
    }

    const prestamo = await crearConCodigoDeRetiro(r, {
      id: randomUUID(),
      isbn,
      copia: ejemplar.codigo,
      userId,
      sede,
      fechaPrestamo: ctx.hoy,
      fechaLimite: calcularFechaLimite(ctx.hoy),
      fechaDevolucion: null,
      renovaciones: 0,
      codigoRetiro: nuevoCodigoRetiro(),
    });
    await r.actualizarEjemplar({ ...ejemplar, estado: "prestado" });
    await notificar(
      r,
      userId,
      "comprobante",
      "Comprobante disponible",
      `Tu préstamo ${prestamo.codigo} fue registrado. Retiralo en sede ${nombreSede(sede)} hasta el ${formatFecha(prestamo.fechaLimite)}.`,
      ctx.hoy,
    );
    await registrarActividad(r, "prestamo", `Nuevo préstamo · ${libro.titulo} — ${nombre}`, ctx.hoy);
    return prestamo;
  });
}

/** El codigo de retiro es unico entre los prestamos abiertos: ante un choque se sortea otro. */
async function crearConCodigoDeRetiro(r: Repositorio, datos: NuevoPrestamo): Promise<Loan> {
  for (let intento = 1; ; intento++) {
    try {
      return await r.crearPrestamo(intento === 1 ? datos : { ...datos, codigoRetiro: nuevoCodigoRetiro() });
    } catch (e) {
      if (!(e instanceof ErrorDuplicado)) throw e;
      if (e.restriccion === "uq_prestamos_retiro_abierto" && intento < 5) continue;
      if (e.restriccion === "uq_prestamos_titulo_abierto") throw yaTenesEsteTitulo();
      throw e;
    }
  }
}

/** Codigo de error segun el mismo orden de chequeos que puedeRenovar. */
function codigoRenovacion(loan: Loan, sancion: Penalty | null): string {
  if (loan.fechaDevolucion) return "ALREADY_RETURNED";
  if (sancion?.estado === "pendiente") return "SANCTION_PENDING";
  if (loan.renovaciones >= MAX_RENOVACIONES) return "RENEWAL_LIMIT";
  return "RENEWAL_NOT_ALLOWED";
}

/** Extiende la fecha limite 3 dias si el prestamo admite renovacion. */
export async function renovarPrestamo(ctx: Contexto, id: string, userId: string): Promise<Loan> {
  return ctx.repo.transaccion(async (r) => {
    const prestamo = await r.prestamo(id, { bloquear: true });
    if (!prestamo || prestamo.userId !== userId) throw noHayPrestamo();
    const sancion = (await r.sancionDe(id)) ?? null;
    const evaluacion = puedeRenovar(prestamo, sancion, ctx.hoy);
    if (!evaluacion.puede) throw new ErrorNegocio(codigoRenovacion(prestamo, sancion), evaluacion.motivo, 409);

    const renovado: Loan = {
      ...prestamo,
      fechaLimite: sumarDias(prestamo.fechaLimite, DIAS_RENOVACION),
      renovaciones: prestamo.renovaciones + 1,
    };
    await r.actualizarPrestamo(renovado);
    await notificar(
      r,
      prestamo.userId,
      "vencimiento",
      "Préstamo renovado",
      `${(await r.libro(prestamo.isbn))?.titulo ?? "El título"} ahora vence el ${formatFecha(renovado.fechaLimite)}.`,
      ctx.hoy,
    );
    return renovado;
  });
}

/**
 * Cierra el prestamo en el mostrador: libera el ejemplar y, si el atraso
 * alcanza los 8 dias y la deteccion no lo sanciono antes, genera la sancion.
 */
export async function devolverPrestamo(ctx: Contexto, id: string): Promise<{ prestamo: Loan; sancion: Penalty | null }> {
  // Solo para el nombre de los textos (CORE fuera de la transaccion); lo que decide se relee adentro.
  const previo = await ctx.repo.prestamo(id);
  const nombre = previo ? await nombreDe(ctx, previo.userId) : "Estudiante";

  const resultado = await ctx.repo.transaccion(async (r) => {
    // Bloqueado: el job de atrasos no puede sancionarlo a la vez que se devuelve.
    const prestamo = await r.prestamo(id, { bloquear: true });
    if (!prestamo) throw noHayPrestamo();
    if (prestamo.fechaDevolucion) throw new ErrorNegocio("ALREADY_RETURNED", "Este préstamo ya fue devuelto.", 409);

    const devuelto: Loan = { ...prestamo, fechaDevolucion: ctx.hoy };
    await r.actualizarPrestamo(devuelto);
    const ejemplar = await r.ejemplar(prestamo.copia, { bloquear: true });
    if (ejemplar) await r.actualizarEjemplar({ ...ejemplar, estado: "disponible" });

    const sancion = await crearSancion(r, ctx.hoy, devuelto, nombre, ctx.correlationId);
    const titulo = (await r.libro(prestamo.isbn))?.titulo;
    await notificar(
      r,
      prestamo.userId,
      "comprobante",
      "Devolución registrada",
      `Recibimos ${titulo ?? "el libro"} en sede ${nombreSede(prestamo.sede)}. El préstamo ${prestamo.codigo} quedó cerrado.`,
      ctx.hoy,
    );
    await registrarActividad(r, "devolucion", `Devolución registrada · ${titulo ?? "Libro"} — ${nombre}`, ctx.hoy);
    return { prestamo: devuelto, sancion };
  });

  if (resultado.sancion) await despuesDeSancionar(ctx, resultado.sancion);
  return resultado;
}
