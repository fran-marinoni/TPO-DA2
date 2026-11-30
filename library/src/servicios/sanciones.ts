import { randomUUID } from "node:crypto";
import type { ConteoSanciones, Pagina, Repositorio, Resultado } from "../datos/repositorio.js";
import { calcularMulta, correspondeSancion, diasAtraso, formatMonto, sedesActivas, TARIFA_INICIAL } from "../dominio/reglas.js";
import type { FechaISO, Loan, PaymentReceipt, Penalty, PenaltyView, SedeId, Tarifa } from "../dominio/tipos.js";
import type { PuertoBackoffice } from "../integracion/backoffice-http.js";
import { CoreNoDisponible, SaldoInsuficiente, SinBilletera } from "../integracion/core.js";
import { encolarSancion, publicarPendientes } from "./eventos.js";
import { lectoresPorId, libroDesconocido, nombreDe, registrarActividad, usuariosQueCoinciden, type Contexto } from "./comun.js";
import { ErrorNegocio } from "./errores.js";
import { notificar } from "./notificaciones.js";

export interface FiltroSanciones {
  estado?: "todas" | "cobradas" | "pendientes";
  userId?: string;
  q?: string;
}

const noHaySancion = () => new ErrorNegocio("NOT_FOUND", "No encontramos esa sanción.", 404);

/**
 * Tarifa que rige hoy en una sede: la de esa sede si el Backoffice cargo una
 * (override), si no la global; en las dos, la de vigenteDesde mas reciente que no
 * sea futura. Sin ninguna, TARIFA_INICIAL.
 */
export function elegirTarifa(tarifas: Tarifa[], hoy: FechaISO, sede?: SedeId): { base: number; diaria: number } {
  const ultima = (lista: Tarifa[]) =>
    lista.filter((t) => t.vigenteDesde <= hoy).sort((a, b) => b.vigenteDesde.localeCompare(a.vigenteDesde))[0];
  return (sede ? ultima(tarifas.filter((t) => t.sede === sede)) : undefined) ?? ultima(tarifas.filter((t) => t.sede === null)) ?? TARIFA_INICIAL;
}

/**
 * Consulta la multa vigente en el Backoffice (GET /internal/v1/rates/library-late-fee),
 * global y por cada sede activa, y guarda las que no teniamos. Complementa al evento
 * backoffice.rate.changed.v1: cubre el arranque y cualquier mensaje perdido.
 * Devuelve cuantas tarifas nuevas guardo.
 */
export async function sincronizarTarifas(repo: Repositorio, backoffice: PuertoBackoffice, correlationId: string): Promise<number> {
  const conocidas = await repo.tarifas();
  const nuevas = new Map<string, Tarifa>();
  for (const sede of [null, ...sedesActivas().map((x) => x.id)]) {
    const t = await backoffice.tarifaMulta(sede, correlationId);
    if (!t) continue;
    const tarifa: Tarifa = { base: t.base, diaria: t.diaria, sede: t.sede, vigenteDesde: t.vigenteDesde };
    const igual = conocidas.some((c) => c.sede === tarifa.sede && c.vigenteDesde === tarifa.vigenteDesde && c.base === tarifa.base && c.diaria === tarifa.diaria);
    if (!igual) nuevas.set(`${tarifa.sede ?? "*"}|${tarifa.vigenteDesde}`, tarifa);
  }
  for (const t of nuevas.values()) await repo.transaccion((r) => r.guardarTarifa(t));
  return nuevas.size;
}

export async function tarifaVigente(repo: Repositorio, hoy: FechaISO, sede?: SedeId) {
  return elegirTarifa(await repo.tarifas(), hoy, sede);
}

/** Multa de un prestamo si se sancionara hoy (0 si el atraso no llega al umbral). */
export async function multaDe(repo: Repositorio, hoy: FechaISO, prestamo: Loan): Promise<number> {
  return calcularMulta(await tarifaVigente(repo, hoy, prestamo.sede), diasAtraso(prestamo, hoy));
}

/**
 * Crea la sancion dentro de una transaccion ya abierta (`r`). Devuelve null si
 * el prestamo ya tenia una o el atraso no llega al umbral. No publica el evento.
 */
export async function crearSancion(
  r: Repositorio, hoy: FechaISO, prestamo: Loan, nombre: string, correlationId: string,
): Promise<Penalty | null> {
  // El llamador tiene el prestamo bloqueado, asi que el chequeo no compite con
  // otra transaccion; igual, uq_sanciones_prestamo en la base es la garantia final.
  if (!correspondeSancion(prestamo, hoy) || (await r.sancionDe(prestamo.id))) return null;
  const sancion = await r.crearSancion({
    id: randomUUID(),
    loanId: prestamo.id,
    userId: prestamo.userId,
    isbn: prestamo.isbn,
    monto: await multaDe(r, hoy, prestamo),
    diasAtraso: diasAtraso(prestamo, hoy),
    fechaLimiteOriginal: prestamo.fechaLimite,
    fechaDeteccion: hoy,
    fechaCobro: null,
    estado: "pendiente",
    transaccionId: null,
  });
  // Outbox: el evento queda guardado junto con la sancion; si el CORE esta caido no se pierde.
  await encolarSancion(r, sancion, correlationId);
  const titulo = (await r.libro(prestamo.isbn))?.titulo ?? "prestado";
  await notificar(
    r,
    prestamo.userId,
    "sancion",
    "Nueva sanción aplicada",
    `Se aplicó una multa de ${formatMonto(sancion.monto)} por la devolución tardía del libro ${titulo}.`,
    hoy,
  );
  await registrarActividad(r, "sancion", `Sanción generada · ${sancion.codigo} — ${nombre}`, hoy);
  return sancion;
}

/**
 * Despues de crear una sancion (devolucion tardia o job de atrasos): se publica el
 * evento y se intenta el debito automatico (contrato §12: sancion -> debito ->
 * guardar transactionId). Nada de esto revierte la sancion si falla: el evento
 * queda en la outbox y el cobro lo reintenta el job o lo hace el alumno con "Pagar".
 */
export async function despuesDeSancionar(ctx: Contexto, sancion: Penalty): Promise<void> {
  await publicarPendientes(ctx).catch(() => 0);
  await cobrarAutomaticamente(ctx, sancion);
}

export async function aplicarSancion(ctx: Contexto, prestamo: Loan): Promise<Penalty | null> {
  const nombre = await nombreDe(ctx, prestamo.userId);
  const sancion = await ctx.repo.transaccion(async (r) => {
    // Bloqueado: si en paralelo se esta devolviendo, uno espera al otro y ve su resultado.
    const actual = await r.prestamo(prestamo.id, { bloquear: true });
    return actual ? crearSancion(r, ctx.hoy, actual, nombre, ctx.correlationId) : null;
  });
  if (sancion) await despuesDeSancionar(ctx, sancion);
  return sancion;
}

/* --- Cobro ----------------------------------------------------------- */

type ResultadoCobro =
  | { estado: "cobrada"; recibo: PaymentReceipt }
  | { estado: "sin_saldo" | "sin_billetera" | "core_caido" };

/**
 * Debita la multa en el CORE y la marca cobrada con su transactionId. El debito va
 * fuera de la transaccion (es una llamada de red) y es idempotente por
 * Idempotency-Key = id de la sancion: si dos cobros corren a la vez, el CORE
 * debita una sola vez y los dos ven el mismo transactionId.
 */
async function cobrar(ctx: Contexto, sancion: Penalty, origen: "automatico" | "manual"): Promise<ResultadoCobro> {
  let transaccion: string;
  try {
    ({ transaccion } = await ctx.core.debitar(sancion.userId, sancion.monto, sancion.id, ctx.correlationId, {
      loanId: sancion.loanId, codigo: sancion.codigo,
    }));
  } catch (e) {
    if (e instanceof SaldoInsuficiente) return { estado: "sin_saldo" };
    if (e instanceof SinBilletera) return { estado: "sin_billetera" };
    if (e instanceof CoreNoDisponible) return { estado: "core_caido" };
    throw e;
  }

  const nombre = await nombreDe(ctx, sancion.userId);
  const recibo = await ctx.repo.transaccion(async (r) => {
    const actual = (await r.sancion(sancion.id, { bloquear: true })) ?? sancion;
    const comprobante = (s: Penalty): PaymentReceipt => ({
      operacion: s.transaccionId ?? transaccion, penaltyId: s.id, penaltyCodigo: s.codigo, monto: s.monto, metodo: "saldo",
      fecha: s.fechaCobro ?? ctx.hoy,
    });
    // Otro cobro en paralelo ya la marco: el CORE debito una sola vez, mismo comprobante.
    if (actual.estado === "cobrada") return comprobante(actual);
    const cobrada: Penalty = { ...actual, estado: "cobrada", fechaCobro: ctx.hoy, transaccionId: transaccion };
    await r.actualizarSancion(cobrada);
    const libro = await r.libro(actual.isbn);
    await notificar(
      r,
      sancion.userId,
      "sancion",
      origen === "automatico" ? "Multa debitada de tu saldo" : "Sanción regularizada",
      origen === "automatico"
        ? `Debitamos ${formatMonto(actual.monto)} de tu saldo institucional por la multa ${actual.codigo}.`
        : `Registramos el pago de ${formatMonto(actual.monto)} por la multa ${actual.codigo}.`,
      ctx.hoy,
    );
    await registrarActividad(r, "sancion", `Multa cobrada · ${actual.codigo} — ${nombre}${libro ? ` (${libro.titulo})` : ""}`, ctx.hoy);
    return comprobante(cobrada);
  });
  return { estado: "cobrada", recibo };
}

/** Debito automatico: si no hay saldo o el CORE no responde, la multa queda pendiente y se reintenta despues. */
export async function cobrarAutomaticamente(ctx: Contexto, sancion: Penalty): Promise<boolean> {
  if (sancion.estado === "cobrada") return false;
  return (await cobrar(ctx, sancion, "automatico")).estado === "cobrada";
}

/** Reintento del job: las pendientes sin debito (por ejemplo, porque el alumno no tenia saldo). */
export async function reintentarCobros(ctx: Contexto, limite = 50): Promise<number> {
  let cobradas = 0;
  for (const s of await ctx.repo.sancionesPorCobrar(limite)) {
    if (await cobrarAutomaticamente(ctx, s)) cobradas++;
  }
  return cobradas;
}

async function vistas(ctx: Contexto, sanciones: Penalty[]): Promise<PenaltyView[]> {
  const [libros, lector] = await Promise.all([
    ctx.repo.librosPorIsbn([...new Set(sanciones.map((s) => s.isbn))]),
    lectoresPorId(ctx, sanciones.map((s) => s.userId)),
  ]);
  return sanciones.map((s) => ({
    ...s,
    libro: libros.find((l) => l.isbn === s.isbn) ?? libroDesconocido(s.isbn),
    estudiante: lector(s.userId),
  }));
}

/** Las mas nuevas primero, filtradas y paginadas en la base. */
export async function listarSanciones(
  ctx: Contexto, filtro: FiltroSanciones = {}, pagina: Pagina = { desde: 0, limite: 50 },
): Promise<Resultado<PenaltyView>> {
  const r = await ctx.repo.buscarSanciones({
    texto: filtro.q, userIds: await usuariosQueCoinciden(ctx, filtro.q), userId: filtro.userId, estado: filtro.estado,
  }, pagina);
  return { items: await vistas(ctx, r.items), hayMas: r.hayMas };
}

/** Cantidades y montos para la misma busqueda (tarjetas y badges). */
export async function contarSanciones(ctx: Contexto, filtro: Omit<FiltroSanciones, "estado"> = {}): Promise<ConteoSanciones> {
  return ctx.repo.contarSanciones({ texto: filtro.q, userIds: await usuariosQueCoinciden(ctx, filtro.q), userId: filtro.userId });
}

/** Con userId (estudiante), una sancion ajena responde igual que una inexistente. */
export async function obtenerSancion(ctx: Contexto, id: string, userId?: string): Promise<PenaltyView> {
  const sancion = await ctx.repo.sancion(id);
  if (!sancion || (userId && sancion.userId !== userId)) throw noHaySancion();
  return (await vistas(ctx, [sancion]))[0];
}

/** "Pagar" desde el portal: el mismo cobro, con el error explicado si no se puede. */
export async function pagarSancion(ctx: Contexto, id: string, userId: string): Promise<PaymentReceipt> {
  const sancion = await ctx.repo.transaccion(async (r) => {
    const s = await r.sancion(id, { bloquear: true });
    if (!s || s.userId !== userId) throw noHaySancion();
    if (s.estado === "cobrada") throw new ErrorNegocio("ALREADY_PAID", "Esta multa ya fue abonada.", 409);
    return s;
  });
  const r = await cobrar(ctx, sancion, "manual");
  if (r.estado === "cobrada") return r.recibo;
  if (r.estado === "sin_saldo") {
    throw new ErrorNegocio("INSUFFICIENT_FUNDS", "No tenés saldo suficiente en tu cuenta UADEnet para pagar esta multa.", 422);
  }
  if (r.estado === "sin_billetera") {
    throw new ErrorNegocio("WALLET_NOT_FOUND", "Tu cuenta UADEnet todavía no tiene billetera. Consultá en Soporte UADEnet.", 409);
  }
  throw new ErrorNegocio("CORE_UNAVAILABLE", "No pudimos procesar el pago en este momento. Intentá de nuevo en unos minutos.", 503);
}
