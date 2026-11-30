/*
 * Inbox de eventos recibidos (contrato del CORE §10.3): el bus puede reentregar
 * un mensaje, así que cada eventId se registra en la misma transacción que su
 * efecto. Si ya estaba, es una reentrega y no se repite el efecto.
 * Reintentable: CREATE IF NOT EXISTS.
 */
export const sentencias = [
  `CREATE TABLE IF NOT EXISTS eventos_recibidos (
    event_id VARCHAR(64) PRIMARY KEY,
    event_type VARCHAR(100) NOT NULL,
    recibido_en TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    resultado VARCHAR(20) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
