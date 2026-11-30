/*
 * Multa base + diaria por sede (acuerdo con Backoffice, Trello G3<->G8):
 * reemplaza `tarifas` (un monto plano por fecha) por `tarifas_multa`.
 * - sede NULL = rige en todas las sedes; `sede_clave` hace que el UNIQUE
 *   (sede, vigente_desde) funcione tambien para la global (NULL no se compara).
 * - Las tarifas viejas pasan como base = monto y diaria = 0.
 * Reintentable: copia y borra `tarifas` solo si todavia existe.
 */
const TABLA = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

export const sentencias = [
  `CREATE TABLE IF NOT EXISTS tarifas_multa (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    sede VARCHAR(40) NULL,
    sede_clave VARCHAR(40) GENERATED ALWAYS AS (COALESCE(sede, '*')) STORED,
    vigente_desde DATE NOT NULL,
    base DECIMAL(10,2) NOT NULL,
    diaria DECIMAL(10,2) NOT NULL,
    UNIQUE KEY uq_tarifas_sede_fecha (sede_clave, vigente_desde),
    CONSTRAINT ck_tarifas_multa_montos CHECK (base >= 0 AND diaria >= 0)
  ) ${TABLA}`,
  `SET @existe := (SELECT COUNT(*) > 0 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'tarifas')`,
  `SET @sql := IF(@existe,
     'INSERT IGNORE INTO tarifas_multa (sede, vigente_desde, base, diaria) SELECT NULL, vigente_desde, monto, 0 FROM tarifas',
     'SELECT 1')`,
  `PREPARE copiar FROM @sql`,
  `EXECUTE copiar`,
  `DEALLOCATE PREPARE copiar`,
  `DROP TABLE IF EXISTS tarifas`,
];
