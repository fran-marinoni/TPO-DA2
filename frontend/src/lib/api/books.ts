import type {
  Book,
  BookWithStock,
  Categoria,
  Copy,
  EstadoEjemplar,
  SedeId,
} from "@/lib/domain/types";
import {
  aEjemplar,
  aEjemplarConLibro,
  aIndicadores,
  aLibro,
  aLibroConStock,
  type BookDto,
  type BookWithStockDto,
  aPagina,
  type CopyDto,
  type CopyWithBookDto,
  type EjemplarConLibro,
  type Indicadores,
  type IndicatorsDto,
  type Pagina,
} from "./adaptadores";
import { ApiError } from "./errors";
import { consulta, pedir, pedirConArchivo } from "./http";

/* ---------------------------------------------------------------
   GET   /api/v1/library/books?q=algoritmos
   GET   /api/v1/library/books/{isbn}
   POST  /api/v1/library/books
   PUT   /api/v1/library/books/{isbn}
   PATCH /api/v1/library/books/{isbn}
   POST  /api/v1/library/books/{isbn}/copies
   PATCH /api/v1/library/books/{isbn}/copies/{code}
   --------------------------------------------------------------- */

export interface FiltroCatalogo {
  /** Texto libre: busca en titulo, autor e ISBN. */
  q?: string;
  sede?: SedeId | "todas";
  categoria?: string;
  soloStock?: boolean;
  /** Por defecto solo devuelve titulos activos. */
  incluirInactivos?: boolean;
  orden?: "recientes" | "titulo" | "disponibilidad";
  /** Solo titulos con algun ejemplar en esa sede (gestion de catalogo). */
  conEjemplaresEn?: SedeId;
  limite?: number;
}

const ORDEN = { recientes: "recent", titulo: "title", disponibilidad: "availability" } as const;

export async function getBooks(filtro: FiltroCatalogo = {}, cursor?: string): Promise<Pagina<BookWithStock>> {
  const { q, sede, categoria, soloStock, incluirInactivos, orden, conEjemplaresEn, limite } = filtro;
  const pagina = await pedir<{ items: BookWithStockDto[]; nextCursor: string | null }>(
    "GET",
    `/books${consulta({
      q: q?.trim(),
      siteId: sede === "todas" ? undefined : sede,
      category: categoria === "todas" ? undefined : categoria,
      inStock: soloStock,
      includeInactive: incluirInactivos,
      withCopiesAt: conEjemplaresEn,
      sort: orden && ORDEN[orden],
      limit: limite === undefined ? undefined : String(limite),
      cursor,
    })}`,
  );
  return aPagina(pagina, aLibroConStock);
}

export async function getBook(isbn: string): Promise<BookWithStock> {
  return aLibroConStock(await pedir<BookWithStockDto>("GET", `/books/${encodeURIComponent(isbn)}`));
}

export async function getCopies(isbn: string): Promise<Copy[]> {
  const lista = await pedir<CopyDto[]>("GET", `/books/${encodeURIComponent(isbn)}/copies`);
  return lista.map(aEjemplar);
}

/** Ejemplares de todo el catalogo (stock por sede), ordenados por titulo. */
export async function getEjemplares(
  filtro: { sede?: SedeId | "todas"; q?: string },
  cursor?: string,
): Promise<Pagina<EjemplarConLibro>> {
  const pagina = await pedir<{ items: CopyWithBookDto[]; nextCursor: string | null }>(
    "GET",
    `/copies${consulta({ siteId: filtro.sede === "todas" ? undefined : filtro.sede, q: filtro.q?.trim(), limit: "100", cursor })}`,
  );
  return aPagina(pagina, aEjemplarConLibro);
}

/** Categorias: las de titulos activos (chips de filtro) o todas las validas (alta de libro). */
export async function getCategorias(todas = false): Promise<string[]> {
  return pedir<string[]>("GET", `/categories${todas ? "?all=true" : ""}`);
}

/** Contadores de inventario, opcionalmente acotados a una sede. */
export async function getIndicadores(sede: SedeId | "todas" = "todas"): Promise<Indicadores> {
  return aIndicadores(
    await pedir<IndicatorsDto>("GET", `/indicators${consulta({ siteId: sede === "todas" ? undefined : sede })}`),
  );
}

export interface AltaLibro {
  isbn: string;
  titulo: string;
  autor: string;
  editorial: string;
  anio: number;
  categoria: Categoria;
  descripcion: string;
  /** Sede donde ingresan los primeros ejemplares. */
  sede: SedeId;
  cantidad: number;
}

/** Los campos de un titulo tal como los espera el backend. */
const cuerpoLibro = (d: Omit<AltaLibro, "isbn" | "sede" | "cantidad">) => ({
  title: d.titulo.trim(),
  author: d.autor.trim(),
  publisher: d.editorial.trim(),
  year: d.anio,
  category: d.categoria,
  description: d.descripcion.trim(),
});

export async function createBook(datos: AltaLibro): Promise<Book> {
  const creado = await pedir<BookWithStockDto>("POST", "/books", {
    isbn: datos.isbn.trim(),
    ...cuerpoLibro(datos),
    siteId: datos.sede,
    quantity: datos.cantidad,
  });
  return aLibro(creado);
}

/** Campos editables de un titulo. El ISBN no se toca porque lo identifica. */
export type EdicionLibro = Omit<Book, "isbn" | "activo" | "portadaUrl">;

export async function updateBook(
  isbn: string,
  datos: EdicionLibro,
): Promise<Book> {
  return aLibro(await pedir<BookDto>("PUT", `/books/${encodeURIComponent(isbn)}`, cuerpoLibro(datos)));
}

/* --- Portadas ---------------------------------------------------
   PUT    /books/{isbn}/cover   (imagen, o JSON { url } externa)
   DELETE /books/{isbn}/cover
   --------------------------------------------------------------- */

/** Lo que el formulario quiere hacer con la portada al guardar. */
export type CambioPortada =
  | { tipo: "ninguno" }
  | { tipo: "archivo"; imagen: Blob }
  | { tipo: "url"; url: string }
  | { tipo: "quitar" };

export async function aplicarCambioPortada(isbn: string, cambio: CambioPortada): Promise<void> {
  const ruta = `/books/${encodeURIComponent(isbn)}/cover`;
  if (cambio.tipo === "archivo") await pedirConArchivo<BookDto>("PUT", ruta, cambio.imagen);
  else if (cambio.tipo === "url") await pedir<BookDto>("PUT", ruta, { url: cambio.url.trim() });
  else if (cambio.tipo === "quitar") await pedir<BookDto>("DELETE", ruta);
}

/** Baja logica y reactivacion de un titulo (acciones de la pantalla 15). */
export async function setBookActivo(isbn: string, activo: boolean): Promise<void> {
  await pedir<BookDto>("PATCH", `/books/${encodeURIComponent(isbn)}`, { active: activo });
}

export async function addCopies(
  isbn: string,
  sede: SedeId,
  cantidad: number,
): Promise<Copy[]> {
  const nuevos = await pedir<CopyDto[]>("POST", `/books/${encodeURIComponent(isbn)}/copies`, {
    siteId: sede,
    quantity: cantidad,
  });
  return nuevos.map(aEjemplar);
}

const ESTADO_EJEMPLAR: Partial<Record<EstadoEjemplar, string>> = {
  disponible: "available",
  mantenimiento: "maintenance",
  baja: "retired",
};

/** Cambia el estado de un ejemplar fisico (pantalla 19). */
export async function setCopyEstado(
  isbn: string,
  codigo: string,
  estado: EstadoEjemplar,
): Promise<void> {
  const status = ESTADO_EJEMPLAR[estado];
  if (!status) throw new ApiError("Ese estado no se puede asignar a mano.");
  await pedir<CopyDto>(
    "PATCH",
    `/books/${encodeURIComponent(isbn)}/copies/${encodeURIComponent(codigo)}`,
    { status },
  );
}
