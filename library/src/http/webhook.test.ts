import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { almacenEnMemoria } from "../datos/archivos.js";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import type { Repositorio } from "../datos/repositorio.js";
import { CoreFalso } from "../integracion/core.js";
import { crearLogger } from "../log.js";
import { tarifaVigente } from "../servicios/sanciones.js";
import { crearApp } from "./app.js";

/* Eventos del Backoffice entregados por el CORE por webhook (contrato §10.4), con envelope y firma HMAC. */
const HOY = "2026-08-26";
const SECRETO = "secreto-de-la-suscripcion";
const SEDE = "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a03";
let repo: Repositorio;
let api: Server;
let base = "";

const envelope = (data: object, eventType = "backoffice.rate.changed.v1", eventId = randomUUID()) => ({
  specVersion: "1.0", eventId, eventType, source: "backoffice", occurredAt: "2026-08-26T12:00:00Z",
  subject: "rate/LIBRARY_LATE_FEE", correlationId: randomUUID(), causationId: null, actor: { type: "service", id: "backoffice-service" }, data,
});
const tarifa = (o: object = {}) => ({ rateType: "LIBRARY_LATE_FEE", amount: "7000.00", baseAmount: "7000.00", dailyAmount: "700.00", currency: "ARS", effectiveFrom: `${HOY}T03:00:00Z`, siteId: SEDE, ...o });
const firmar = (cuerpo: string, secreto = SECRETO) => `sha256=${createHmac("sha256", secreto).update(cuerpo).digest("hex")}`;

function enviar(ev: object, opciones: { firma?: string; idHeader?: string } = {}) {
  const cuerpo = JSON.stringify(ev);
  return fetch(`${base}/internal/v1/eventos`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-uadenet-signature": opciones.firma ?? firmar(cuerpo), "x-uadenet-event-id": opciones.idHeader ?? (ev as { eventId: string }).eventId },
    body: cuerpo,
  });
}

before(async () => {
  repo = crearRepositorioEnMemoria(HOY);
  const log = crearLogger();
  log.level = "silent";
  const app = crearApp({ repo, core: new CoreFalso(), archivos: almacenEnMemoria(), gatewayKey: "k", webhookSecretos: ["otro", SECRETO], hoy: () => HOY, log });
  api = app.listen(0, "127.0.0.1");
  await new Promise((r) => api.once("listening", r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
after(() => { api.close(); });

describe("webhook de eventos del CORE", () => {
  test("verificación de la suscripción: devuelve el challenge", async () => {
    const r = await fetch(`${base}/internal/v1/eventos?topic=backoffice.rate.changed.v1&challenge=abc123`);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "abc123");
    assert.equal((await fetch(`${base}/internal/v1/eventos?topic=otro.evento.v1&challenge=x`)).status, 404);
  });

  test("evento firmado → 200 aplicado y la tarifa de la sede queda vigente", async () => {
    const r = await enviar(envelope(tarifa()));
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { status: string }).status, "aplicado");
    assert.deepEqual(await tarifaVigente(repo, HOY, SEDE), { base: 7000, diaria: 700, sede: SEDE, vigenteDesde: HOY });
  });

  test("la reentrega del mismo eventId → 200 duplicado, sin repetir el efecto", async () => {
    const ev = envelope(tarifa({ amount: "8000.00", baseAmount: "8000.00" }));
    assert.equal(((await (await enviar(ev)).json()) as { status: string }).status, "aplicado");
    await repo.guardarTarifa({ base: 1, diaria: 1, sede: SEDE, vigenteDesde: HOY }); // si se reaplicara, volvería a 8000
    assert.equal(((await (await enviar(ev)).json()) as { status: string }).status, "duplicado");
    assert.equal((await tarifaVigente(repo, HOY, SEDE)).base, 1);
  });

  test("firma inválida, de otro secreto o ausente → 401; el efecto no se aplica", async () => {
    const ev = envelope(tarifa({ amount: "9999.00", baseAmount: "9999.00" }));
    for (const firma of ["sha256=" + "0".repeat(64), firmar(JSON.stringify(ev), "secreto-ajeno"), ""]) {
      const r = await enviar(ev, { firma });
      assert.equal(r.status, 401);
    }
    assert.notEqual((await tarifaVigente(repo, HOY, SEDE)).base, 9999);
  });

  test("envelope inválido o eventId distinto del header → 400 (el CORE no reintenta)", async () => {
    assert.equal((await enviar(envelope(tarifa({ currency: "USD" })))).status, 400);
    assert.equal((await enviar(envelope(tarifa()), { idHeader: randomUUID() })).status, 400);
  });

  test("ubicación por webhook → aplicada", async () => {
    const r = await enviar(envelope({ locationId: "loc-1", siteId: SEDE, name: "Biblioteca - PB", capacity: 80, status: "ACTIVE" }, "backoffice.location.upserted.v1"));
    assert.equal(r.status, 200);
    assert.ok((await repo.ubicaciones()).some((u) => u.locationId === "loc-1"));
  });
});

test("sin secretos configurados → 503 (webhook desactivado)", async () => {
  const log = crearLogger();
  log.level = "silent";
  const app = crearApp({ repo: crearRepositorioEnMemoria(HOY), core: new CoreFalso(), archivos: almacenEnMemoria(), gatewayKey: "k", hoy: () => HOY, log });
  const s = app.listen(0, "127.0.0.1");
  await new Promise((r) => s.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/internal/v1/eventos`, { method: "POST", body: "{}" });
  assert.equal(r.status, 503);
  s.close();
});
