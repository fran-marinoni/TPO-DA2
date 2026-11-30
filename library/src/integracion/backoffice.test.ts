import assert from "node:assert/strict";
import { test } from "node:test";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import { tarifaVigente } from "../servicios/sanciones.js";
const baseVigente = async (repo: Parameters<typeof tarifaVigente>[0], hoy: string, sede?: string) => (await tarifaVigente(repo, hoy, sede)).base;
import { procesarMensaje } from "./backoffice.js";

const HOY = "2026-10-21";
const RATE = "backoffice.rate.changed.v1";
const LOC = "backoffice.location.upserted.v1";
const buf = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o));
const rate = (o: object = {}) => ({ rateType: "LIBRARY_LATE_FEE", amount: "3000", currency: "ARS", effectiveFrom: HOY, ...o });
const loc = (o: object = {}) => ({ locationId: "L1", siteId: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", name: "Biblioteca - PB", capacity: 120, status: "ACTIVE", ...o });

test("rate vigente hoy → aplicado y base vigente 3000", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  assert.equal(await procesarMensaje(repo, RATE, buf(rate()), HOY), "aplicado");
  assert.equal(await baseVigente(repo, HOY), 3000);
});

test("rate con effectiveFrom date-time (formato del Backoffice) → aplicado desde ese día en Buenos Aires", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  const r = rate({ amount: "6500.00", baseAmount: "6500.00", dailyAmount: "650.00", effectiveFrom: `${HOY}T03:00:00Z` });
  assert.equal(await procesarMensaje(repo, RATE, buf(r), HOY), "aplicado");
  assert.deepEqual(await tarifaVigente(repo, HOY), { base: 6500, diaria: 650, sede: null, vigenteDesde: HOY });
});

test("rate con effectiveFrom futuro → aplicado, base sigue 5000", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  assert.equal(await procesarMensaje(repo, RATE, buf(rate({ effectiveFrom: "2027-01-01" })), HOY), "aplicado");
  assert.equal(await baseVigente(repo, HOY), 5000);
});

test("rate con rateType distinto → ignorado, tarifas sin cambios", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  const antes = await repo.tarifas();
  assert.equal(await procesarMensaje(repo, RATE, buf(rate({ rateType: "OTRA" })), HOY), "ignorado");
  assert.deepEqual(await repo.tarifas(), antes);
});

test("rate invalido: USD, amount abc/0/negativo, fecha mala, campos faltantes o JSON roto", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  const malos = [rate({ currency: "USD" }), rate({ amount: "abc" }), rate({ amount: "0" }), rate({ amount: "-5" }), rate({ amount: 3000 }),
    rate({ effectiveFrom: "21/10/2026" }), rate({ effectiveFrom: "2026-02-31" }), rate({ effectiveFrom: "2026-11-01T10:00:00" }), rate({ siteId: "sede-pinamar" }), { rateType: "LIBRARY_LATE_FEE" }, "{roto"];
  for (const m of malos) assert.equal(await procesarMensaje(repo, RATE, buf(m), HOY), "invalido", JSON.stringify(m));
  assert.equal(await baseVigente(repo, HOY), 5000);
});

test("location con siteId UUID → aplicado", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  assert.equal(await procesarMensaje(repo, LOC, buf(loc()), HOY), "aplicado");
  assert.equal((await repo.ubicaciones()).find((u) => u.locationId === "L1")?.siteId, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01");
});

test("location invalida: sede-rosario, capacity negativa/decimal, faltantes", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  const antes = (await repo.ubicaciones()).length;
  for (const m of [loc({ siteId: "sede-rosario" }), loc({ capacity: -1 }), loc({ capacity: 1.5 }), loc({ name: undefined }), loc({ name: "" })])
    assert.equal(await procesarMensaje(repo, LOC, buf(m), HOY), "invalido");
  assert.equal((await repo.ubicaciones()).length, antes);
});

test("routing key desconocida → invalido", async () => {
  assert.equal(await procesarMensaje(crearRepositorioEnMemoria(HOY), "backoffice.otra.v1", buf({}), HOY), "invalido");
});

test("rate con baseAmount, dailyAmount y siteId → tarifa base + diaria solo para esa sede", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  const r = await procesarMensaje(repo, "backoffice.rate.changed.v1",
    Buffer.from(JSON.stringify(rate({ amount: "6000.00", baseAmount: "6000.00", dailyAmount: "600.00", siteId: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03" }))), HOY);
  assert.equal(r, "aplicado");
  assert.deepEqual(await tarifaVigente(repo, HOY, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03"), { base: 6000, diaria: 600, sede: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03", vigenteDesde: HOY });
  assert.equal(await baseVigente(repo, HOY, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01"), 5000);
  assert.equal(await procesarMensaje(repo, "backoffice.rate.changed.v1", Buffer.from(JSON.stringify(rate({ siteId: "sede-marte" }))), HOY), "invalido");
});
