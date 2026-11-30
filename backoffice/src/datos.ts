/*
 * Datos del Backoffice simulado, con los esquemas de openapi.yaml de G8
 * (Site, UserDetail, Rate). Los siteId son los que usa la demo de la Biblioteca.
 * Los userId son los del CORE simulado (u-ana, ...): en el sistema real son UUID.
 */
export const SEDES = [
  { siteId: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", code: "MON", name: "Monserrat", address: "Lima 717", city: "CABA", province: null },
  { siteId: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a02", code: "BEL", name: "Belgrano", address: "Dirección a confirmar", city: "CABA", province: null },
  { siteId: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03", code: "PIN", name: "Pinamar", address: "Av. Bunge 450", city: "Pinamar", province: "Buenos Aires" },
].map((s) => ({
  ...s, country: "AR", timezone: "America/Argentina/Buenos_Aires", status: "ACTIVE" as "ACTIVE" | "INACTIVE",
  locationCount: 1, updatedAt: "2026-11-01T12:00:00Z",
}));

const [MON, , PIN] = SEDES.map((s) => s.siteId);

export const PERSONAS = [
  { userId: "u-ana", firstName: "Ana", lastName: "García", email: "ana.garcia@uade.edu.ar", documentId: "41.222.333", fileNumber: "102345", roles: ["STUDENT"], siteId: MON },
  { userId: "u-laura", firstName: "Laura", lastName: "Fernández", email: "laura.fernandez@uade.edu.ar", documentId: "33.654.120", fileNumber: "900112", roles: ["LIBRARIAN"], siteId: MON },
  { userId: "u-martin", firstName: "Martín", lastName: "Souza", email: "martin.souza@uade.edu.ar", documentId: "42.118.904", fileNumber: "104871", roles: ["STUDENT"], siteId: MON },
  { userId: "u-julian", firstName: "Julián", lastName: "Pérez", email: "julian.perez@uade.edu.ar", documentId: "40.877.215", fileNumber: "103662", roles: ["STUDENT"], siteId: PIN },
  { userId: "u-camila", firstName: "Camila", lastName: "Ruiz", email: "camila.ruiz@uade.edu.ar", documentId: "43.009.517", fileNumber: "105230", roles: ["STUDENT"], siteId: MON },
].map((p) => ({ ...p, status: "ACTIVE", careers: [] as unknown[] }));

/** Version vigente de la multa de biblioteca: global (siteId null) y, opcionalmente, una por sede. */
export interface MultaVigente { base: string; daily: string; siteId: string | null; effectiveFrom: string }

export const MULTAS: MultaVigente[] = [
  { base: "5000.00", daily: "500.00", siteId: null, effectiveFrom: "2026-11-01T03:00:00Z" },
];

/** Rate de openapi.yaml para un componente (BASE o DAILY). */
export const rate = (m: MultaVigente, component: "BASE" | "DAILY") => ({
  rateId: `${m.siteId ?? "global"}-${component}-${m.effectiveFrom}`, rateType: "LIBRARY_LATE_FEE", component, category: null,
  siteId: m.siteId, amount: component === "BASE" ? m.base : m.daily, currency: "ARS",
  effectiveFrom: m.effectiveFrom, effectiveTo: null, status: "VIGENTE",
  createdBy: "00000000-0000-4000-8000-000000000000", reason: "Tarifa de la demo",
});
