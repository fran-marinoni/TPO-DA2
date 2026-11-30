/*
 * Integracion con el CORE real (contrato §7 y §9):
 * - sanciones.transaction_id: el movimiento de billetera que cobro la multa.
 *   Hace falta para reconciliar y para una eventual reversa.
 * - eventos_salientes (outbox): el evento se guarda en la misma transaccion que
 *   el hecho (la sancion) y un publicador lo manda al CORE con reintentos.
 *   Si el CORE esta caido, el evento no se pierde.
 * Reintentable: se fija en information_schema antes de agregar la columna.
 */
const TABLA = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

export const sentencias = [
  `SET @falta := (SELECT COUNT(*) = 0 FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'sanciones' AND column_name = 'transaction_id')`,
  `SET @sql := IF(@falta, 'ALTER TABLE sanciones ADD COLUMN transaction_id CHAR(36) NULL', 'SELECT 1')`,
  `PREPARE agregar FROM @sql`,
  `EXECUTE agregar`,
  `DEALLOCATE PREPARE agregar`,

  `CREATE TABLE IF NOT EXISTS eventos_salientes (
    event_id CHAR(36) PRIMARY KEY,
    event_type VARCHAR(100) NOT NULL,
    envelope TEXT NOT NULL,
    creado_en TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    intentos INT NOT NULL DEFAULT 0,
    proximo_intento TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    publicado_en TIMESTAMP(3) NULL,
    ultimo_error VARCHAR(500) NULL,
    KEY ix_eventos_pendientes (publicado_en, proximo_intento)
  ) ${TABLA}`,
];
