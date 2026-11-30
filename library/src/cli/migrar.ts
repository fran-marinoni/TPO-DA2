/* npm run db:migrar — aplica las migraciones pendientes y sale. */
import * as mariadb from "mariadb";
import { migrar } from "../datos/migrar.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Falta DATABASE_URL (ver library/.env.example).");
  process.exit(1);
}
const pool = mariadb.createPool(url);
try {
  const aplicadas = await migrar(pool, console.log);
  console.log(aplicadas.length ? `Listo: ${aplicadas.length} migración(es) aplicada(s).` : "La base ya estaba al día.");
} finally {
  await pool.end();
}
