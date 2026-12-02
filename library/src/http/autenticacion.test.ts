import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import express from "express";
import { almacenEnMemoria } from "../datos/archivos.js";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import { CoreFalso } from "../integracion/core.js";
import { VerificadorJwt } from "../integracion/jwks.js";
import { crearLogger } from "../log.js";
import { crearApp } from "./app.js";

/* CORE falso que publica un JWKS, y una Biblioteca que acepta su JWT (como el Gateway real) y la clave del simulado. */
const HOY = "2026-08-26";
const ISS = "https://core.test";
const CLAVE = "clave-del-gateway-simulado";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otra = generateKeyPairSync("rsa", { modulusLength: 2048 });
let pedidosJwks = 0;
let jwksServer: Server;
let api: Server;
let base = "";

function jwt(claims: Record<string, unknown>, opciones: { clave?: KeyObject; kid?: string; alg?: string } = {}) {
  const ahora = Math.floor(Date.now() / 1000);
  const header = { alg: opciones.alg ?? "RS256", kid: opciones.kid ?? "k1", typ: "JWT" };
  const cuerpo = { iss: ISS, aud: "uadenet", iat: ahora, exp: ahora + 900, ...claims };
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const datos = `${b64(header)}.${b64(cuerpo)}`;
  return `${datos}.${sign("RSA-SHA256", Buffer.from(datos), opciones.clave ?? privateKey).toString("base64url")}`;
}

before(async () => {
  const core = express();
  core.get("/.well-known/jwks.json", (_req, res) => {
    pedidosJwks++;
    res.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" }] });
  });
  jwksServer = core.listen(0, "127.0.0.1");
  await new Promise((r) => jwksServer.once("listening", r));
  const verificadorJwt = new VerificadorJwt({ jwksUrl: `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}/.well-known/jwks.json`, issuer: ISS, audience: "uadenet" });
  const log = crearLogger();
  log.level = "silent";
  const app = crearApp({ repo: crearRepositorioEnMemoria(HOY), core: new CoreFalso(), archivos: almacenEnMemoria(), gatewayKey: CLAVE, verificadorJwt, hoy: () => HOY, log });
  api = app.listen(0, "127.0.0.1");
  await new Promise((r) => api.once("listening", r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
after(() => { api.close(); jwksServer.close(); });

const get = (ruta: string, headers: Record<string, string>) => fetch(base + ruta, { headers });
const bearer = (t: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${t}`, ...extra });

describe("autenticación con el JWT del CORE real (JWKS)", () => {
  test("STUDENT con JWT válido entra por /api/v1/* (path reescrito por el Gateway) y por /api/v1/library/*", async () => {
    const t = jwt({ sub: "u-ana", roles: ["STUDENT"] });
    assert.equal((await get("/api/v1/books", bearer(t))).status, 200);
    assert.equal((await get("/api/v1/library/books", bearer(t))).status, 200);
  });

  test("las claves se cachean: varios pedidos, un solo GET al JWKS", async () => {
    const antes = pedidosJwks;
    const t = jwt({ sub: "u-ana", roles: ["STUDENT"] });
    for (let i = 0; i < 3; i++) await get("/api/v1/books", bearer(t));
    assert.equal(pedidosJwks, antes);
  });

  test("LIBRARIAN (mayúscula) entra a rutas de bibliotecario; STUDENT recibe 403", async () => {
    assert.equal((await get("/api/v1/indicators", bearer(jwt({ sub: "u-laura", roles: ["LIBRARIAN"] })))).status, 200);
    assert.equal((await get("/api/v1/indicators", bearer(jwt({ sub: "u-ana", roles: ["STUDENT"] })))).status, 403);
  });

  test("token vencido, de otra audiencia, de otro emisor o firmado con otra clave → 401", async () => {
    const ahora = Math.floor(Date.now() / 1000);
    const malos = [
      jwt({ sub: "u-ana", roles: ["STUDENT"], exp: ahora - 120 }),
      jwt({ sub: "u-ana", roles: ["STUDENT"], aud: "otro" }),
      jwt({ sub: "u-ana", roles: ["STUDENT"], iss: "https://otro-core" }),
      jwt({ sub: "u-ana", roles: ["STUDENT"] }, { clave: otra.privateKey }),
      jwt({ sub: "u-ana", roles: ["STUDENT"] }, { kid: "kid-inventado" }),
      "no.es-un.jwt",
    ];
    for (const t of malos) {
      const r = await get("/api/v1/books", bearer(t));
      assert.equal(r.status, 401);
      assert.equal(((await r.json()) as { code: string }).code, "UNAUTHENTICATED");
    }
  });

  test("X-User-Id del Gateway distinto del sub del token → 401", async () => {
    const r = await get("/api/v1/books", bearer(jwt({ sub: "u-ana", roles: ["STUDENT"] }), { "x-user-id": "u-otro" }));
    assert.equal(r.status, 401);
  });

  test("token de servicio (sin roles de persona) → 403", async () => {
    assert.equal((await get("/api/v1/books", bearer(jwt({ sub: "service:analytics", permissions: ["events:publish"] })))).status, 403);
  });
});

describe("GET /me", () => {
  test("persona conocida: nombre y legajo del Backoffice, rol del token", async () => {
    const r = await get("/api/v1/me", bearer(jwt({ sub: "u-ana", roles: ["STUDENT"] })));
    assert.equal(r.status, 200);
    const me = (await r.json()) as { id: string; name: string; role: string; studentId: string };
    assert.deepEqual([me.id, me.name, me.role], ["u-ana", "Ana García", "student"]);
    assert.ok(me.studentId);
  });

  test("persona que el Backoffice no conoce: datos mínimos con el rol del token", async () => {
    const me = (await (await get("/api/v1/me", bearer(jwt({ sub: "3f8b39be-4050-4e3f-95d0-b6ed6c12ce9f", roles: ["LIBRARIAN"] })))).json()) as { name: string; role: string; label: string };
    assert.deepEqual([me.name, me.role, me.label], ["Usuario de UADEnet", "librarian", "Bibliotecaria"]);
  });
});

describe("Gateway simulado (X-Gateway-Key) y headers sueltos", () => {
  let simulado: Server;
  let urlSimulado = "";
  before(async () => {
    const log = crearLogger();
    log.level = "silent";
    // Sin JWKS: el modo simulado (local/demo).
    simulado = crearApp({ repo: crearRepositorioEnMemoria(HOY), core: new CoreFalso(), archivos: almacenEnMemoria(), gatewayKey: CLAVE, hoy: () => HOY, log }).listen(0, "127.0.0.1");
    await new Promise((r) => simulado.once("listening", r));
    urlSimulado = `http://127.0.0.1:${(simulado.address() as AddressInfo).port}`;
  });
  after(() => { simulado.close(); });

  test("sin JWKS, con la clave entra; roles en minúscula o mayúscula", async () => {
    for (const roles of ["student", "STUDENT"]) {
      const r = await fetch(urlSimulado + "/api/v1/library/books", { headers: { "x-gateway-key": CLAVE, "x-user-id": "u-ana", "x-user-roles": roles } });
      assert.equal(r.status, 200);
    }
  });

  test("con JWKS configurado, la clave del simulado no alcanza: sin JWT → 401 (W-24)", async () => {
    const r = await get("/api/v1/library/books", { "x-gateway-key": CLAVE, "x-user-id": "u-x", "x-user-roles": "librarian" });
    assert.equal(r.status, 401);
    assert.equal(((await r.json()) as { code: string }).code, "GATEWAY_REQUIRED");
  });

  test("headers de identidad sin clave ni token → 401 GATEWAY_REQUIRED", async () => {
    const r = await get("/api/v1/books", { "x-user-id": "u-ana", "x-user-roles": "STUDENT" });
    assert.equal(r.status, 401);
    assert.equal(((await r.json()) as { code: string }).code, "GATEWAY_REQUIRED");
  });
});

describe("firma del Gateway real (X-Core-Signature)", () => {
  const SECRETO = "secreto-del-gateway";
  const PREFIJO = "/uade-net/biblioteca-api";
  let firmado: Server;
  let url = "";
  before(async () => {
    const verificadorJwt = new VerificadorJwt({ jwksUrl: `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}/.well-known/jwks.json`, issuer: ISS, audience: "uadenet" });
    const log = crearLogger();
    log.level = "silent";
    const app = crearApp({ repo: crearRepositorioEnMemoria(HOY), core: new CoreFalso(), archivos: almacenEnMemoria(), gatewayKey: CLAVE, verificadorJwt,
      firmaGateway: { secreto: SECRETO, prefijo: PREFIJO }, hoy: () => HOY, log });
    firmado = app.listen(0, "127.0.0.1");
    await new Promise((r) => firmado.once("listening", r));
    url = `http://127.0.0.1:${(firmado.address() as AddressInfo).port}`;
  });
  after(() => { firmado.close(); });

  const firmar = (metodo: string, ruta: string, sub: string, corr: string, ts: string, secreto = SECRETO) =>
    createHmac("sha256", secreto).update([metodo, PREFIJO + ruta, sub, corr, ts].join("\n")).digest("hex");
  const pedido = (ruta: string, o: { ts?: string; firma?: string; sub?: string } = {}) => {
    const sub = o.sub ?? "u-ana";
    const corr = "8c2d4e6f-1a3b-4c5d-9e7f-0a1b2c3d4e5f";
    const ts = o.ts ?? String(Date.now());
    return fetch(url + ruta + "?q=algoritmos", { headers: {
      authorization: `Bearer ${jwt({ sub, roles: ["STUDENT"] })}`, "x-user-id": sub, "x-correlation-id": corr, "x-core-timestamp": ts,
      "x-core-signature": o.firma ?? firmar("GET", ruta, sub, corr, ts),
    } });
  };

  test("firma correcta (ruta con el prefijo público, sin query) → 200", async () => {
    assert.equal((await pedido("/api/v1/books")).status, 200);
  });

  test("firma con otro secreto, ausente o con timestamp de hace más de 5 minutos → 401", async () => {
    const viejo = String(Date.now() - 6 * 60 * 1000);
    for (const o of [{ firma: "a".repeat(64) }, { firma: "" }, { ts: viejo, firma: undefined }]) {
      const r = await pedido("/api/v1/books", o);
      assert.equal(r.status, 401);
      assert.equal(((await r.json()) as { code: string }).code, "INVALID_GATEWAY_SIGNATURE");
    }
  });

  test("la clave del Gateway simulado no reemplaza al JWT firmado → 401 (W-24)", async () => {
    assert.equal((await fetch(url + "/api/v1/library/books", { headers: { "x-gateway-key": CLAVE, "x-user-id": "u-ana", "x-user-roles": "librarian" } })).status, 401);
  });
});

describe("VerificadorJwt sin emisor o audiencia (W-52)", () => {
  test("no se puede crear: el arranque falla en vez de aceptar cualquier emisor", () => {
    assert.throws(() => new VerificadorJwt({ jwksUrl: "http://x/jwks", issuer: "", audience: "uadenet" }), /issuer/);
    assert.throws(() => new VerificadorJwt({ jwksUrl: "http://x/jwks", issuer: ISS, audience: "" }), /audience/);
  });
});
