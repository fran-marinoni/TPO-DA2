import type * as mariadb from "mariadb";
import { MIGRACIONES } from "./migraciones/index.js";

const LOCK = "biblioteca_migraciones";

/**
 * Aplica las migraciones pendientes, en orden, y las registra en
 * `schema_migraciones`. Toma un lock con nombre: si arrancan dos procesos a la
 * vez, el segundo espera y despues no encuentra nada pendiente.
 * Devuelve las versiones aplicadas en esta corrida.
 */
export async function migrar(pool: mariadb.Pool, log: (m: string) => void = () => {}): Promise<number[]> {
  const con = await pool.getConnection();
  try {
    const [{ ok }] = await con.query("SELECT GET_LOCK(?, 60) AS ok", [LOCK]);
    if (Number(ok) !== 1) throw new Error("No se pudo tomar el lock de migraciones (¿otra migración colgada?)");
    try {
      await con.query(`CREATE TABLE IF NOT EXISTS schema_migraciones (
        version INT PRIMARY KEY,
        nombre VARCHAR(100) NOT NULL,
        aplicada_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      const hechas = new Set(((await con.query("SELECT version FROM schema_migraciones")) as { version: number }[]).map((f) => Number(f.version)));
      const aplicadas: number[] = [];
      for (const m of MIGRACIONES) {
        if (hechas.has(m.version)) continue;
        for (const sentencia of m.sentencias) await con.query(sentencia);
        await con.query("INSERT INTO schema_migraciones (version, nombre) VALUES (?, ?)", [m.version, m.nombre]);
        log(`migración ${String(m.version).padStart(3, "0")}_${m.nombre} aplicada`);
        aplicadas.push(m.version);
      }
      return aplicadas;
    } finally {
      await con.query("SELECT RELEASE_LOCK(?)", [LOCK]);
    }
  } finally {
    await con.release();
  }
}
