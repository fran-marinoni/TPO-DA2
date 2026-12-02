import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import express from "express";
import { CoreHttp, CoreNoDisponible, EventoRechazado, SaldoInsuficiente, SinBilletera, type EventoUadenet } from "./core.js";
import { ClienteServicio } from "./servicio.js";

/* CORE falso con el contrato real: token de servicio, Idempotency-Key, problem+json. */
const recibido: { ruta: string; headers: Record<string, unknown>; body: unknown }[] = [];
let modo = "ok";
let tokensEmitidos = 0;
let tokenVigente = "";
let server: Server;
let core: CoreHttp;

before(async () => {
  const app = express();
  app.use(express.json());
  app.post("/internal/v1/service-auth/token", (req, res) => {
    if (req.body?.clientId !== "library-service" || req.body?.clientSecret !== "secreto") {
      res.status(401).json({ code: "AUTH_INVALID_CLIENT" });
      return;
    }
    tokenVigente = `tok-${++tokensEmitidos}`;
    res.json({ accessToken: tokenVigente, expiresIn: 900, tokenType: "Bearer" });
  });
  app.use((req, res, next) => {
    recibido.push({ ruta: req.originalUrl, headers: req.headers, body: req.body });
    if (req.header("authorization") !== `Bearer ${tokenVigente}`) {
      res.status(401).json({ code: "UNAUTHORIZED" });
      return;
    }
    next();
  });
  app.get("/internal/v1/wallet-transactions/by-reference", (_req, res) => {
    if (modo === "timeout-entro" || modo === "5xx-entro") res.json({ transactionId: "tx-reconciliado", status: "POSTED" });
    else res.status(404).json({ code: "WALLET_TRANSACTION_NOT_FOUND" });
  });
  app.post("/internal/v1/wallets/:id/debits", async (_req, res) => {
    if (modo === "sin-saldo") res.status(422).json({ code: "WALLET_INSUFFICIENT_FUNDS" });
    else if (modo === "sin-billetera") res.status(404).json({ code: "WALLET_NOT_FOUND" });
    else if (modo === "duplicado") res.status(409).json({ code: "DUPLICATE_REFERENCE", transactionId: "tx-previo" });
    else if (modo === "5xx" || modo === "5xx-entro") res.status(503).json({ code: "X" });
    else if (modo === "timeout-entro") await new Promise((r) => setTimeout(r, 400));
    else if (modo === "vencido") { tokenVigente = "rotado"; res.status(401).json({ code: "UNAUTHORIZED" }); }
    else res.status(201).json({ transactionId: "tx-1", status: "POSTED", balanceAfter: "0.00" });
  });
  app.post("/internal/v1/events", (_req, res) => {
    if (modo === "evento-invalido") res.status(400).json({ code: "EVENT_SCHEMA_INVALID" });
    else res.status(202).json({ eventId: "x", status: "ACCEPTED" });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cliente = new ClienteServicio({ tokenUrl: url, clientId: "library-service", clientSecret: "secreto", timeoutMs: 200 });
  core = new CoreHttp({ url, cliente }, { lectores: async () => [], buscarLectores: async () => [] });
});
after(() => { server.close(); });
beforeEach(() => { modo = "ok"; });

const evento: EventoUadenet = {
  specVersion: "1.0", eventId: "3f8b39be-4050-4e3f-95d0-b6ed6c12ce9f", eventType: "library.penalty.applied.v1", source: "library",
  occurredAt: "2026-11-06T12:00:00.000Z", subject: "user/u-ana", correlationId: "8a3c4e44-2d4b-4b52-9a07-0a3b6a1f2c11",
  causationId: null, actor: { type: "service", id: "library-service" },
  data: { userId: "u-ana", loanId: "l-1", daysLate: 9, amount: "2500.00", currency: "ARS" },
};

describe("CoreHttp (contrato del CORE real)", () => {
  test("debitar: Bearer de servicio, Idempotency-Key = sanción y body del contrato", async () => {
    const r = await core.debitar("u-ana", 2500, "pen-1", "job-6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b", { loanId: "l-1", codigo: "SAN-00031" });
    assert.deepEqual(r, { transaccion: "tx-1" });
    const ult = recibido.at(-1)!;
    assert.equal(ult.ruta, "/internal/v1/wallets/u-ana/debits");
    assert.equal(ult.headers.authorization, `Bearer ${tokenVigente}`);
    assert.equal(ult.headers["idempotency-key"], "pen-1");
    assert.equal(ult.headers["x-service-name"], "library-service");
    // I-11: el CORE copia este header al correlationId de su evento de billetera, que tiene que ser UUID.
    assert.equal(ult.headers["x-correlation-id"], "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b");
    assert.equal(ult.headers["x-service-key"], undefined);
    assert.deepEqual(ult.body, {
      amount: "2500.00", currency: "ARS", concept: "LIBRARY_FINE", sourceModule: "library", externalReference: "penalty/pen-1",
      description: "Multa de biblioteca SAN-00031", metadata: { penaltyId: "pen-1", loanId: "l-1" },
    });
  });

  test("el token se reusa entre pedidos y se renueva solo ante un 401", async () => {
    const antes = tokensEmitidos;
    await core.debitar("u-ana", 1, "pen-a", "c");
    await core.debitar("u-ana", 1, "pen-b", "c");
    assert.equal(tokensEmitidos, antes, "no pide token nuevo mientras el vigente sirve");
    modo = "vencido";
    await core.debitar("u-ana", 1, "pen-c", "c").catch(() => undefined);
    assert.equal(tokensEmitidos, antes + 1, "ante 401 pide otro y reintenta una vez");
  });

  test("422 WALLET_INSUFFICIENT_FUNDS → SaldoInsuficiente; 404 WALLET_NOT_FOUND → SinBilletera", async () => {
    modo = "sin-saldo";
    await assert.rejects(core.debitar("u-ana", 2500, "pen-2", "c"), SaldoInsuficiente);
    modo = "sin-billetera";
    await assert.rejects(core.debitar("u-ana", 2500, "pen-2", "c"), SinBilletera);
  });

  test("409 DUPLICATE_REFERENCE → adopta el transactionId del cobro existente", async () => {
    modo = "duplicado";
    assert.deepEqual(await core.debitar("u-ana", 2500, "pen-3", "c"), { transaccion: "tx-previo" });
  });

  test("timeout o 5xx: si by-reference muestra que el débito entró, se adopta; si no, CoreNoDisponible", async () => {
    modo = "timeout-entro";
    assert.deepEqual(await core.debitar("u-ana", 2500, "pen-4", "c"), { transaccion: "tx-reconciliado" });
    modo = "5xx-entro";
    assert.deepEqual(await core.debitar("u-ana", 2500, "pen-4", "c"), { transaccion: "tx-reconciliado" });
    modo = "5xx";
    await assert.rejects(core.debitar("u-ana", 2500, "pen-5", "c"), CoreNoDisponible);
  });

  test("publicarEvento manda el envelope con Idempotency-Key = eventId; 4xx → EventoRechazado", async () => {
    await core.publicarEvento(evento, evento.correlationId);
    const ult = recibido.at(-1)!;
    assert.equal(ult.ruta, "/internal/v1/events");
    assert.equal(ult.headers["idempotency-key"], evento.eventId);
    assert.deepEqual(ult.body, evento);
    modo = "evento-invalido";
    await assert.rejects(core.publicarEvento(evento, evento.correlationId), EventoRechazado);
  });

  test("credenciales inválidas → CoreNoDisponible con el motivo", async () => {
    const malo = new ClienteServicio({ tokenUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, clientId: "library-service", clientSecret: "mal" });
    await assert.rejects(malo.pedir("GET", "http://127.0.0.1:1/x", { correlationId: "c" }), /rechazó las credenciales/);
  });
});
