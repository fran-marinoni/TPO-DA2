/*
 * Las sedes pasan a venir del Backoffice (GET /internal/v1/sites), identificadas
 * por su siteId (UUID). Hasta ahora eran tres valores fijos en el codigo.
 * - `sedes`: copia local de la lista del Backoffice, para poder arrancar y
 *   mostrar nombres aunque el Backoffice no responda.
 * - Los datos guardados con los ids viejos (monserrat, belgrano, pinamar) se
 *   pasan a los siteId que usa el Backoffice simulado.
 * Reintentable: CREATE IF NOT EXISTS y UPDATE que solo tocan los ids viejos.
 */
const MAPEO: [string, string][] = [
  ["monserrat", "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01"],
  ["belgrano", "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a02"],
  ["pinamar", "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03"],
];
const caso = (col: string) => `CASE ${col} ${MAPEO.map(([v, n]) => `WHEN '${v}' THEN '${n}'`).join(" ")} ELSE ${col} END`;
const viejos = `(${MAPEO.map(([v]) => `'${v}'`).join(", ")})`;

export const sentencias = [
  `CREATE TABLE IF NOT EXISTS sedes (
    id VARCHAR(40) PRIMARY KEY,
    codigo VARCHAR(40) NOT NULL,
    nombre VARCHAR(120) NOT NULL,
    ciudad VARCHAR(120) NOT NULL,
    direccion VARCHAR(200) NULL,
    activa BOOLEAN NOT NULL,
    actualizada_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `UPDATE ejemplares SET sede = ${caso("sede")} WHERE sede IN ${viejos}`,
  `UPDATE prestamos SET sede = ${caso("sede")} WHERE sede IN ${viejos}`,
  `UPDATE tarifas_multa SET sede = ${caso("sede")} WHERE sede IN ${viejos}`,
  `UPDATE ubicaciones SET site_id = ${caso("site_id")} WHERE site_id IN ${viejos}`,
];
