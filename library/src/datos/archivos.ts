import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Donde se guardan los archivos subidos (por ahora, portadas). La base guarda
 * solo la referencia; el contenido vive aca. Cambiar a un object storage (S3,
 * GCS) es implementar esta interfaz.
 */
export interface AlmacenArchivos {
  guardar(nombre: string, contenido: Uint8Array): Promise<void>;
  /** undefined si no existe. */
  leer(nombre: string): Promise<Uint8Array | undefined>;
  /** No falla si ya no existe. */
  borrar(nombre: string): Promise<void>;
}

/** Archivos en un directorio local. `nombre` lo arma el servicio: nunca viene crudo del usuario. */
export function almacenEnDisco(directorio: string): AlmacenArchivos {
  const ruta = (nombre: string) => {
    if (!/^[\w.-]+$/.test(nombre) || nombre.startsWith(".")) throw new Error(`Nombre de archivo inválido: ${nombre}`);
    return join(directorio, nombre);
  };
  let listo: Promise<unknown> | undefined;
  const preparar = () => (listo ??= mkdir(directorio, { recursive: true }));
  return {
    async guardar(nombre, contenido) {
      await preparar();
      // Escribe aparte y renombra: un lector nunca ve un archivo a medio escribir.
      const temporal = `${ruta(nombre)}.${process.pid}.tmp`;
      await writeFile(temporal, contenido);
      await rename(temporal, ruta(nombre));
    },
    async leer(nombre) {
      try {
        return new Uint8Array(await readFile(ruta(nombre)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
    async borrar(nombre) {
      await rm(ruta(nombre), { force: true });
    },
  };
}

export function almacenEnMemoria(): AlmacenArchivos & { archivos: Map<string, Uint8Array> } {
  const archivos = new Map<string, Uint8Array>();
  return {
    archivos,
    async guardar(nombre, contenido) { archivos.set(nombre, new Uint8Array(contenido)); },
    async leer(nombre) { return archivos.get(nombre); },
    async borrar(nombre) { archivos.delete(nombre); },
  };
}
