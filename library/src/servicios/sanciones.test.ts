import assert from "node:assert/strict";
import { test } from "node:test";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import { idSancionDemo as S } from "../datos/seed.js";
import { sumarDias } from "../dominio/reglas.js";
import { CoreFalso } from "../integracion/core.js";
import type { Contexto } from "./comun.js";
import { calcularMulta } from "../dominio/reglas.js";
import { obtenerSancion, pagarSancion, tarifaVigente } from "./sanciones.js";

const HOY = "2026-08-26";
const rechazo = (code: string, status: number, mensaje?: string) => (e: unknown) =>
  (e as { code: string }).code === code &&
  (e as { status: number }).status === status &&
  (mensaje === undefined || (e as Error).message === mensaje);

function contexto(): Contexto & { core: CoreFalso } {
  return { repo: crearRepositorioEnMemoria(HOY), core: new CoreFalso(), hoy: HOY, correlationId: "test-corr" };
}

test("tarifaVigente ignora una tarifa con vigenteDesde futuro y la toma cuando llega", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  await repo.guardarTarifa({ base: 3000, diaria: 300, sede: null, vigenteDesde: sumarDias(HOY, 3) });
  assert.deepEqual(await tarifaVigente(repo, HOY), { base: 5000, diaria: 500, sede: null, vigenteDesde: HOY });
  assert.equal((await tarifaVigente(repo, sumarDias(HOY, 3))).base, 3000);
});

test("la tarifa de una sede le gana a la global; las demás sedes siguen con la global", async () => {
  const repo = crearRepositorioEnMemoria(HOY);
  await repo.guardarTarifa({ base: 9000, diaria: 900, sede: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03", vigenteDesde: HOY });
  assert.equal((await tarifaVigente(repo, HOY, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03")).base, 9000);
  assert.equal((await tarifaVigente(repo, HOY, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01")).base, 5000);
});

test("calcularMulta: base + diaria × (días − 7), solo con 8 o más días (ejemplo de Backoffice: 8 días = 5500)", () => {
  const t = { base: 5000, diaria: 500 };
  assert.equal(calcularMulta(t, 7), 0);
  assert.equal(calcularMulta(t, 8), 5500);
  assert.equal(calcularMulta(t, 10), 6500);
  assert.equal(calcularMulta({ base: 1000.5, diaria: 0.25 }, 9), 1001);
});

test("pagar con saldo suficiente: cobrada con transactionId, comprobante y un solo débito 'penalty/{id}'", async () => {
  const ctx = contexto();
  ctx.core.saldos.set("u-ana", 10000);
  const recibo = await pagarSancion(ctx, S("SAN-00031"), "u-ana");
  const tx = "00000000-0000-4000-a000-000000000001";
  assert.deepEqual(recibo, { operacion: tx, penaltyId: S("SAN-00031"), penaltyCodigo: "SAN-00031", monto: 2500, metodo: "saldo", fecha: HOY });
  assert.deepEqual(ctx.core.debitos, [`penalty/${S("SAN-00031")}`]);
  const s = await ctx.repo.sancion(S("SAN-00031"));
  assert.equal(s?.estado, "cobrada");
  assert.equal(s?.fechaCobro, HOY);
  assert.equal(s?.transaccionId, tx);
  const notis = await ctx.repo.notificaciones("u-ana");
  assert.ok(notis.some((n) => n.cuerpo === "Registramos el pago de $2.500 por la multa SAN-00031."));
});

test("pagar dos veces → la segunda 409 ALREADY_PAID 'Esta multa ya fue abonada.' y un solo débito", async () => {
  const ctx = contexto();
  ctx.core.saldos.set("u-ana", 10000);
  await pagarSancion(ctx, S("SAN-00031"), "u-ana");
  await assert.rejects(pagarSancion(ctx, S("SAN-00031"), "u-ana"), rechazo("ALREADY_PAID", 409, "Esta multa ya fue abonada."));
  assert.deepEqual(ctx.core.debitos, [`penalty/${S("SAN-00031")}`]);
});

test("pagar dos veces a la vez → un solo débito, cobrada y ninguna respuesta 5xx", async () => {
  const ctx = contexto();
  ctx.core.saldos.set("u-ana", 10000);
  const resultados = await Promise.allSettled([
    pagarSancion(ctx, S("SAN-00031"), "u-ana"),
    pagarSancion(ctx, S("SAN-00031"), "u-ana"),
  ]);
  assert.deepEqual(ctx.core.debitos, [`penalty/${S("SAN-00031")}`]);
  assert.equal(ctx.core.saldos.get("u-ana"), 7500);
  assert.equal((await ctx.repo.sancion(S("SAN-00031")))?.estado, "cobrada");
  for (const r of resultados) {
    if (r.status === "rejected") assert.ok(r.reason.status < 500, `respuesta ${r.reason.status}`);
  }
  assert.ok(resultados.some((r) => r.status === "fulfilled"));
});

test("pagar sin saldo → 422 INSUFFICIENT_FUNDS (como el CORE) y la sanción sigue pendiente", async () => {
  const ctx = contexto();
  await assert.rejects(
    pagarSancion(ctx, S("SAN-00031"), "u-ana"),
    rechazo("INSUFFICIENT_FUNDS", 422, "No tenés saldo suficiente en tu cuenta UADEnet para pagar esta multa."),
  );
  assert.equal((await ctx.repo.sancion(S("SAN-00031")))?.estado, "pendiente");
});

test("pagar con CORE caído → 503 CORE_UNAVAILABLE y la sanción sigue pendiente", async () => {
  const ctx = contexto();
  ctx.core.saldos.set("u-ana", 10000);
  ctx.core.caido = true;
  await assert.rejects(
    pagarSancion(ctx, S("SAN-00031"), "u-ana"),
    rechazo("CORE_UNAVAILABLE", 503, "No pudimos procesar el pago en este momento. Intentá de nuevo en unos minutos."),
  );
  assert.equal((await ctx.repo.sancion(S("SAN-00031")))?.estado, "pendiente");
});

test("sanción ajena → 404 NOT_FOUND al verla y al pagarla, sin débito", async () => {
  const ctx = contexto();
  ctx.core.saldos.set("u-martin", 10000);
  await assert.rejects(obtenerSancion(ctx, S("SAN-00031"), "u-martin"), rechazo("NOT_FOUND", 404, "No encontramos esa sanción."));
  await assert.rejects(pagarSancion(ctx, S("SAN-00031"), "u-martin"), rechazo("NOT_FOUND", 404, "No encontramos esa sanción."));
  assert.deepEqual(ctx.core.debitos, []);
  assert.equal((await obtenerSancion(ctx, S("SAN-00031"), "u-ana")).estudiante.nombre, "Ana García");
});
