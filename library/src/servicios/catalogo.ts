import { codigoEjemplar, ErrorDuplicado, type Pagina, type Repositorio, type Resultado } from "../datos/repositorio.js";
import { CATEGORIAS, nombreSede, validarIsbn } from "../dominio/reglas.js";
import type {
  Book,
  BookWithStock,
  Categoria,
  Copy,
  EstadoEjemplar,
  FechaISO,
  SedeId,
} from "../dominio/tipos.js";
import { ErrorNegocio } from "./errores.js";
import { registrarActividad } from "./comun.js";

export interface FiltroCatalogo {
  /** Texto libre: busca en titulo, autor e ISBN. */
  q?: string;
  sede?: SedeId | "todas";
  categoria?: string;
  soloStock?: boolean;
  /** Por defecto solo devuelve titulos activos. */
  incluirInactivos?: boolean;
  orden?: "recientes" | "titulo" | "disponibilidad";
  conEjemplaresEn?: SedeId;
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

const noHayLibro = () => new ErrorNegocio("NOT_FOUND", "No encontramos ese título.", 404);

function validarCantidad(cantidad: number): void {
  if (!Number.isInteger(cantidad) || cantidad < 1) {
    throw new ErrorNegocio("INVALID_QUANTITY", "La cantidad debe ser mayor a cero.");
  }
  if (cantidad > 50) {
    throw new ErrorNegocio("INVALID_QUANTITY", "No se pueden ingresar más de 50 ejemplares por vez.");
  }
}

const textoEjemplares = (n: number) => `${n} ${n === 1 ? "ejemplar" : "ejemplares"}`;

export async function listarLibros(repo: Repositorio, filtro: FiltroCatalogo = {}, pagina: Pagina = { desde: 0, limite: 50 }): Promise<Resultado<BookWithStock>> {
  const { sede, categoria } = filtro;
  return repo.buscarLibros({
    texto: filtro.q, sede: sede === "todas" ? undefined : sede, categoria: categoria === "Todas" || categoria === "todas" ? undefined : categoria,
    soloStock: filtro.soloStock, incluirInactivos: filtro.incluirInactivos, orden: filtro.orden,
    conEjemplaresEn: filtro.conEjemplaresEn,
  }, pagina);
}

export async function obtenerLibro(repo: Repositorio, isbn: string): Promise<BookWithStock> {
  const libro = await repo.libroConStock(isbn);
  if (!libro) throw new ErrorNegocio("NOT_FOUND", "No encontramos ese título en el catálogo.", 404);
  return libro;
}

/** Codigos de inventario correlativos tipo BA-032, BA-033..., reservados en la secuencia de la base. */
async function generarEjemplares(r: Repositorio, isbn: string, sede: SedeId, cantidad: number): Promise<Copy[]> {
  const numeros = await r.reservarNumerosEjemplar(cantidad);
  return numeros.map((n) => ({ codigo: codigoEjemplar(n), isbn, sede, estado: "disponible" as const }));
}

export async function crearLibro(repo: Repositorio, datos: AltaLibro, hoy: FechaISO): Promise<Book> {
  const errorIsbn = validarIsbn(datos.isbn);
  if (errorIsbn) throw new ErrorNegocio("INVALID_ISBN", errorIsbn);
  validarCantidad(datos.cantidad);
  const isbn = datos.isbn.replace(/[\s-]/g, "");

  return repo.transaccion(async (r) => {
    const yaExiste = () => new ErrorNegocio("BOOK_EXISTS", "Ya existe un título con ese ISBN en el catálogo.", 409);
    if (await r.libro(isbn)) throw yaExiste();
    const libro: Book = {
      isbn,
      titulo: datos.titulo.trim(),
      autor: datos.autor.trim(),
      editorial: datos.editorial.trim(),
      anio: datos.anio,
      categoria: datos.categoria,
      descripcion: datos.descripcion.trim(),
      activo: true,
      portadaUrl: null,
    };
    // Dos altas simultaneas del mismo ISBN: la PK rechaza la segunda.
    await r.crearLibro(libro).catch((e) => {
      throw e instanceof ErrorDuplicado ? yaExiste() : e;
    });
    await r.crearEjemplares(await generarEjemplares(r, isbn, datos.sede, datos.cantidad));
    await registrarActividad(
      r,
      "alta_ejemplar",
      `Alta de ${textoEjemplares(datos.cantidad)} · ${libro.titulo} — ${nombreSede(datos.sede)}`,
      hoy,
    );
    return libro;
  });
}

export async function editarLibro(
  repo: Repositorio,
  isbn: string,
  cambios: Partial<Omit<Book, "isbn" | "activo">>,
): Promise<Book> {
  return repo.transaccion(async (r) => {
    const existente = await r.libro(isbn, { bloquear: true });
    if (!existente) throw noHayLibro();
    // solo campos editables, explicitos: isbn y activo de "cambios" se ignoran
    const { titulo, autor, editorial, anio, categoria, descripcion } = { ...existente, ...cambios };
    const actualizado: Book = {
      ...existente,
      titulo: titulo.trim(),
      autor: autor.trim(),
      editorial: editorial.trim(),
      anio,
      categoria,
      descripcion: descripcion.trim(),
    };
    await r.actualizarLibro(actualizado);
    return actualizado;
  });
}

/** Baja logica y reactivacion de un titulo. */
export async function activarLibro(repo: Repositorio, isbn: string, activo: boolean): Promise<Book> {
  return repo.transaccion(async (r) => {
    const libro = await r.libro(isbn, { bloquear: true });
    if (!libro) throw noHayLibro();
    if (!activo) {
      const prestados = (await r.ejemplares(isbn)).filter((e) => e.estado === "prestado").length;
      if (prestados > 0) {
        throw new ErrorNegocio(
          "COPIES_ON_LOAN",
          `No se puede dar de baja: hay ${prestados} ${prestados === 1 ? "ejemplar prestado" : "ejemplares prestados"} sin devolver.`,
          409,
        );
      }
    }
    const actualizado = { ...libro, activo };
    await r.actualizarLibro(actualizado);
    return actualizado;
  });
}

/** Ejemplares de un titulo, ordenados por codigo. */
export async function listarEjemplares(repo: Repositorio, isbn: string): Promise<Copy[]> {
  return (await repo.ejemplares(isbn)).sort((a, b) => a.codigo.localeCompare(b.codigo));
}

export async function agregarEjemplares(
  repo: Repositorio,
  isbn: string,
  sede: SedeId,
  cantidad: number,
  hoy: FechaISO,
): Promise<Copy[]> {
  return repo.transaccion(async (r) => {
    const libro = await r.libro(isbn);
    if (!libro) throw noHayLibro();
    validarCantidad(cantidad);
    const nuevos = await generarEjemplares(r, isbn, sede, cantidad);
    await r.crearEjemplares(nuevos);
    await registrarActividad(
      r,
      "alta_ejemplar",
      `Alta de ${textoEjemplares(cantidad)} · ${libro.titulo} — ${nombreSede(sede)}`,
      hoy,
    );
    return nuevos;
  });
}

/** Cambia el estado de un ejemplar fisico. */
export async function cambiarEstadoEjemplar(
  repo: Repositorio,
  isbn: string,
  codigo: string,
  estado: EstadoEjemplar,
): Promise<Copy> {
  return repo.transaccion(async (r) => {
    const ejemplar = await r.ejemplar(codigo, { bloquear: true });
    if (!ejemplar || ejemplar.isbn !== isbn) throw new ErrorNegocio("NOT_FOUND", "No encontramos ese ejemplar.", 404);
    if (ejemplar.estado === "prestado") {
      throw new ErrorNegocio(
        "COPY_ON_LOAN",
        "El ejemplar está prestado: registrá la devolución antes de cambiar su estado.",
        409,
      );
    }
    const actualizado = { ...ejemplar, estado };
    await r.actualizarEjemplar(actualizado);
    return actualizado;
  });
}

/** Categorias presentes en el catalogo activo, o todas las validas (para el alta). */
export async function categorias(repo: Repositorio, todas = false): Promise<string[]> {
  return todas ? [...CATEGORIAS] : repo.categoriasEnUso();
}
