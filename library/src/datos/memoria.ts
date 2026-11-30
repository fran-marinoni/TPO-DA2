import { sedesConocidas, SEDES_RESPALDO } from "../dominio/reglas.js";
import type { Book, BookWithStock, FechaISO, Loan, Penalty, Sede } from "../dominio/tipos.js";
import {
  codigoPrestamo, codigoSancion, ErrorDuplicado, ErrorNoExiste,
  type FiltroPrestamos, type FiltroSanciones, type Pagina, type Repositorio, type Resultado,
} from "./repositorio.js";
import { sembrar, type DatosSeed } from "./seed.js";

const copia = <T>(x: T): T => structuredClone(x);
const numeroDe = (codigo: string) => Number(codigo.replace(/\D/g, ""));
const abierto = (p: Loan) => p.fechaDevolucion === null;
/** Comparacion como la collation de la base: sin mayusculas ni acentos. */
const normal = (t: string) => t.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const contiene = (campo: string, t: string) => normal(campo).includes(normal(t));
const paginar = <T>(lista: T[], p: Pagina): Resultado<T> => ({
  items: copia(lista.slice(p.desde, p.desde + p.limite)), hayMas: lista.length > p.desde + p.limite,
});

/**
 * Repositorio en memoria, sembrado y corrido para que "hoy" sea `hoy`.
 *
 * Replica las restricciones de la migracion 001 (PK, UNIQUE y FK) con los
 * mismos nombres de indice, para que los servicios se prueben contra los mismos
 * errores que daria la base. Las transacciones se serializan con una cola:
 * aca no hay bloqueos por fila que emular.
 */
export function crearRepositorioEnMemoria(hoy: FechaISO): Repositorio {
  let d: DatosSeed = sembrar(hoy);
  let sedes: Sede[] = copia(SEDES_RESPALDO);
  const recibidos = new Set<string>();
  let numeroPrestamo = Math.max(1000, ...d.prestamos.map((p) => numeroDe(p.codigo))) + 1;
  let numeroSancion = Math.max(0, ...d.sanciones.map((s) => numeroDe(s.codigo))) + 1;
  let numeroEjemplar = Math.max(0, ...d.ejemplares.map((e) => numeroDe(e.codigo)));
  let cola: Promise<unknown> = Promise.resolve();

  /** Mismas restricciones que uq_prestamos_* y fk_prestamos_ejemplar. */
  function validarPrestamo(p: Loan, excepto?: string): void {
    const otros = d.prestamos.filter((x) => x.id !== excepto);
    if (!d.ejemplares.some((e) => e.codigo === p.copia && e.isbn === p.isbn)) throw new Error("FK fk_prestamos_ejemplar");
    if (!abierto(p)) return;
    const abiertos = otros.filter(abierto);
    if (abiertos.some((x) => x.copia === p.copia)) throw new ErrorDuplicado("uq_prestamos_copia_abierta");
    if (abiertos.some((x) => x.userId === p.userId && x.isbn === p.isbn)) throw new ErrorDuplicado("uq_prestamos_titulo_abierto");
    if (abiertos.some((x) => x.codigoRetiro === p.codigoRetiro)) throw new ErrorDuplicado("uq_prestamos_retiro_abierto");
  }
  function validarSancion(s: Omit<Penalty, "codigo" | "loanCodigo">, excepto?: string): void {
    const p = d.prestamos.find((x) => x.id === s.loanId);
    if (!p || p.userId !== s.userId || p.isbn !== s.isbn) throw new Error("FK fk_sanciones_prestamo");
    if (d.sanciones.some((x) => x.id !== excepto && x.loanId === s.loanId)) throw new ErrorDuplicado("uq_sanciones_prestamo");
    if ((s.estado === "cobrada") !== (s.fechaCobro !== null)) throw new Error("CHECK ck_sanciones_cobro");
  }
  const reemplazar = <T>(lista: T[], i: number, item: T, que: string) => {
    if (i < 0) throw new ErrorNoExiste(`No existe ${que}`);
    lista[i] = copia(item);
  };

  const conStock = (l: Book): BookWithStock => {
    const vigentes = d.ejemplares.filter((e) => e.isbn === l.isbn && e.estado !== "baja");
    const porSede = Object.fromEntries(sedesConocidas().map((x) => [x.id, 0])) as BookWithStock["porSede"];
    for (const e of vigentes) if (e.estado === "disponible") porSede[e.sede] = (porSede[e.sede] ?? 0) + 1;
    return {
      ...copia(l), totales: vigentes.length, porSede,
      disponibles: vigentes.filter((e) => e.estado === "disponible").length,
      prestados: vigentes.filter((e) => e.estado === "prestado").length,
    };
  };
  const tituloDe = (isbn: string) => d.libros.find((l) => l.isbn === isbn)?.titulo ?? "";
  const coincidePrestamo = (x: Loan, f: Omit<FiltroPrestamos, "estado">) => {
    if (f.userId && x.userId !== f.userId) return false;
    if (f.sede && x.sede !== f.sede) return false;
    const t = f.texto?.trim();
    if (!t) return true;
    return x.id === t || [x.codigo, x.copia, x.codigoRetiro, tituloDe(x.isbn)].some((c) => contiene(c, t))
      || x.isbn.includes(t.replace(/[\s-]/g, "")) || Boolean(f.userIds?.includes(x.userId));
  };
  const coincideSancion = (x: Penalty, f: Omit<FiltroSanciones, "estado">) => {
    if (f.userId && x.userId !== f.userId) return false;
    const t = f.texto?.trim();
    if (!t) return true;
    return x.id === t || [x.codigo, x.loanCodigo, tituloDe(x.isbn)].some((c) => contiene(c, t))
      || x.isbn.includes(t.replace(/[\s-]/g, "")) || Boolean(f.userIds?.includes(x.userId));
  };
  const numero = (codigo: string) => numeroDe(codigo);
  const locks = new Set<string>();
  // Outbox: en memoria no hay espera entre reintentos (los tests controlan el reloj).
  let eventos: { eventId: string; eventType: string; envelope: unknown; intentos: number; publicado: boolean; pausado: boolean }[] = [];

  const repo: Repositorio = {
    async libros() { return copia(d.libros); },
    async buscarLibros(f, p) {
      const t = f.texto?.trim();
      let r = d.libros.map(conStock)
        .filter((l) => f.incluirInactivos || l.activo)
        .filter((l) => !t || contiene(l.titulo, t) || contiene(l.autor, t) || l.isbn.includes(t.replace(/[\s-]/g, "")))
        .filter((l) => !f.categoria || l.categoria === f.categoria)
        .filter((l) => !f.conEjemplaresEn || d.ejemplares.some((e) => e.isbn === l.isbn && e.sede === f.conEjemplaresEn && e.estado !== "baja"));
      if (f.soloStock) r = r.filter((l) => (f.sede ? (l.porSede[f.sede] ?? 0) > 0 : l.disponibles > 0));
      const cmp = {
        titulo: (a: BookWithStock, b: BookWithStock) => a.titulo.localeCompare(b.titulo),
        disponibilidad: (a: BookWithStock, b: BookWithStock) => b.disponibles - a.disponibles,
        recientes: (a: BookWithStock, b: BookWithStock) => b.anio - a.anio,
      }[f.orden ?? "recientes"];
      return paginar(r.sort((a, b) => cmp(a, b) || a.isbn.localeCompare(b.isbn)), p);
    },
    async libroConStock(isbn) {
      const l = d.libros.find((x) => x.isbn === isbn);
      return l && conStock(l);
    },
    async librosPorIsbn(isbns) { return copia(d.libros.filter((l) => isbns.includes(l.isbn))); },
    async categoriasEnUso() { return [...new Set(d.libros.filter((l) => l.activo).map((l) => l.categoria))].sort(); },
    async libro(isbn) { return copia(d.libros.find((l) => l.isbn === isbn)); },
    async crearLibro(l) {
      if (d.libros.some((x) => x.isbn === l.isbn)) throw new ErrorDuplicado("PRIMARY");
      d.libros.push(copia(l));
    },
    async actualizarLibro(l) { reemplazar(d.libros, d.libros.findIndex((x) => x.isbn === l.isbn), l, `el libro ${l.isbn}`); },

    async ejemplares(isbn) { return copia(isbn ? d.ejemplares.filter((c) => c.isbn === isbn) : d.ejemplares); },
    async ejemplar(codigo) { return copia(d.ejemplares.find((c) => c.codigo === codigo)); },
    async tomarEjemplarDisponible(isbn, sede) {
      const libres = d.ejemplares.filter((e) => e.isbn === isbn && e.sede === sede && e.estado === "disponible");
      return copia(libres.sort((a, b) => a.codigo.localeCompare(b.codigo))[0]);
    },
    async crearEjemplares(cs) {
      for (const c of cs) {
        if (d.ejemplares.some((x) => x.codigo === c.codigo) || cs.filter((x) => x.codigo === c.codigo).length > 1) {
          throw new ErrorDuplicado("PRIMARY");
        }
        if (!d.libros.some((l) => l.isbn === c.isbn)) throw new Error("FK fk_ejemplares_libro");
      }
      d.ejemplares.push(...copia(cs));
    },
    async actualizarEjemplar(c) {
      reemplazar(d.ejemplares, d.ejemplares.findIndex((x) => x.codigo === c.codigo), c, `el ejemplar ${c.codigo}`);
    },
    async buscarEjemplares(f, p) {
      const t = f.texto?.trim();
      const r = d.ejemplares
        .map((e) => ({ ...e, titulo: tituloDe(e.isbn), libroActivo: d.libros.find((l) => l.isbn === e.isbn)?.activo ?? false }))
        .filter((e) => !f.sede || e.sede === f.sede)
        .filter((e) => !t || contiene(e.titulo, t) || e.isbn.includes(t) || contiene(e.codigo, t))
        .sort((a, b) => a.titulo.localeCompare(b.titulo) || a.isbn.localeCompare(b.isbn) || a.codigo.localeCompare(b.codigo));
      return paginar(r, p);
    },
    async reservarNumerosEjemplar(cantidad) {
      const desde = numeroEjemplar + 1;
      numeroEjemplar += cantidad;
      return Array.from({ length: cantidad }, (_, i) => desde + i);
    },

    async prestamos() { return copia(d.prestamos); },
    async buscarPrestamos(f, p) {
      const r = d.prestamos.filter((x) => coincidePrestamo(x, f)).filter((x) =>
        f.estado === "activos" ? abierto(x)
        : f.estado === "devueltos" ? !abierto(x)
        : f.estado === "vencidos" ? abierto(x) && x.fechaLimite < f.hoy
        : true);
      r.sort((a, b) => b.fechaPrestamo.localeCompare(a.fechaPrestamo) || numero(b.codigo) - numero(a.codigo));
      return paginar(r, p);
    },
    async contarPrestamos(f) {
      const r = d.prestamos.filter((x) => coincidePrestamo(x, f));
      return {
        todos: r.length, activos: r.filter(abierto).length, devueltos: r.filter((x) => !abierto(x)).length,
        vencidos: r.filter((x) => abierto(x) && x.fechaLimite < f.hoy).length,
      };
    },
    async prestamosVencidosAntesDe(limite) {
      return copia(d.prestamos.filter((x) => abierto(x) && x.fechaLimite < limite)
        .sort((a, b) => a.fechaLimite.localeCompare(b.fechaLimite) || numero(a.codigo) - numero(b.codigo)));
    },
    async contarEjemplares(sede, hoy) {
      const es = d.ejemplares.filter((e) => e.estado !== "baja" && (!sede || e.sede === sede));
      const cuenta = (estado: string) => es.filter((e) => e.estado === estado).length;
      return {
        titulos: d.libros.filter((l) => l.activo && es.some((e) => e.isbn === l.isbn)).length,
        ejemplares: es.length, disponibles: cuenta("disponible"), prestados: cuenta("prestado"),
        mantenimiento: cuenta("mantenimiento"),
        vencidos: d.prestamos.filter((x) => abierto(x) && x.fechaLimite < hoy && (!sede || x.sede === sede)).length,
      };
    },
    async prestamo(id) { return copia(d.prestamos.find((p) => p.id === id)); },
    async prestamoAbierto(userId, isbn) { return copia(d.prestamos.find((p) => p.userId === userId && p.isbn === isbn && abierto(p))); },
    async crearPrestamo(nuevo) {
      const p: Loan = { ...nuevo, codigo: codigoPrestamo(numeroPrestamo) };
      if (d.prestamos.some((x) => x.id === p.id)) throw new ErrorDuplicado("PRIMARY");
      validarPrestamo(p);
      numeroPrestamo++;
      d.prestamos.push(copia(p));
      return copia(p);
    },
    async actualizarPrestamo(p) {
      const i = d.prestamos.findIndex((x) => x.id === p.id);
      if (i >= 0) validarPrestamo({ ...p, codigo: d.prestamos[i].codigo }, p.id);
      reemplazar(d.prestamos, i, { ...p, codigo: d.prestamos[i]?.codigo ?? p.codigo }, `el préstamo ${p.id}`);
    },

    async sanciones() { return copia(d.sanciones); },
    async buscarSanciones(f, p) {
      const r = d.sanciones.filter((x) => coincideSancion(x, f)).filter((x) =>
        f.estado === "pendientes" ? x.estado === "pendiente" : f.estado === "cobradas" ? x.estado === "cobrada" : true);
      return paginar(r.sort((a, b) => numero(b.codigo) - numero(a.codigo)), p);
    },
    async contarSanciones(f) {
      const r = d.sanciones.filter((x) => coincideSancion(x, f));
      const pend = r.filter((x) => x.estado === "pendiente");
      const cob = r.filter((x) => x.estado === "cobrada");
      const suma = (l: Penalty[]) => Math.round(l.reduce((t, x) => t + x.monto * 100, 0)) / 100;
      return { todas: r.length, pendientes: pend.length, cobradas: cob.length, montoPendiente: suma(pend), montoCobrado: suma(cob) };
    },
    async sancionesDePrestamos(ids) { return copia(d.sanciones.filter((x) => ids.includes(x.loanId))); },
    async sancion(id) { return copia(d.sanciones.find((s) => s.id === id)); },
    async sancionDe(loanId) { return copia(d.sanciones.find((s) => s.loanId === loanId)); },
    async sancionesPorCobrar(limite) {
      return copia(d.sanciones.filter((s) => s.estado === "pendiente" && !s.transaccionId)
        .sort((a, b) => numeroDe(a.codigo) - numeroDe(b.codigo)).slice(0, limite));
    },
    async tieneSancionPendiente(userId) { return d.sanciones.some((s) => s.userId === userId && s.estado === "pendiente"); },
    async crearSancion(nueva) {
      if (d.sanciones.some((x) => x.id === nueva.id)) throw new ErrorDuplicado("PRIMARY");
      validarSancion(nueva);
      const loanCodigo = d.prestamos.find((p) => p.id === nueva.loanId)!.codigo;
      const s: Penalty = { ...nueva, codigo: codigoSancion(numeroSancion++), loanCodigo };
      d.sanciones.push(copia(s));
      return copia(s);
    },
    async actualizarSancion(s) {
      const i = d.sanciones.findIndex((x) => x.id === s.id);
      if (i >= 0) validarSancion(s, s.id);
      const actual = d.sanciones[i];
      reemplazar(d.sanciones, i, { ...s, codigo: actual?.codigo ?? s.codigo, loanCodigo: actual?.loanCodigo ?? s.loanCodigo }, `la sanción ${s.id}`);
    },

    async notificaciones(userId) {
      // Orden de alta como desempate (la base usa creada_en): la mas nueva primero.
      const propias = d.notificaciones.map((n, i) => ({ n, i })).filter(({ n }) => n.userId === userId);
      propias.sort((a, b) => b.n.fecha.localeCompare(a.n.fecha) || b.i - a.i);
      return copia(propias.map(({ n }) => n));
    },
    async buscarNotificaciones(userId, tipo, p) {
      const todas = await repo.notificaciones(userId);
      return paginar(todas.filter((n) => (tipo === "sin_leer" ? !n.leida : !tipo || n.tipo === tipo)), p);
    },
    async crearNotificacion(n) {
      if (d.notificaciones.some((x) => x.id === n.id)) throw new ErrorDuplicado("PRIMARY");
      d.notificaciones.push(copia(n));
    },
    async marcarNotificacionesLeidas(userId, ids) {
      let cambiadas = 0;
      for (const n of d.notificaciones) {
        if (n.userId === userId && !n.leida && (!ids || ids.includes(n.id))) {
          n.leida = true;
          cambiadas++;
        }
      }
      return cambiadas;
    },
    async actividad(p) {
      const conIndice = d.actividad.map((a, i) => ({ a, i }));
      conIndice.sort((x, y) => `${y.a.fecha} ${y.a.hora}`.localeCompare(`${x.a.fecha} ${x.a.hora}`) || y.i - x.i);
      const todas = conIndice.map(({ a }) => a);
      return copia(p ? todas.slice(p.desde, p.desde + p.limite) : todas);
    },
    async registrarActividad(a) {
      if (d.actividad.some((x) => x.id === a.id)) throw new ErrorDuplicado("PRIMARY");
      d.actividad.push(copia(a));
    },

    async encolarEvento(e) {
      if (eventos.some((x) => x.eventId === e.eventId)) throw new ErrorDuplicado("PRIMARY");
      eventos.push({ ...copia(e), intentos: 0, publicado: false, pausado: false });
    },
    async eventosPendientes(limite) {
      return copia(eventos.filter((e) => !e.publicado && !e.pausado).slice(0, limite)
        .map(({ eventId, eventType, envelope, intentos }) => ({ eventId, eventType, envelope, intentos })));
    },
    async marcarEventoPublicado(eventId) {
      const e = eventos.find((x) => x.eventId === eventId);
      if (e) e.publicado = true;
    },
    async registrarFalloEvento(eventId, _error, definitivo) {
      const e = eventos.find((x) => x.eventId === eventId);
      if (e) { e.intentos++; e.pausado = definitivo; }
    },
    async tarifas() { return copia(d.tarifas); },
    async guardarTarifa(t) {
      const i = d.tarifas.findIndex((x) => x.vigenteDesde === t.vigenteDesde && x.sede === t.sede);
      if (i >= 0) d.tarifas[i] = copia(t);
      else d.tarifas.push(copia(t));
    },
    async sedes() { return copia(sedes); },
    async guardarSedes(lista) { sedes = copia(lista); },
    async registrarEventoRecibido(eventId) {
      if (recibidos.has(eventId)) return false;
      recibidos.add(eventId);
      return true;
    },
    async usuariosConPrestamos() { return [...new Set(d.prestamos.map((p) => p.userId))]; },
    async ubicaciones() { return copia(d.ubicaciones); },
    async guardarUbicacion(l) {
      const i = d.ubicaciones.findIndex((x) => x.locationId === l.locationId);
      if (i >= 0) d.ubicaciones[i] = copia(l);
      else d.ubicaciones.push(copia(l));
    },

    async conLock(nombre, trabajo) {
      if (locks.has(nombre)) return undefined;
      locks.add(nombre);
      try {
        return await trabajo();
      } finally {
        locks.delete(nombre);
      }
    },
    async ping() {},
    transaccion(trabajo) {
      const turno = cola.then(async () => {
        const respaldo = structuredClone(d);
        const respaldoEventos = structuredClone(eventos);
        // AUTO_INCREMENT no vuelve atras con el rollback: los contadores tampoco.
        try {
          return await trabajo(enTransaccion);
        } catch (e) {
          d = respaldo;
          eventos = respaldoEventos;
          throw e;
        }
      });
      cola = turno.catch(() => undefined);
      return turno;
    },
  };
  // Igual que en MariaDB: una transaccion anidada se rechaza (aca se colgaria esperando la cola).
  const enTransaccion: Repositorio = {
    ...repo,
    transaccion: () => Promise.reject(new Error("No se soportan transacciones anidadas")),
  };
  return repo;
}
