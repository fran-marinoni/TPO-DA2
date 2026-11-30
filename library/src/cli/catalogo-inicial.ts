/*
 * npm run db:catalogo — carga el catálogo inicial (títulos, portadas y ejemplares) en una base
 * VACÍA, sin préstamos, sanciones ni usuarios de demo. Es para la versión integrada (CORE y
 * Backoffice de los otros grupos): los ejemplares se reparten entre las sedes ACTIVAS que la Biblioteca ya
 * trajo del Backoffice (tabla sedes), así que la Biblioteca tiene que haber arrancado una vez antes.
 * Uso: node --env-file=.env.integrada dist/cli/catalogo-inicial.js
 */
import { readFile } from "node:fs/promises";
import * as mariadb from "mariadb";
import { almacenEnDisco } from "../datos/archivos.js";
import { crearRepositorioMariaDB } from "../datos/mariadb.js";
import { migrar } from "../datos/migrar.js";
import { archivoPortadaDemo, LIBROS, PORTADAS_DEMO } from "../datos/seed.js";
import type { Copy } from "../dominio/tipos.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Falta DATABASE_URL.");
  process.exit(1);
}
const EJEMPLARES_POR_SEDE = 2;
const pool = mariadb.createPool(url);
try {
  await migrar(pool, console.log);
  const repo = crearRepositorioMariaDB(pool);
  if ((await repo.libros()).length) {
    console.log("La base ya tiene libros: no se cargó nada.");
  } else {
    const sedes = (await repo.sedes()).filter((s) => s.activa);
    if (!sedes.length) throw new Error("No hay sedes activas guardadas: arrancá la Biblioteca una vez para que las traiga del Backoffice.");
    const archivos = almacenEnDisco(process.env.PORTADAS_DIR || "./archivos/portadas");
    let ejemplares = 0;
    await repo.transaccion(async (r) => {
      for (const l of LIBROS) {
        const conPortada = PORTADAS_DEMO.includes(l.isbn);
        await r.crearLibro({ ...l, portadaUrl: conPortada ? `/covers/${archivoPortadaDemo(l.isbn)}` : null });
        const numeros = await r.reservarNumerosEjemplar(sedes.length * EJEMPLARES_POR_SEDE);
        const copias: Copy[] = numeros.map((n, i) => ({
          codigo: `BA-${String(n).padStart(3, "0")}`, isbn: l.isbn, sede: sedes[Math.floor(i / EJEMPLARES_POR_SEDE)].id, estado: "disponible",
        }));
        await r.crearEjemplares(copias);
        ejemplares += copias.length;
      }
    });
    for (const isbn of PORTADAS_DEMO) {
      await archivos.guardar(archivoPortadaDemo(isbn), await readFile(new URL(`../datos/portadas-demo/${isbn}.jpg`, import.meta.url)));
    }
    console.log(`Catálogo cargado: ${LIBROS.length} títulos y ${ejemplares} ejemplares en ${sedes.map((s) => s.nombre).join(", ")}.`);
  }
} finally {
  await pool.end();
}
