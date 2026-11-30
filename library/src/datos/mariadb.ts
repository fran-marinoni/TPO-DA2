import type * as mariadb from "mariadb";
import { sedesConocidas } from "../dominio/reglas.js";
import type { Activity, Book, BookWithStock, Copy, FechaISO, Loan, Location, Notification, Penalty, Tarifa } from "../dominio/tipos.js";
import {
  codigoPrestamo, codigoSancion, ErrorDuplicado, ErrorNoExiste,
  type FiltroPrestamos, type FiltroSanciones, type NuevaSancion, type NuevoPrestamo, type Pagina, type Repositorio, type Resultado,
} from "./repositorio.js";
import { readFile } from "node:fs/promises";
import type { AlmacenArchivos } from "./archivos.js";
import { archivoPortadaDemo, PORTADAS_DEMO, sembrar } from "./seed.js";

/** Lo comun a pool y conexion: cada repositorio lee y escribe por el que tiene atado. */
type Db = Pick<mariadb.Connection, "query">;
type Fila = Record<string, any>;

/** Consulta con fechas como string "YYYY-MM-DD": sin corrimientos por zona horaria. */
async function q(db: Db, sql: string, valores: unknown[] = []): Promise<any> {
  try {
    return await db.query({ sql, dateStrings: true }, valores);
  } catch (e) {
    throw traducir(e);
  }
}

/** ER_DUP_ENTRY -> ErrorDuplicado con el nombre del indice (MySQL lo prefija con la tabla). */
function traducir(e: unknown): unknown {
  const err = e as { errno?: number; message?: string };
  if (err.errno !== 1062) return e;
  const clave = /for key '([^']+)'/.exec(err.message ?? "")?.[1] ?? "desconocida";
  return new ErrorDuplicado(clave.split(".").pop()!);
}

const sinFilas = (r: { affectedRows: number }, que: string) => {
  if (r.affectedRows === 0) throw new ErrorNoExiste(`No existe ${que}`);
};
const FOR_UPDATE = (b?: { bloquear?: boolean }) => (b?.bloquear ? " FOR UPDATE" : "");

/* --- Filas <-> dominio. El connector devuelve BOOLEAN como 0/1 y DECIMAL como string. --- */

const libroDe = (f: Fila): Book => ({
  isbn: f.isbn, titulo: f.titulo, autor: f.autor, editorial: f.editorial, anio: Number(f.anio),
  categoria: f.categoria, descripcion: f.descripcion, activo: Boolean(f.activo), portadaUrl: f.portada_url ?? null,
});
const ejemplarDe = (f: Fila): Copy => ({ codigo: f.codigo, isbn: f.isbn, sede: f.sede, estado: f.estado });
const prestamoDe = (f: Fila): Loan => ({
  id: f.id, codigo: codigoPrestamo(Number(f.numero)), isbn: f.isbn, copia: f.copia, userId: f.user_id, sede: f.sede,
  fechaPrestamo: f.fecha_prestamo, fechaLimite: f.fecha_limite, fechaDevolucion: f.fecha_devolucion ?? null,
  renovaciones: Number(f.renovaciones), codigoRetiro: f.codigo_retiro,
});
const sancionDe = (f: Fila): Penalty => ({
  id: f.id, codigo: codigoSancion(Number(f.numero)), loanId: f.loan_id, loanCodigo: codigoPrestamo(Number(f.prestamo_numero)),
  userId: f.user_id, isbn: f.isbn, monto: Number(f.monto), diasAtraso: Number(f.dias_atraso),
  fechaLimiteOriginal: f.fecha_limite_original, fechaDeteccion: f.fecha_deteccion, fechaCobro: f.fecha_cobro ?? null,
  estado: f.estado, transaccionId: f.transaction_id ?? null,
});
const notificacionDe = (f: Fila): Notification => ({
  id: f.id, userId: f.user_id, tipo: f.tipo, titulo: f.titulo, cuerpo: f.cuerpo, fecha: f.fecha, leida: Boolean(f.leida),
});
const actividadDe = (f: Fila): Activity => {
  const fh = f.fecha_hora as string; // "YYYY-MM-DD HH:MM:SS" (dateStrings)
  return { id: f.id, tipo: f.tipo, texto: f.texto, fecha: fh.slice(0, 10), hora: fh.slice(11, 16) };
};
const tarifaDe = (f: Fila): Tarifa => ({
  base: Number(f.base), diaria: Number(f.diaria), sede: f.sede ?? null, vigenteDesde: f.vigente_desde,
});
const ubicacionDe = (f: Fila): Location => ({
  locationId: f.location_id, siteId: f.site_id, name: f.name, capacity: Number(f.capacity), status: f.status,
});

// Las columnas generadas (copia_abierta, ...) no se listan: las calcula la base.
const COLS_PRESTAMO = "p.id, p.numero, p.isbn, p.copia, p.user_id, p.sede, p.fecha_prestamo, p.fecha_limite, p.fecha_devolucion, p.renovaciones, p.codigo_retiro";
const SELECT_SANCION = "SELECT s.*, p.numero AS prestamo_numero FROM sanciones s JOIN prestamos p ON p.id = s.loan_id";

const valoresLibro = (l: Book) => [l.titulo, l.autor, l.editorial, l.anio, l.categoria, l.descripcion, l.activo, l.portadaUrl];
const valoresPrestamo = (p: NuevoPrestamo) => [
  p.isbn, p.copia, p.userId, p.sede, p.fechaPrestamo, p.fechaLimite, p.fechaDevolucion, p.renovaciones, p.codigoRetiro,
];
const valoresSancion = (s: NuevaSancion) => [
  s.loanId, s.userId, s.isbn, s.monto, s.diasAtraso, s.fechaLimiteOriginal, s.fechaDeteccion, s.fechaCobro, s.estado, s.transaccionId ?? null,
];

/** "%texto%" para LIKE, con los comodines del usuario escapados. */
const like = (t: string) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** Placeholders "?, ?, ?" para un IN. */
const marcas = (n: number) => Array.from({ length: n }, () => "?").join(", ");
/** Pide una fila de mas para saber si hay otra pagina. */
const LIMIT = (p: Pagina) => ` LIMIT ${Math.max(0, Math.floor(p.limite)) + 1} OFFSET ${Math.max(0, Math.floor(p.desde))}`;
function pagina<T>(filas: T[], p: Pagina): Resultado<T> {
  return { items: filas.slice(0, p.limite), hayMas: filas.length > p.limite };
}

/** Condiciones comunes de la busqueda de prestamos (alias p = prestamos, l = libros). */
function condicionesPrestamo(f: Omit<FiltroPrestamos, "estado">): { where: string[]; valores: unknown[] } {
  const where: string[] = [];
  const valores: unknown[] = [];
  if (f.userId) { where.push("p.user_id = ?"); valores.push(f.userId); }
  if (f.sede) { where.push("p.sede = ?"); valores.push(f.sede); }
  const t = f.texto?.trim();
  if (t) {
    const alternativas = ["p.id = ?", "CONCAT('PRE-', p.numero) LIKE ?", "p.isbn LIKE ?", "p.copia LIKE ?", "p.codigo_retiro LIKE ?", "l.titulo LIKE ?"];
    valores.push(t, like(t), like(t.replace(/[\s-]/g, "")), like(t), like(t), like(t));
    if (f.userIds?.length) { alternativas.push(`p.user_id IN (${marcas(f.userIds.length)})`); valores.push(...f.userIds); }
    where.push(`(${alternativas.join(" OR ")})`);
  }
  return { where, valores };
}

function condicionesSancion(f: Omit<FiltroSanciones, "estado">): { where: string[]; valores: unknown[] } {
  const where: string[] = [];
  const valores: unknown[] = [];
  if (f.userId) { where.push("s.user_id = ?"); valores.push(f.userId); }
  const t = f.texto?.trim();
  if (t) {
    const alternativas = ["s.id = ?", "CONCAT('SAN-', LPAD(s.numero, 5, '0')) LIKE ?", "CONCAT('PRE-', p.numero) LIKE ?", "s.isbn LIKE ?", "l.titulo LIKE ?"];
    valores.push(t, like(t), like(t), like(t.replace(/[\s-]/g, "")), like(t));
    if (f.userIds?.length) { alternativas.push(`s.user_id IN (${marcas(f.userIds.length)})`); valores.push(...f.userIds); }
    where.push(`(${alternativas.join(" OR ")})`);
  }
  return { where, valores };
}
const WHERE = (c: string[]) => (c.length ? ` WHERE ${c.join(" AND ")}` : "");

/** Agrega porSede (disponibles por sede) a libros que ya traen sus totales. */
async function conPorSede(db: Db, filas: Fila[]): Promise<BookWithStock[]> {
  const isbns = filas.map((f) => f.isbn as string);
  const porSede = new Map<string, Record<string, number>>();
  if (isbns.length) {
    const conteo = await q(db,
      `SELECT isbn, sede, COUNT(*) AS n FROM ejemplares WHERE estado = 'disponible' AND isbn IN (${marcas(isbns.length)}) GROUP BY isbn, sede`,
      isbns);
    for (const c of conteo as Fila[]) {
      const r = porSede.get(c.isbn) ?? {};
      r[c.sede] = Number(c.n);
      porSede.set(c.isbn, r);
    }
  }
  const vacias = Object.fromEntries(sedesConocidas().map((x) => [x.id, 0]));
  return filas.map((f) => ({
    ...libroDe(f), totales: Number(f.totales), disponibles: Number(f.disponibles), prestados: Number(f.prestados),
    porSede: { ...vacias, ...porSede.get(f.isbn) } as BookWithStock["porSede"],
  }));
}
const SELECT_LIBRO_STOCK = `SELECT l.*,
    COALESCE(SUM(e.estado <> 'baja'), 0) AS totales,
    COALESCE(SUM(e.estado = 'disponible'), 0) AS disponibles,
    COALESCE(SUM(e.estado = 'prestado'), 0) AS prestados
  FROM libros l LEFT JOIN ejemplares e ON e.isbn = l.isbn`;

/** Repositorio atado a `db` (pool o la conexion de una transaccion). */
function repoSobre(db: Db, pool: mariadb.Pool | null): Repositorio {
  const uno = async <T>(filas: Promise<Fila[]>, de: (f: Fila) => T): Promise<T | undefined> => {
    const [f] = await filas;
    return f ? de(f) : undefined;
  };
  const prestamoPorId = (id: string, sufijo = "") => uno(q(db, `SELECT ${COLS_PRESTAMO} FROM prestamos p WHERE p.id = ?${sufijo}`, [id]), prestamoDe);
  const sancionPor = (where: string, valor: string, sufijo = "") => uno(q(db, `${SELECT_SANCION} WHERE ${where}${sufijo}`, [valor]), sancionDe);

  const repo: Repositorio = {
    libros: async () => (await q(db, "SELECT * FROM libros")).map(libroDe),
    async buscarLibros(f, p) {
      const where: string[] = [];
      const valores: unknown[] = [];
      if (!f.incluirInactivos) where.push("l.activo = TRUE");
      const t = f.texto?.trim();
      if (t) {
        where.push("(l.titulo LIKE ? OR l.autor LIKE ? OR l.isbn LIKE ?)");
        valores.push(like(t), like(t), like(t.replace(/[\s-]/g, "")));
      }
      if (f.categoria) { where.push("l.categoria = ?"); valores.push(f.categoria); }
      if (f.conEjemplaresEn) {
        where.push("EXISTS (SELECT 1 FROM ejemplares x WHERE x.isbn = l.isbn AND x.sede = ? AND x.estado <> 'baja')");
        valores.push(f.conEjemplaresEn);
      }
      let having = "";
      if (f.soloStock) {
        having = f.sede ? " HAVING SUM(e.estado = 'disponible' AND e.sede = ?) > 0" : " HAVING disponibles > 0";
        if (f.sede) valores.push(f.sede);
      }
      const orden = { titulo: "l.titulo ASC", disponibilidad: "disponibles DESC", recientes: "l.anio DESC" }[f.orden ?? "recientes"];
      const filas = await q(db, `${SELECT_LIBRO_STOCK}${WHERE(where)} GROUP BY l.isbn${having} ORDER BY ${orden}, l.isbn${LIMIT(p)}`, valores);
      return pagina(await conPorSede(db, filas), p);
    },
    async libroConStock(isbn) {
      return (await conPorSede(db, await q(db, `${SELECT_LIBRO_STOCK} WHERE l.isbn = ? GROUP BY l.isbn`, [isbn])))[0];
    },
    librosPorIsbn: async (isbns) =>
      isbns.length ? (await q(db, `SELECT * FROM libros WHERE isbn IN (${marcas(isbns.length)})`, isbns)).map(libroDe) : [],
    categoriasEnUso: async () =>
      (await q(db, "SELECT DISTINCT categoria FROM libros WHERE activo = TRUE ORDER BY categoria")).map((f: Fila) => f.categoria),
    libro: (isbn, o) => uno(q(db, `SELECT * FROM libros WHERE isbn = ?${FOR_UPDATE(o)}`, [isbn]), libroDe),
    async crearLibro(l) {
      await q(db,
        "INSERT INTO libros (titulo, autor, editorial, anio, categoria, descripcion, activo, portada_url, isbn) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [...valoresLibro(l), l.isbn]);
    },
    async actualizarLibro(l) {
      sinFilas(await q(db,
        "UPDATE libros SET titulo = ?, autor = ?, editorial = ?, anio = ?, categoria = ?, descripcion = ?, activo = ?, portada_url = ? WHERE isbn = ?",
        [...valoresLibro(l), l.isbn]), `el libro ${l.isbn}`);
    },

    ejemplares: async (isbn) =>
      (isbn ? await q(db, "SELECT * FROM ejemplares WHERE isbn = ?", [isbn]) : await q(db, "SELECT * FROM ejemplares")).map(ejemplarDe),
    ejemplar: (codigo, o) => uno(q(db, `SELECT * FROM ejemplares WHERE codigo = ?${FOR_UPDATE(o)}`, [codigo]), ejemplarDe),
    tomarEjemplarDisponible: (isbn, sede) =>
      uno(q(db,
        "SELECT * FROM ejemplares WHERE isbn = ? AND sede = ? AND estado = 'disponible' ORDER BY codigo LIMIT 1 FOR UPDATE SKIP LOCKED",
        [isbn, sede]), ejemplarDe),
    async crearEjemplares(cs) {
      if (cs.length === 0) return;
      await q(db, `INSERT INTO ejemplares (codigo, isbn, sede, estado) VALUES ${cs.map(() => "(?, ?, ?, ?)").join(", ")}`,
        cs.flatMap((c) => [c.codigo, c.isbn, c.sede, c.estado]));
    },
    async actualizarEjemplar(c) {
      sinFilas(await q(db, "UPDATE ejemplares SET isbn = ?, sede = ?, estado = ? WHERE codigo = ?", [c.isbn, c.sede, c.estado, c.codigo]),
        `el ejemplar ${c.codigo}`);
    },
    async buscarEjemplares(f, p) {
      const where: string[] = [];
      const valores: unknown[] = [];
      if (f.sede) { where.push("e.sede = ?"); valores.push(f.sede); }
      const t = f.texto?.trim();
      if (t) { where.push("(l.titulo LIKE ? OR l.isbn LIKE ? OR e.codigo LIKE ?)"); valores.push(like(t), like(t), like(t)); }
      const filas = await q(db,
        `SELECT e.*, l.titulo, l.activo AS libro_activo FROM ejemplares e JOIN libros l ON l.isbn = e.isbn${WHERE(where)} ORDER BY l.titulo, e.isbn, e.codigo${LIMIT(p)}`,
        valores);
      return pagina(filas.map((f2: Fila) => ({ ...ejemplarDe(f2), titulo: f2.titulo, libroActivo: Boolean(f2.libro_activo) })), p);
    },
    async reservarNumerosEjemplar(cantidad) {
      // LAST_INSERT_ID(expr) deja el nuevo valor en insertId: lee y suma en un paso atomico.
      const r = await q(db, "UPDATE secuencias SET valor = LAST_INSERT_ID(valor + ?) WHERE nombre = 'ejemplar'", [cantidad]);
      sinFilas(r, "la secuencia de ejemplares (¿faltan las migraciones?)");
      const ultimo = Number(r.insertId);
      return Array.from({ length: cantidad }, (_, i) => ultimo - cantidad + 1 + i);
    },

    prestamos: async () => (await q(db, `SELECT ${COLS_PRESTAMO} FROM prestamos p`)).map(prestamoDe),
    async buscarPrestamos(f, p) {
      const { where, valores } = condicionesPrestamo(f);
      if (f.estado === "activos") where.push("p.fecha_devolucion IS NULL");
      else if (f.estado === "devueltos") where.push("p.fecha_devolucion IS NOT NULL");
      else if (f.estado === "vencidos") { where.push("p.fecha_devolucion IS NULL AND p.fecha_limite < ?"); valores.push(f.hoy); }
      const filas = await q(db,
        `SELECT ${COLS_PRESTAMO} FROM prestamos p JOIN libros l ON l.isbn = p.isbn${WHERE(where)}
         ORDER BY p.fecha_prestamo DESC, p.numero DESC${LIMIT(p)}`, valores);
      return pagina(filas.map(prestamoDe), p);
    },
    async contarPrestamos(f) {
      const { where, valores } = condicionesPrestamo(f);
      const [c] = await q(db,
        `SELECT COUNT(*) AS todos, COALESCE(SUM(p.fecha_devolucion IS NULL), 0) AS activos,
           COALESCE(SUM(p.fecha_devolucion IS NULL AND p.fecha_limite < ?), 0) AS vencidos,
           COALESCE(SUM(p.fecha_devolucion IS NOT NULL), 0) AS devueltos
         FROM prestamos p JOIN libros l ON l.isbn = p.isbn${WHERE(where)}`, [f.hoy, ...valores]);
      return { todos: Number(c.todos), activos: Number(c.activos), vencidos: Number(c.vencidos), devueltos: Number(c.devueltos) };
    },
    prestamosVencidosAntesDe: async (limite) =>
      (await q(db, `SELECT ${COLS_PRESTAMO} FROM prestamos p WHERE p.fecha_devolucion IS NULL AND p.fecha_limite < ? ORDER BY p.fecha_limite, p.numero`,
        [limite])).map(prestamoDe),
    async contarEjemplares(sede, hoy) {
      const filtroSede = sede ? " AND e.sede = ?" : "";
      const [c] = await q(db,
        `SELECT COUNT(DISTINCT CASE WHEN l.activo THEN e.isbn END) AS titulos, COUNT(*) AS ejemplares,
           COALESCE(SUM(e.estado = 'disponible'), 0) AS disponibles, COALESCE(SUM(e.estado = 'prestado'), 0) AS prestados,
           COALESCE(SUM(e.estado = 'mantenimiento'), 0) AS mantenimiento
         FROM ejemplares e JOIN libros l ON l.isbn = e.isbn WHERE e.estado <> 'baja'${filtroSede}`, sede ? [sede] : []);
      const [v] = await q(db,
        `SELECT COUNT(*) AS n FROM prestamos WHERE fecha_devolucion IS NULL AND fecha_limite < ?${sede ? " AND sede = ?" : ""}`,
        sede ? [hoy, sede] : [hoy]);
      return {
        titulos: Number(c.titulos), ejemplares: Number(c.ejemplares), disponibles: Number(c.disponibles), prestados: Number(c.prestados),
        mantenimiento: Number(c.mantenimiento), vencidos: Number(v.n),
      };
    },
    prestamo: (id, o) => prestamoPorId(id, FOR_UPDATE(o)),
    prestamoAbierto: (userId, isbn) =>
      uno(q(db, `SELECT ${COLS_PRESTAMO} FROM prestamos p WHERE p.user_id = ? AND p.isbn = ? AND p.fecha_devolucion IS NULL`, [userId, isbn]),
        prestamoDe),
    async crearPrestamo(p) {
      const r = await q(db,
        `INSERT INTO prestamos (isbn, copia, user_id, sede, fecha_prestamo, fecha_limite, fecha_devolucion, renovaciones,
          codigo_retiro, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...valoresPrestamo(p), p.id]);
      return { ...p, codigo: codigoPrestamo(Number(r.insertId)) };
    },
    async actualizarPrestamo(p) {
      sinFilas(await q(db,
        `UPDATE prestamos SET isbn = ?, copia = ?, user_id = ?, sede = ?, fecha_prestamo = ?, fecha_limite = ?, fecha_devolucion = ?,
          renovaciones = ?, codigo_retiro = ? WHERE id = ?`,
        [...valoresPrestamo(p), p.id]), `el préstamo ${p.id}`);
    },

    sanciones: async () => (await q(db, SELECT_SANCION)).map(sancionDe),
    async buscarSanciones(f, p) {
      const { where, valores } = condicionesSancion(f);
      if (f.estado === "pendientes") where.push("s.estado = 'pendiente'");
      else if (f.estado === "cobradas") where.push("s.estado = 'cobrada'");
      const filas = await q(db, `${SELECT_SANCION} JOIN libros l ON l.isbn = s.isbn${WHERE(where)} ORDER BY s.numero DESC${LIMIT(p)}`, valores);
      return pagina(filas.map(sancionDe), p);
    },
    async contarSanciones(f) {
      const { where, valores } = condicionesSancion(f);
      const [c] = await q(db,
        `SELECT COUNT(*) AS todas, COALESCE(SUM(s.estado = 'pendiente'), 0) AS pendientes, COALESCE(SUM(s.estado = 'cobrada'), 0) AS cobradas,
           COALESCE(SUM(IF(s.estado = 'pendiente', s.monto, 0)), 0) AS montoPendiente, COALESCE(SUM(IF(s.estado = 'cobrada', s.monto, 0)), 0) AS montoCobrado
         FROM sanciones s JOIN prestamos p ON p.id = s.loan_id JOIN libros l ON l.isbn = s.isbn${WHERE(where)}`, valores);
      return {
        todas: Number(c.todas), pendientes: Number(c.pendientes), cobradas: Number(c.cobradas),
        montoPendiente: Number(c.montoPendiente), montoCobrado: Number(c.montoCobrado),
      };
    },
    sancionesDePrestamos: async (ids) =>
      ids.length ? (await q(db, `${SELECT_SANCION} WHERE s.loan_id IN (${marcas(ids.length)})`, ids)).map(sancionDe) : [],
    // FOR UPDATE bloquea tambien la fila del prestamo (JOIN): MariaDB no soporta "FOR UPDATE OF".
    sancion: (id, o) => sancionPor("s.id = ?", id, FOR_UPDATE(o)),
    sancionDe: (loanId) => sancionPor("s.loan_id = ?", loanId),
    sancionesPorCobrar: async (limite) =>
      (await q(db, `${SELECT_SANCION} WHERE s.estado = 'pendiente' AND s.transaction_id IS NULL ORDER BY s.numero LIMIT ${Math.floor(limite)}`))
        .map(sancionDe),
    async tieneSancionPendiente(userId) {
      const [f] = await q(db, "SELECT 1 FROM sanciones WHERE user_id = ? AND estado = 'pendiente' LIMIT 1", [userId]);
      return Boolean(f);
    },
    async crearSancion(s) {
      const r = await q(db,
        `INSERT INTO sanciones (loan_id, user_id, isbn, monto, dias_atraso, fecha_limite_original, fecha_deteccion, fecha_cobro,
          estado, transaction_id, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...valoresSancion(s), s.id]);
      const [{ numero }] = await q(db, "SELECT numero FROM prestamos WHERE id = ?", [s.loanId]);
      return { ...s, codigo: codigoSancion(Number(r.insertId)), loanCodigo: codigoPrestamo(Number(numero)) };
    },
    async actualizarSancion(s) {
      sinFilas(await q(db,
        `UPDATE sanciones SET loan_id = ?, user_id = ?, isbn = ?, monto = ?, dias_atraso = ?, fecha_limite_original = ?,
          fecha_deteccion = ?, fecha_cobro = ?, estado = ?, transaction_id = ? WHERE id = ?`,
        [...valoresSancion(s), s.id]), `la sanción ${s.id}`);
    },

    notificaciones: async (userId) =>
      (await q(db, "SELECT * FROM notificaciones WHERE user_id = ? ORDER BY fecha DESC, creada_en DESC, id DESC", [userId]))
        .map(notificacionDe),
    async buscarNotificaciones(userId, tipo, p) {
      const extra = tipo === "sin_leer" ? " AND leida = FALSE" : tipo ? " AND tipo = ?" : "";
      const filas = await q(db,
        `SELECT * FROM notificaciones WHERE user_id = ?${extra} ORDER BY fecha DESC, creada_en DESC, id DESC${LIMIT(p)}`,
        tipo && tipo !== "sin_leer" ? [userId, tipo] : [userId]);
      return pagina(filas.map(notificacionDe), p);
    },
    async crearNotificacion(n) {
      await q(db, "INSERT INTO notificaciones (id, user_id, tipo, titulo, cuerpo, fecha, leida) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [n.id, n.userId, n.tipo, n.titulo, n.cuerpo, n.fecha, n.leida]);
    },
    async marcarNotificacionesLeidas(userId, ids) {
      if (ids && ids.length === 0) return 0;
      const r = ids
        ? await q(db, `UPDATE notificaciones SET leida = TRUE WHERE user_id = ? AND leida = FALSE AND id IN (${ids.map(() => "?").join(", ")})`,
          [userId, ...ids])
        : await q(db, "UPDATE notificaciones SET leida = TRUE WHERE user_id = ? AND leida = FALSE", [userId]);
      return Number(r.affectedRows);
    },
    actividad: async (p) =>
      (await q(db, `SELECT * FROM actividad ORDER BY fecha_hora DESC, creada_en DESC, id DESC${p ? ` LIMIT ${Math.floor(p.limite)} OFFSET ${Math.floor(p.desde)}` : ""}`))
        .map(actividadDe),
    async registrarActividad(a) {
      await q(db, "INSERT INTO actividad (id, tipo, texto, fecha_hora) VALUES (?, ?, ?, ?)", [a.id, a.tipo, a.texto, `${a.fecha} ${a.hora}:00`]);
    },

    async encolarEvento(e) {
      await q(db, "INSERT INTO eventos_salientes (event_id, event_type, envelope) VALUES (?, ?, ?)", [e.eventId, e.eventType, JSON.stringify(e.envelope)]);
    },
    eventosPendientes: async (limite) =>
      ((await q(db,
        `SELECT * FROM eventos_salientes WHERE publicado_en IS NULL AND proximo_intento <= CURRENT_TIMESTAMP(3)
         ORDER BY creado_en LIMIT ${Math.floor(limite)}`)) as Fila[])
        .map((f) => ({ eventId: f.event_id, eventType: f.event_type, envelope: JSON.parse(f.envelope), intentos: Number(f.intentos) })),
    async marcarEventoPublicado(eventId) {
      await q(db, "UPDATE eventos_salientes SET publicado_en = CURRENT_TIMESTAMP(3), ultimo_error = NULL WHERE event_id = ?", [eventId]);
    },
    async registrarFalloEvento(eventId, error, definitivo) {
      // Espera 30 s, 1 min, 2 min... hasta 1 h. Un rechazo definitivo (4xx) se aparca 10 anos: queda para revisar a mano.
      await q(db,
        `UPDATE eventos_salientes SET intentos = intentos + 1, ultimo_error = ?,
           proximo_intento = TIMESTAMPADD(SECOND, IF(?, 315360000, LEAST(3600, 30 * POW(2, intentos))), CURRENT_TIMESTAMP(3))
         WHERE event_id = ?`, [error.slice(0, 500), definitivo, eventId]);
    },
    tarifas: async () => (await q(db, "SELECT sede, vigente_desde, base, diaria FROM tarifas_multa")).map(tarifaDe),
    async guardarTarifa(t) {
      await q(db,
        `INSERT INTO tarifas_multa (sede, vigente_desde, base, diaria) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE base = VALUES(base), diaria = VALUES(diaria)`,
        [t.sede, t.vigenteDesde, t.base, t.diaria]);
    },
    sedes: async () => (await q(db, "SELECT * FROM sedes ORDER BY nombre")).map((f: Fila) => ({
      id: f.id, codigo: f.codigo, nombre: f.nombre, ciudad: f.ciudad, ...(f.direccion ? { direccion: f.direccion } : {}), activa: Boolean(f.activa),
    })),
    async guardarSedes(lista) {
      // No se borran las que ya no vienen: el Backoffice nunca borra sedes (baja logica), y asi se conserva el nombre.
      for (const x of lista) {
        await q(db,
          `INSERT INTO sedes (id, codigo, nombre, ciudad, direccion, activa) VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE codigo = VALUES(codigo), nombre = VALUES(nombre), ciudad = VALUES(ciudad),
             direccion = VALUES(direccion), activa = VALUES(activa)`,
          [x.id, x.codigo, x.nombre, x.ciudad, x.direccion ?? null, x.activa]);
      }
    },
    async registrarEventoRecibido(eventId, eventType, resultado) {
      const r = (await q(db, "INSERT IGNORE INTO eventos_recibidos (event_id, event_type, resultado) VALUES (?, ?, ?)",
        [eventId, eventType, resultado])) as { affectedRows?: number };
      return Number(r.affectedRows ?? 0) === 1;
    },
    usuariosConPrestamos: async () => (await q(db, "SELECT DISTINCT user_id FROM prestamos")).map((f: Fila) => f.user_id as string),
    ubicaciones: async () => (await q(db, "SELECT * FROM ubicaciones")).map(ubicacionDe),
    async guardarUbicacion(l) {
      await q(db,
        `INSERT INTO ubicaciones (location_id, site_id, name, capacity, status) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE site_id = VALUES(site_id), name = VALUES(name), capacity = VALUES(capacity), status = VALUES(status)`,
        [l.locationId, l.siteId, l.name, l.capacity, l.status]);
    },

    transaccion(trabajo) {
      if (!pool) return Promise.reject(new Error("No se soportan transacciones anidadas"));
      return ejecutar(pool, trabajo);
    },
    async conLock(nombre, trabajo) {
      if (!pool) throw new Error("conLock no se usa dentro de una transacción");
      // GET_LOCK vive en la conexion: se toma y se suelta en la misma.
      const con = await pool.getConnection();
      try {
        const [{ ok }] = await con.query("SELECT GET_LOCK(?, 0) AS ok", [nombre]);
        if (Number(ok) !== 1) return undefined;
        try {
          return await trabajo();
        } finally {
          await con.query("SELECT RELEASE_LOCK(?)", [nombre]);
        }
      } finally {
        await con.release();
      }
    },
    async ping() {
      await q(db, "SELECT 1");
    },
  };
  return repo;
}

/** Deadlock (1213) y espera de lock agotada (1205): la transaccion se puede reintentar entera. */
const REINTENTABLES = new Set([1205, 1213]);
const MAX_INTENTOS = 3;

/** Una transaccion en su propia conexion: BEGIN, trabajo, COMMIT o ROLLBACK (con reintento ante deadlock). */
async function ejecutar<T>(pool: mariadb.Pool, trabajo: (repo: Repositorio) => Promise<T>): Promise<T> {
  for (let intento = 1; ; intento++) {
    const con = await pool.getConnection();
    try {
      await con.beginTransaction();
      const r = await trabajo(repoSobre(con, null));
      await con.commit();
      return r;
    } catch (e) {
      await con.rollback().catch(() => undefined);
      const errno = (e as { errno?: number }).errno;
      if (errno === undefined || !REINTENTABLES.has(errno) || intento >= MAX_INTENTOS) throw e;
    } finally {
      await con.release().catch(() => undefined);
    }
  }
}

/** Repositorio sobre una base ya migrada (ver migrar.ts). */
export function crearRepositorioMariaDB(pool: mariadb.Pool): Repositorio {
  return repoSobre(pool, pool);
}

/**
 * Carga los datos de demo si `libros` esta vacia. Inserta los numeros de la
 * maqueta (PRE-1001, SAN-00031, BA-001...) tal cual; despues AUTO_INCREMENT y la
 * secuencia de ejemplares siguen desde el mayor. Devuelve si sembro.
 */
export async function sembrarDemo(pool: mariadb.Pool, hoy: FechaISO, archivos?: AlmacenArchivos): Promise<boolean> {
  const con = await pool.getConnection();
  try {
    await con.beginTransaction();
    const [{ n }] = await q(con, "SELECT COUNT(*) AS n FROM libros FOR UPDATE");
    if (Number(n) > 0) {
      await con.rollback();
      return false;
    }
    const d = sembrar(hoy);
    const r = repoSobre(con, null);
    const numero = (codigo: string) => Number(codigo.replace(/\D/g, ""));
    for (const l of d.libros) await r.crearLibro(l);
    await r.crearEjemplares(d.ejemplares);
    for (const p of d.prestamos) {
      await q(con,
        `INSERT INTO prestamos (isbn, copia, user_id, sede, fecha_prestamo, fecha_limite, fecha_devolucion, renovaciones,
          codigo_retiro, id, numero) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...valoresPrestamo(p), p.id, numero(p.codigo)]);
    }
    for (const s of d.sanciones) {
      await q(con,
        `INSERT INTO sanciones (loan_id, user_id, isbn, monto, dias_atraso, fecha_limite_original, fecha_deteccion, fecha_cobro,
          estado, transaction_id, id, numero) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [...valoresSancion(s), s.id, numero(s.codigo)]);
    }
    for (const x of d.notificaciones) await r.crearNotificacion(x);
    for (const a of d.actividad) await r.registrarActividad(a);
    for (const t of d.tarifas) await r.guardarTarifa(t);
    for (const u of d.ubicaciones) await r.guardarUbicacion(u);
    const maxEjemplar = Math.max(0, ...d.ejemplares.map((e) => numero(e.codigo)));
    await q(con, "UPDATE secuencias SET valor = GREATEST(valor, ?) WHERE nombre = 'ejemplar'", [maxEjemplar]);
    await con.commit();
    // Las portadas de la demo van al almacen con el mismo nombre que referencia libros.portada_url.
    if (archivos) {
      for (const isbn of PORTADAS_DEMO) {
        await archivos.guardar(archivoPortadaDemo(isbn), await readFile(new URL(`./portadas-demo/${isbn}.jpg`, import.meta.url)));
      }
    }
    return true;
  } catch (e) {
    await con.rollback().catch(() => undefined);
    throw e;
  } finally {
    await con.release().catch(() => undefined);
  }
}

/** Solo para tests: borra todas las tablas (hijas primero por las FK). */
export async function borrarEsquema(pool: mariadb.Pool): Promise<void> {
  await pool.query(
    "DROP TABLE IF EXISTS sanciones, prestamos, ejemplares, libros, notificaciones, actividad, tarifas, tarifas_multa, ubicaciones, sedes, eventos_recibidos, secuencias, eventos_salientes, schema_migraciones",
  );
}
