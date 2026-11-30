import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import express from "express";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import { buscarSede, fechaEnZona, fijarSedes, SEDES_RESPALDO } from "../dominio/reglas.js";
import { sincronizarTarifas, tarifaVigente } from "../servicios/sanciones.js";
import { sincronizarSedes } from "../servicios/sedes.js";
import { BackofficeHttp, BackofficeNoDisponible } from "./backoffice-http.js";
import { ClienteServicio } from "./servicio.js";

/* Backoffice falso con las respuestas de openapi-internas.yaml (G8). El token lo emite el CORE. */
const MON = "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01";
const NUEVA = "0c6f4b52-7e1a-4d2b-8c3e-5a9b1d2e3f40";
const HOY = "2026-11-09";
const recibido: string[] = [];
let modo = "ok";
let server: Server;
let backoffice: BackofficeHttp;

const site = (siteId: string, name: string, status = "ACTIVE") => ({
  siteId, code: name.slice(0, 3).toUpperCase(), name, address: "Calle 1", city: "CABA", province: null, country: "AR",
  timezone: "America/Argentina/Buenos_Aires", status, locationCount: 2, updatedAt: "2026-11-01T12:00:00Z",
});
const rate = (component: string, amount: string, siteId: string | null, effectiveFrom = "2026-11-01T03:00:00Z") => ({
  rateId: "r", rateType: "LIBRARY_LATE_FEE", component, siteId, amount, currency: "ARS", effectiveFrom, effectiveTo: null, status: "VIGENTE",
});

before(async () => {
  const app = express();
  app.post("/internal/v1/service-auth/token", (_req, res) => { res.json({ accessToken: "tok", expiresIn: 900 }); });
  app.use((req, res, next) => {
    recibido.push(req.originalUrl);
    if (modo === "caido") { res.status(503).json({ code: "UNAVAILABLE" }); return; }
    if (req.header("authorization") !== "Bearer tok") { res.status(401).json({ code: "UNAUTHORIZED" }); return; }
    next();
  });
  // Dos paginas, para probar que se recorre el cursor.
  app.get("/internal/v1/sites", (req, res) => {
    if (!req.query.cursor) res.json({ items: [site(MON, "Monserrat")], nextCursor: "p2" });
    else res.json({ items: [site(NUEVA, "Lomas"), site("9d2e1f30-0000-4000-8000-000000000009", "Cerrada", "INACTIVE")], nextCursor: null });
  });
  app.get("/internal/v1/users/:id", (req, res) => {
    if (modo === "sin-permiso") { res.status(403).json({ code: "FORBIDDEN", detail: "Falta backoffice:people:read" }); return; }
    if (req.params.id !== "u-ana") { res.status(404).json({ code: "USER_NOT_FOUND" }); return; }
    res.json({
      userId: "u-ana", email: "ana.garcia@uade.edu.ar", firstName: "Ana", lastName: "García", documentId: "41.222.333",
      fileNumber: "000123", roles: ["STUDENT"], status: "ACTIVE", siteId: MON, careers: [],
    });
  });
  app.get("/internal/v1/rates/library-late-fee", (req, res) => {
    if (modo === "sin-tarifa") { res.status(404).json({ code: "RATE_NOT_FOUND" }); return; }
    const propia = req.query.siteId === NUEVA;
    const sede = propia ? NUEVA : null;
    res.json({ base: rate("BASE", propia ? "7000.00" : "5000.00", sede), daily: rate("DAILY", propia ? "700.00" : "500.00", sede) });
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cliente = new ClienteServicio({ tokenUrl: url, clientId: "library-service", clientSecret: "s", timeoutMs: 500 });
  backoffice = new BackofficeHttp({ url, cliente, candidatos: async () => ["u-ana", "u-desconocido"] });
});
after(() => { server.close(); fijarSedes(SEDES_RESPALDO); });
beforeEach(() => { modo = "ok"; recibido.length = 0; });

describe("Backoffice (lecturas internas)", () => {
  test("sedes: recorre las páginas y conserva las dadas de baja como inactivas", async () => {
    const sedes = await backoffice.sedes("c");
    assert.deepEqual(sedes.map((s) => [s.nombre, s.activa]), [["Monserrat", true], ["Lomas", true], ["Cerrada", false]]);
    assert.ok(recibido.some((r) => r.includes("cursor=p2")));
  });

  test("sincronizar sedes: una sede nueva del Backoffice queda disponible para cargar stock", async () => {
    const repo = crearRepositorioEnMemoria(HOY);
    assert.equal(await sincronizarSedes(repo, backoffice, "c"), 3);
    assert.equal(buscarSede(NUEVA)?.nombre, "Lomas");
    assert.equal(buscarSede("9d2e1f30-0000-4000-8000-000000000009")?.activa, false);
  });

  test("personas: UserDetail → lector (nombre, legajo, DNI y sede)", async () => {
    const [l] = await backoffice.lectores(["u-ana", "u-ana"], "c");
    assert.deepEqual([l.nombre, l.legajo, l.dni, l.rol, l.sedeDefault, l.iniciales], ["Ana García", "000123", "41.222.333", "estudiante", MON, "AG"]);
    assert.ok(recibido.includes("/internal/v1/users/u-ana"));
  });

  test("personas: un 404 no rompe la lista y la búsqueda filtra por DNI entre quienes tienen préstamos", async () => {
    assert.equal((await backoffice.lectores(["u-desconocido"], "c")).length, 0);
    assert.deepEqual((await backoffice.buscarLectores("41.222", "c")).map((l) => l.id), ["u-ana"]);
  });

  test("multa: base + diaria de la sede, con effectiveFrom date-time pasado a día de Buenos Aires", async () => {
    const t = await backoffice.tarifaMulta(NUEVA, "c");
    assert.deepEqual(t, { base: 7000, diaria: 700, sede: NUEVA, vigenteDesde: "2026-11-01" });
    assert.ok(recibido.includes(`/internal/v1/rates/library-late-fee?siteId=${NUEVA}`));
  });

  test("sincronizar tarifas: guarda la global y la propia de la sede, sin duplicar", async () => {
    const repo = crearRepositorioEnMemoria(HOY);
    await sincronizarSedes(repo, backoffice, "c");
    assert.equal(await sincronizarTarifas(repo, backoffice, "c"), 2);
    assert.equal(await sincronizarTarifas(repo, backoffice, "c"), 0);
    assert.deepEqual(await tarifaVigente(repo, HOY, NUEVA), { base: 7000, diaria: 700, sede: NUEVA, vigenteDesde: "2026-11-01" });
  });

  test("ficha sin permiso (403) → BackofficeNoDisponible, así los listados muestran «no disponible»", async () => {
    modo = "sin-permiso";
    await assert.rejects(backoffice.lectores(["u-otro"], "c"), BackofficeNoDisponible);
  });

  test("multa: 404 (sin tarifa vigente) → undefined; 5xx → BackofficeNoDisponible", async () => {
    modo = "sin-tarifa";
    assert.equal(await backoffice.tarifaMulta(null, "c"), undefined);
    modo = "caido";
    await assert.rejects(backoffice.sedes("c"), BackofficeNoDisponible);
  });
});

test("fechaEnZona: date-time con zona → día de Buenos Aires; fecha sola tal cual; inválidas → undefined", () => {
  assert.equal(fechaEnZona("2026-11-01T03:00:00Z"), "2026-11-01");
  assert.equal(fechaEnZona("2026-11-01T02:59:00Z"), "2026-10-31");
  assert.equal(fechaEnZona("2026-11-01T00:00:00-03:00"), "2026-11-01");
  assert.equal(fechaEnZona("2026-11-01"), "2026-11-01");
  for (const f of ["2026-02-31", "21/10/2026", "2026-11-01T10:00:00"]) assert.equal(fechaEnZona(f), undefined);
});
