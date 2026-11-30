/*
 * Se eliminan las reservas (decision del equipo, 09/11/2026): nunca hubo forma de
 * reservar un titulo y el estado "reservado" solo generaba errores.
 * - Los ejemplares que figuraban reservados pasan a disponibles.
 * - El CHECK de estados ya no admite "reservado".
 * - prestamos.tiene_reservas (que bloqueaba la renovacion) se borra.
 * Reintentable: cada paso se fija antes en information_schema.
 */
const siExiste = (consulta: string, sentencia: string, nombre: string) => [
  `SET @hay := (${consulta})`,
  `SET @sql := IF(@hay, '${sentencia.replace(/'/g, "''")}', 'SELECT 1')`,
  `PREPARE ${nombre} FROM @sql`,
  `EXECUTE ${nombre}`,
  `DEALLOCATE PREPARE ${nombre}`,
];

export const sentencias = [
  `UPDATE ejemplares SET estado = 'disponible' WHERE estado = 'reservado'`,
  ...siExiste(
    `SELECT COUNT(*) > 0 FROM information_schema.table_constraints
       WHERE table_schema = DATABASE() AND table_name = 'ejemplares' AND constraint_name = 'ck_ejemplares_estado'`,
    `ALTER TABLE ejemplares DROP CONSTRAINT ck_ejemplares_estado`,
    "sacar_check",
  ),
  `ALTER TABLE ejemplares ADD CONSTRAINT ck_ejemplares_estado CHECK (estado IN ('disponible', 'prestado', 'mantenimiento', 'baja'))`,
  ...siExiste(
    `SELECT COUNT(*) > 0 FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = 'prestamos' AND column_name = 'tiene_reservas'`,
    `ALTER TABLE prestamos DROP COLUMN tiene_reservas`,
    "sacar_columna",
  ),
];
