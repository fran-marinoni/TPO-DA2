import { randomUUID } from "node:crypto";
import type { AlmacenArchivos } from "../datos/archivos.js";
import type { Repositorio } from "../datos/repositorio.js";
import type { Book } from "../dominio/tipos.js";
import { ErrorNegocio } from "./errores.js";

/*
 * Portadas de los libros. `libros.portada_url` guarda una de dos cosas:
 *   - "/covers/<archivo>": un archivo subido, relativo a la API de la Biblioteca
 *     (el portal lo pide por el gateway, con el token, en /api/v1/library/covers/...).
 *   - "https://...": una imagen externa (por ejemplo, Open Library).
 */

/** Tope de la imagen subida. El portal la achica antes de mandarla; el gateway corta en 1 MB. */
export const MAX_BYTES_PORTADA = 1024 * 1024;
const PREFIJO = "/covers/";
/** UUID (subidas) o demo-<isbn> (seed); siempre con extension de imagen conocida. */
const ARCHIVO_VALIDO = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|demo-[0-9X]{10,13})\.(jpg|png|webp)$/;

export const TIPOS_PORTADA = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;
type Extension = keyof typeof TIPOS_PORTADA;

const noHayLibro = () => new ErrorNegocio("NOT_FOUND", "No encontramos ese título en el catálogo.", 404);

/** Archivo interno al que apunta una portada, o undefined si es externa / no hay. */
export function archivoDe(portadaUrl: string | null): string | undefined {
  return portadaUrl?.startsWith(PREFIJO) ? portadaUrl.slice(PREFIJO.length) : undefined;
}

export const urlDeArchivo = (archivo: string) => `${PREFIJO}${archivo}`;

/** Tipo real por los primeros bytes: el Content-Type lo manda el cliente y no se le cree. */
export function detectarTipo(b: Uint8Array): Extension | undefined {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return "png";
  const ascii = (desde: number, hasta: number) => String.fromCharCode(...b.subarray(desde, hasta));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  return undefined;
}

/** Cambia la portada dentro de una transaccion y, recien confirmada, borra el archivo anterior. */
async function reemplazar(repo: Repositorio, archivos: AlmacenArchivos, isbn: string, nueva: string | null): Promise<Book> {
  const { libro, anterior } = await repo.transaccion(async (r) => {
    const actual = await r.libro(isbn, { bloquear: true });
    if (!actual) throw noHayLibro();
    const libro = { ...actual, portadaUrl: nueva };
    await r.actualizarLibro(libro);
    return { libro, anterior: actual.portadaUrl };
  });
  const viejo = archivoDe(anterior);
  if (viejo && anterior !== nueva) await archivos.borrar(viejo).catch(() => undefined);
  return libro;
}

/** Guarda la imagen subida (JPEG, PNG o WebP, hasta 1 MB) como portada del titulo. */
export async function subirPortada(repo: Repositorio, archivos: AlmacenArchivos, isbn: string, contenido: Uint8Array): Promise<Book> {
  if (contenido.length === 0) throw new ErrorNegocio("VALIDATION_ERROR", "Falta la imagen de la portada.");
  if (contenido.length > MAX_BYTES_PORTADA) {
    throw new ErrorNegocio("COVER_TOO_LARGE", "La imagen supera 1 MB. Subí una más liviana.", 413);
  }
  const ext = detectarTipo(contenido);
  if (!ext) throw new ErrorNegocio("COVER_INVALID_TYPE", "La portada tiene que ser una imagen JPG, PNG o WebP.", 415);
  if (!(await repo.libro(isbn))) throw noHayLibro();

  const archivo = `${randomUUID()}.${ext}`;
  await archivos.guardar(archivo, contenido);
  try {
    return await reemplazar(repo, archivos, isbn, urlDeArchivo(archivo));
  } catch (e) {
    await archivos.borrar(archivo).catch(() => undefined); // no dejar huerfanos si la base rechazo el cambio
    throw e;
  }
}

/** Usa una imagen externa como portada. Solo https: el portal se sirve por https y no puede mezclar contenido. */
export async function usarPortadaExterna(repo: Repositorio, archivos: AlmacenArchivos, isbn: string, url: string): Promise<Book> {
  const limpia = url.trim();
  let valida = false;
  try {
    valida = new URL(limpia).protocol === "https:";
  } catch {
    valida = false;
  }
  if (!valida || limpia.length > 500) {
    throw new ErrorNegocio("VALIDATION_ERROR", "La URL de la portada tiene que empezar con https:// (hasta 500 caracteres).");
  }
  return reemplazar(repo, archivos, isbn, limpia);
}

export async function quitarPortada(repo: Repositorio, archivos: AlmacenArchivos, isbn: string): Promise<Book> {
  return reemplazar(repo, archivos, isbn, null);
}

/** Contenido y tipo de un archivo de portada; 404 si el nombre no es valido o no existe. */
export async function leerPortada(archivos: AlmacenArchivos, archivo: string): Promise<{ contenido: Uint8Array; tipo: string }> {
  const m = ARCHIVO_VALIDO.exec(archivo);
  const contenido = m ? await archivos.leer(archivo) : undefined;
  if (!m || !contenido) throw new ErrorNegocio("NOT_FOUND", "No encontramos esa portada.", 404);
  return { contenido, tipo: TIPOS_PORTADA[m[1] as Extension] };
}
