import express, { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  CATEGORIAS, DIAS_PARA_SANCION, DIAS_TOLERANCIA, DIAS_PRESTAMO, DIAS_PROXIMO_A_VENCER, DIAS_RENOVACION, hoyReal, MAX_RENOVACIONES,
  buscarSede, montoContrato, normalizarIsbn, sedesActivas, sedesConocidas, ZONA_HORARIA,
} from "../dominio/reglas.js";
import type { Categoria, EstadoEjemplar, SedeId } from "../dominio/tipos.js";
import * as catalogo from "../servicios/catalogo.js";
import { lectoresPorId, type Contexto } from "../servicios/comun.js";
import * as notificaciones from "../servicios/notificaciones.js";
import * as panel from "../servicios/panel.js";
import * as portadas from "../servicios/portadas.js";
import * as prestamos from "../servicios/prestamos.js";
import * as sanciones from "../servicios/sanciones.js";
import type { DepsApp } from "./app.js";
import {
  activityDto, bookConStockDto, bookDto, copyDto, loanDto, loanSimpleDto, locationDto, notificationDto,
  indicatorsDto, lectorDto, penaltyDto, penaltySimpleDto, receiptDto, siteDto,
} from "./dto.js";
import { permitir, type Usuario } from "./middlewares.js";
import { leerPagina, pagina } from "./paginacion.js";

const requerido = (campo: string) => `Falta ${campo}.`;
const texto = (campo: string, max = 255) =>
  z.string({ error: requerido(campo) }).trim().min(1, requerido(campo)).max(max, `${campo[0].toUpperCase()}${campo.slice(1)} no puede superar ${max} caracteres.`);
const busqueda = z.string().trim().max(100, "La búsqueda no puede superar 100 caracteres.").optional();
/*
 * Las sedes vienen del Backoffice (siteId UUID). Para filtrar alcanza con que la
 * sede exista (aunque este dada de baja: su historial se sigue consultando);
 * para cargar stock o pedir un prestamo tiene que estar activa.
 */
const sede = z.string({ error: "Falta la sede." }).refine((id) => buscarSede(id) !== undefined, { error: "La sede no existe en el Backoffice." });
const sedeActiva = z.string({ error: "Falta la sede." }).refine((id) => buscarSede(id)?.activa === true, { error: "La sede no existe o está dada de baja en el Backoffice." });
const categoria = z.enum(CATEGORIAS as [Categoria, ...Categoria[]], { error: "La categoría no es válida." });
const entero = (campo: string) => z.number({ error: `${campo} debe ser un número.` }).int(`${campo} debe ser un entero.`);

const datosLibro = {
  title: texto("el título"), author: texto("el autor"), publisher: texto("la editorial"),
  year: entero("El año").min(1450, "El año no es válido.").max(new Date().getFullYear() + 1, "El año no puede ser futuro."),
  category: categoria,
  description: z.string({ error: requerido("la descripción") }).trim().max(5000, "La descripción no puede superar 5000 caracteres."),
};
const cantidad = entero("La cantidad").min(1, "La cantidad debe ser mayor a cero.").max(50, "No se pueden ingresar más de 50 ejemplares por vez.");
const altaLibro = z.object({ isbn: texto("el ISBN", 20), ...datosLibro, siteId: sedeActiva, quantity: cantidad });
const edicionLibro = z.object(datosLibro);
const portadaExterna = z.object({ url: z.string({ error: "Falta la URL de la portada." }) }, { error: "Mandá la imagen o un JSON con la URL." });
const cambioActivo = z.object({ active: z.boolean({ error: "active debe ser verdadero o falso." }) });
const altaEjemplares = z.object({ siteId: sedeActiva, quantity: cantidad });
const estadoEjemplar = z.object({
  status: z.enum(["available", "maintenance", "retired"], { error: "El estado debe ser available, maintenance o retired." }),
});
const nuevoPrestamo = z.object({ isbn: texto("el ISBN", 20), siteId: sedeActiva });
const lecturaNotificacion = z.object({ read: z.literal(true, { error: "read debe ser true." }) });

const bool = z.enum(["true", "false"]).optional().transform((v) => v === "true");
const consultaLibros = z.object({
  q: busqueda, siteId: sede.optional(), category: z.string().max(40).optional(),
  inStock: bool, includeInactive: bool, withCopiesAt: sede.optional(),
  sort: z.enum(["recent", "title", "availability"], { error: "sort no es válido." }).optional(),
});
const consultaPrestamos = z.object({
  q: busqueda, siteId: sede.optional(),
  status: z.enum(["active", "overdue", "returned", "all"], { error: "status no es válido." }).optional(),
});
const consultaSanciones = z.object({
  q: busqueda,
  status: z.enum(["all", "paid", "pending"], { error: "status no es válido." }).optional(),
});
const consultaNotificaciones = z.object({
  filter: z.enum(["all", "unread", "dueDates", "penalties"], { error: "filter no es válido." }).optional(),
});

const ESTADO_EJEMPLAR: Record<string, EstadoEjemplar> = { available: "disponible", maintenance: "mantenimiento", retired: "baja" };
const ORDEN = { recent: "recientes", title: "titulo", availability: "disponibilidad" } as const;
const ESTADO_PRESTAMO = { active: "activos", overdue: "vencidos", returned: "devueltos", all: "todos" } as const;
const ESTADO_SANCION = { all: "todas", paid: "cobradas", pending: "pendientes" } as const;
const FILTRO_NOTIF = { all: "todas", unread: "sin_leer", dueDates: "vencimientos", penalties: "sanciones" } as const;

const E = "estudiante" as const;
const B = "bibliotecario" as const;
const id = (req: Request, nombre: string) => String(req.params[nombre]);
const tarifaDto = (t: { base: number; diaria: number }) => ({
  baseAmount: montoContrato(t.base), dailyAmount: montoContrato(t.diaria), graceDays: DIAS_TOLERANCIA, currency: "ARS" as const,
});
/** El ISBN de la ruta se normaliza igual que en el alta: con o sin guiones es el mismo libro. */
const isbnDe = (req: Request) => normalizarIsbn(id(req, "isbn"));

export function crearRutas(deps: DepsApp): Router {
  const r = Router();
  const usuario = (res: Response) => res.locals.usuario as Usuario;
  const ctx = (res: Response): Contexto => ({
    repo: deps.repo, core: deps.core, hoy: (deps.hoy ?? hoyReal)(), correlationId: res.locals.correlationId,
  });
  /** Un estudiante solo ve lo propio. */
  const propio = (res: Response) => (usuario(res).rol === E ? usuario(res).id : undefined);

  /* --- Catalogo --- */
  r.get("/books", async (req, res) => {
    const q = consultaLibros.parse(req.query);
    const p = leerPagina(req.query);
    const libros = await catalogo.listarLibros(deps.repo, {
      q: q.q, sede: q.siteId, categoria: q.category, soloStock: q.inStock,
      incluirInactivos: q.includeInactive, orden: q.sort && ORDEN[q.sort], conEjemplaresEn: q.withCopiesAt,
    }, p);
    res.json(pagina(libros, p, bookConStockDto));
  });
  r.get("/books/:isbn", async (req, res) => {
    res.json(bookConStockDto(await catalogo.obtenerLibro(deps.repo, isbnDe(req))));
  });
  r.post("/books", permitir(B), async (req, res) => {
    const d = altaLibro.parse(req.body);
    const libro = await catalogo.crearLibro(deps.repo, {
      isbn: d.isbn, titulo: d.title, autor: d.author, editorial: d.publisher, anio: d.year,
      categoria: d.category, descripcion: d.description, sede: d.siteId, cantidad: d.quantity,
    }, ctx(res).hoy);
    res.status(201).json(bookConStockDto(await catalogo.obtenerLibro(deps.repo, libro.isbn)));
  });
  r.put("/books/:isbn", permitir(B), async (req, res) => {
    const d = edicionLibro.parse(req.body);
    const libro = await catalogo.editarLibro(deps.repo, isbnDe(req), {
      titulo: d.title, autor: d.author, editorial: d.publisher, anio: d.year, categoria: d.category, descripcion: d.description,
    });
    res.json(bookDto(libro));
  });
  r.patch("/books/:isbn", permitir(B), async (req, res) => {
    const { active } = cambioActivo.parse(req.body);
    res.json(bookDto(await catalogo.activarLibro(deps.repo, isbnDe(req), active)));
  });
  /* --- Portadas --- */
  // Imagen como cuerpo (image/jpeg, png, webp) o JSON { url } para una externa.
  r.put("/books/:isbn/cover", permitir(B),
    express.raw({ type: Object.values(portadas.TIPOS_PORTADA), limit: portadas.MAX_BYTES_PORTADA }),
    async (req, res) => {
      const isbn = isbnDe(req);
      const libro = Buffer.isBuffer(req.body)
        ? await portadas.subirPortada(deps.repo, deps.archivos, isbn, new Uint8Array(req.body))
        : await portadas.usarPortadaExterna(deps.repo, deps.archivos, isbn, portadaExterna.parse(req.body).url);
      res.json(bookDto(libro));
    });
  r.delete("/books/:isbn/cover", permitir(B), async (req, res) => {
    res.json(bookDto(await portadas.quitarPortada(deps.repo, deps.archivos, isbnDe(req))));
  });
  r.get("/covers/:archivo", async (req, res) => {
    const { contenido, tipo } = await portadas.leerPortada(deps.archivos, id(req, "archivo"));
    // El nombre es un UUID nuevo en cada subida: el archivo nunca cambia, se cachea para siempre.
    res.set("cache-control", "private, max-age=31536000, immutable").type(tipo).send(Buffer.from(contenido));
  });

  r.get("/books/:isbn/copies", permitir(B), async (req, res) => {
    res.json((await catalogo.listarEjemplares(deps.repo, isbnDe(req))).map(copyDto));
  });
  r.post("/books/:isbn/copies", permitir(B), async (req, res) => {
    const d = altaEjemplares.parse(req.body);
    const nuevos = await catalogo.agregarEjemplares(deps.repo, isbnDe(req), d.siteId, d.quantity, ctx(res).hoy);
    res.status(201).json(nuevos.map(copyDto));
  });
  r.patch("/books/:isbn/copies/:code", permitir(B), async (req, res) => {
    const { status } = estadoEjemplar.parse(req.body);
    res.json(copyDto(await catalogo.cambiarEstadoEjemplar(deps.repo, isbnDe(req), id(req, "code"), ESTADO_EJEMPLAR[status])));
  });

  /** Ejemplares de todo el catalogo (stock por sede), paginados y agrupables por titulo. */
  r.get("/copies", permitir(B), async (req, res) => {
    const q = z.object({ siteId: sede.optional(), q: busqueda }).parse(req.query);
    const p = leerPagina(req.query);
    const r1 = await deps.repo.buscarEjemplares({ sede: q.siteId, texto: q.q }, p);
    res.json(pagina(r1, p, (e) => ({ ...copyDto(e), book: { isbn: e.isbn, title: e.titulo, active: e.libroActivo } })));
  });

  /* --- Referencias --- */
  /** Reglas vigentes y la fecha de hoy en Buenos Aires: la UI no las copia ni calcula "hoy" por su cuenta. */
  /**
   * La persona que inició sesión: id y rol salen del token (o del Gateway); nombre, DNI, legajo y
   * sede, del Backoffice (el CORE real no los da). Si el Backoffice no responde, vuelve lo mínimo.
   */
  r.get("/me", async (_req, res) => {
    const u = usuario(res);
    const lector = (await lectoresPorId(ctx(res), [u.id]))(u.id);
    const conocido = lector.nombre !== "Estudiante no disponible";
    res.json(lectorDto({
      ...lector,
      rol: u.rol,
      etiqueta: u.rol === "bibliotecario" ? "Bibliotecaria" : "Estudiante",
      ...(conocido ? {} : { nombre: "Usuario de UADEnet", iniciales: "U" }),
    }));
  });

  r.get("/rules", async (_req, res) => {
    res.json({
      today: ctx(res).hoy, timeZone: ZONA_HORARIA,
      loanDays: DIAS_PRESTAMO, renewalDays: DIAS_RENOVACION, maxRenewals: MAX_RENOVACIONES,
      penaltyAfterDaysLate: DIAS_PARA_SANCION, dueSoonDays: DIAS_PROXIMO_A_VENCER,
      lateFee: tarifaDto(await sanciones.tarifaVigente(deps.repo, ctx(res).hoy)),
    });
  });
  // ?all=true: todas las categorias validas (formulario de alta); si no, las que tienen titulos activos.
  r.get("/categories", async (req, res) => { res.json(await catalogo.categorias(deps.repo, req.query.all === "true")); });
  // Sedes activas del Backoffice (copia local, se refresca cada pocos minutos). ?all=true incluye las dadas de baja.
  r.get("/sites", (req, res) => { res.json((req.query.all === "true" ? sedesConocidas() : sedesActivas()).map(siteDto)); });
  r.get("/locations", async (_req, res) => { res.json((await deps.repo.ubicaciones()).map(locationDto)); });
  /** Tarifa de la multa que rige hoy (en una sede, si se indica): multa = base + diaria x (dias de atraso - 7). */
  r.get("/rates/late-fee", async (req, res) => {
    const { siteId } = z.object({ siteId: sede.optional() }).parse(req.query);
    res.json(tarifaDto(await sanciones.tarifaVigente(deps.repo, ctx(res).hoy, siteId)));
  });

  /* --- Prestamos --- */
  r.get("/loans", async (req, res) => {
    const q = consultaPrestamos.parse(req.query);
    const p = leerPagina(req.query);
    const lista = await prestamos.listarPrestamos(ctx(res), {
      q: q.q, sede: q.siteId, estado: q.status && ESTADO_PRESTAMO[q.status], userId: propio(res),
    }, p);
    res.json(pagina(lista, p, loanDto));
  });
  /** Cantidades por estado para la misma busqueda (pestanas, badges). Va antes de /loans/:id. */
  r.get("/loans/stats", async (req, res) => {
    const q = consultaPrestamos.omit({ status: true }).parse(req.query);
    const c = await prestamos.contarPrestamos(ctx(res), { q: q.q, sede: q.siteId, userId: propio(res) });
    res.json({ active: c.activos, overdue: c.vencidos, returned: c.devueltos, all: c.todos });
  });
  r.get("/loans/:id", async (req, res) => {
    res.json(loanDto(await prestamos.obtenerPrestamo(ctx(res), id(req, "id"), propio(res))));
  });
  r.post("/loans", permitir(E), async (req, res) => {
    const d = nuevoPrestamo.parse(req.body);
    res.status(201).json(loanSimpleDto(await prestamos.solicitarPrestamo(ctx(res), d.isbn, d.siteId as SedeId, usuario(res).id)));
  });
  r.post("/loans/:id/renew", permitir(E), async (req, res) => {
    res.json(loanSimpleDto(await prestamos.renovarPrestamo(ctx(res), id(req, "id"), usuario(res).id)));
  });
  r.post("/loans/:id/return", permitir(B), async (req, res) => {
    const { prestamo, sancion } = await prestamos.devolverPrestamo(ctx(res), id(req, "id"));
    res.json({ loan: loanSimpleDto(prestamo), penalty: sancion ? penaltySimpleDto(sancion) : null });
  });

  /* --- Sanciones --- */
  r.get("/penalties", async (req, res) => {
    const q = consultaSanciones.parse(req.query);
    const p = leerPagina(req.query);
    const lista = await sanciones.listarSanciones(ctx(res), { q: q.q, estado: q.status && ESTADO_SANCION[q.status], userId: propio(res) }, p);
    res.json(pagina(lista, p, penaltyDto));
  });
  r.get("/penalties/stats", async (req, res) => {
    const q = consultaSanciones.omit({ status: true }).parse(req.query);
    const c = await sanciones.contarSanciones(ctx(res), { q: q.q, userId: propio(res) });
    res.json({
      all: c.todas, pending: c.pendientes, paid: c.cobradas,
      pendingAmount: montoContrato(c.montoPendiente), paidAmount: montoContrato(c.montoCobrado), currency: "ARS",
    });
  });
  r.get("/penalties/:id", async (req, res) => {
    res.json(penaltyDto(await sanciones.obtenerSancion(ctx(res), id(req, "id"), propio(res))));
  });
  r.post("/penalties/:id/payments", permitir(E), async (req, res) => {
    res.status(201).json(receiptDto(await sanciones.pagarSancion(ctx(res), id(req, "id"), usuario(res).id)));
  });

  /* --- Notificaciones (del estudiante) --- */
  r.get("/notifications", permitir(E), async (req, res) => {
    const { filter = "all" } = consultaNotificaciones.parse(req.query);
    const p = leerPagina(req.query);
    res.json(pagina(await notificaciones.listarNotificaciones(deps.repo, usuario(res).id, FILTRO_NOTIF[filter], p), p, notificationDto));
  });
  r.get("/notifications/unread-count", permitir(E), async (_req, res) => {
    const r1 = await notificaciones.listarNotificaciones(deps.repo, usuario(res).id, "sin_leer", { desde: 0, limite: 100 });
    res.json({ count: r1.items.length + (r1.hayMas ? 1 : 0), more: r1.hayMas });
  });
  r.post("/notifications/read-all", permitir(E), async (_req, res) => {
    await notificaciones.marcarTodasLeidas(deps.repo, usuario(res).id);
    res.status(204).end();
  });
  r.patch("/notifications/:id", permitir(E), async (req, res) => {
    lecturaNotificacion.parse(req.body);
    res.json(notificationDto(await notificaciones.marcarLeida(deps.repo, usuario(res).id, id(req, "id"))));
  });

  /* --- Panel --- */
  r.get("/indicators", permitir(B), async (req, res) => {
    const { siteId } = z.object({ siteId: sede.optional() }).parse(req.query);
    res.json(indicatorsDto(await panel.indicadores(deps.repo, siteId ?? "todas", ctx(res).hoy)));
  });
  r.get("/activities", permitir(B), async (req, res) => {
    const { limit = 20 } = z.object({ limit: z.coerce.number().int().min(1).max(100).optional() }).parse(req.query);
    res.json((await panel.actividadReciente(deps.repo, limit)).map(activityDto));
  });

  return r;
}
