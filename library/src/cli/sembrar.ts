/* npm run db:seed — carga los datos de demo si la base está vacía. Nunca en producción. */
import * as mariadb from "mariadb";
import { hoyReal } from "../dominio/reglas.js";
import { sembrarDemo } from "../datos/mariadb.js";
import { migrar } from "../datos/migrar.js";
import { almacenEnDisco } from "../datos/archivos.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Falta DATABASE_URL (ver library/.env.example).");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error("No se cargan datos de demo con NODE_ENV=production.");
  process.exit(1);
}
const pool = mariadb.createPool(url);
try {
  await migrar(pool, console.log);
  console.log((await sembrarDemo(pool, hoyReal(), almacenEnDisco(process.env.PORTADAS_DIR || "./archivos/portadas"))) ? "Datos de demo cargados." : "La base ya tiene libros: no se sembró nada.");
} finally {
  await pool.end();
}
