import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import jwt from "jsonwebtoken";
import { crearApp } from "./app.js";
import { leerClientes } from "./auth.js";

const JWT = "secreto-de-prueba", GW = "gw-key", ORIGEN = "http://localhost:3000";
const CLIENTES = leerClientes("library-service:secreto-lib");
let core: Server, lib: Server, base: string;
let libUrl: string;
let golpes = 0;
let tokenServicio = "";

const escuchar = (app: express.Express) =>
  new Promise<Server>((ok) => { const s = app.listen(0, "127.0.0.1", () => ok(s)); });
const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

before(async () => {
  // Biblioteca simulada: devuelve los headers recibidos.
  const falsa = express();
  falsa.use(express.text({ type: "*/*" }));
  falsa.use((req, res) => {
    golpes++;
    if (req.path.endsWith("/conflicto")) { res.status(409).json({ code: "ALREADY_PAID", message: "Esta multa ya fue abonada." }); return; }
    res.status(200).json({ method: req.method, url: req.originalUrl, headers: req.headers, body: req.body });
  });
  lib = await escuchar(falsa);
  libUrl = url(lib);
  core = await escuchar(crearApp({ jwtSecret: JWT, gatewayKey: GW, serviceClients: CLIENTES, libraryUrl: libUrl, frontendOrigin: ORIGEN }));
  base = url(core);
  const r = await fetch(`${base}/internal/v1/service-auth/token`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: "library-service", clientSecret: "secreto-lib" }),
  });
  tokenServicio = ((await r.json()) as any).accessToken;
});
after(() => { core.close(); lib.close(); });

const login = async (email: string, password = "uade1234") => {
  const r = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }),
  });
  return { status: r.status, body: (await r.json()) as any };
};
const tokenDe = async (email: string) => (await login(email)).body.token as string;
/** Token de servicio de library-service, como lo pide la Biblioteca al CORE. */
const interno = () => ({ authorization: `Bearer ${tokenServicio}`, "content-type": "application/json" });


test("crearApp falla cerrado si falta una clave", () => {
  assert.throws(() => crearApp({ jwtSecret: "", gatewayKey: GW, serviceClients: CLIENTES, libraryUrl: libUrl, frontendOrigin: ORIGEN }));
  assert.throws(() => crearApp({ jwtSecret: JWT, gatewayKey: "", serviceClients: CLIENTES, libraryUrl: libUrl, frontendOrigin: ORIGEN }));
  assert.throws(() => crearApp({ jwtSecret: JWT, gatewayKey: GW, serviceClients: {}, libraryUrl: libUrl, frontendOrigin: ORIGEN }));
});

test("login con mail no @uade.edu.ar → 400 con 'Usá tu mail institucional @uade.edu.ar.'", async () => {
  const r = await login("ana@gmail.com");
  assert.equal(r.status, 400);
  assert.equal(r.body.message, "Usá tu mail institucional @uade.edu.ar.");
});

test("login: mail vacío, contraseña vacía y credenciales incorrectas", async () => {
  assert.equal((await login("")).body.message, "Ingresá tu mail institucional.");
  assert.equal((await login("ana.garcia@uade.edu.ar", "")).body.message, "Ingresá tu contraseña.");
  const r = await login("ana.garcia@uade.edu.ar", "mala");
  assert.equal(r.status, 401);
  assert.equal(r.body.message, "El mail o la contraseña no son correctos.");
});

test("login correcto devuelve token y user.role 'student' para ana", async () => {
  const r = await login("ana.garcia@uade.edu.ar");
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, "student");
  assert.equal(r.body.user.id, "u-ana");
  const p = jwt.verify(r.body.token, JWT) as jwt.JwtPayload;
  assert.deepEqual(p.roles, ["student"]);
  assert.deepEqual(p.permissions, ["library:read", "library:loan", "library:pay"]);
});

test("billetera de ana: 2500.00 ARS (alcanza para una sola multa de la demo)", async () => {
  const t = await tokenDe("ana.garcia@uade.edu.ar");
  const r = await fetch(`${base}/api/v1/wallets/me`, { headers: { authorization: `Bearer ${t}` } });
  assert.deepEqual(await r.json(), { balance: "2500.00", currency: "ARS" });
});

test("carga de saldo: acredita con mock-approved, es idempotente por clave y mock-rejected no acredita", async () => {
  const t = await tokenDe("camila.ruiz@uade.edu.ar");
  const cargar = (clave: string, body: object) => fetch(`${base}/api/v1/wallets/me/top-ups`, {
    method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json", "idempotency-key": clave },
    body: JSON.stringify(body),
  });
  const a = await cargar("c1", { amount: "100.00", currency: "ARS" });
  assert.equal(a.status, 201);
  assert.equal(((await a.json()) as any).balanceAfter, "100.00");
  assert.equal(((await (await cargar("c1", { amount: "100.00", currency: "ARS" })).json()) as any).balanceAfter, "100.00");
  assert.equal((await cargar("c1", { amount: "200.00", currency: "ARS" })).status, 409);
  const rechazada = (await (await cargar("c2", { amount: "50.00", currency: "ARS", paymentMethodToken: "mock-rejected" })).json()) as any;
  assert.deepEqual([rechazada.status, rechazada.balanceAfter], ["REJECTED", "100.00"]);
});

test("gateway sin token → 401 INVALID_TOKEN; con token vencido → 401", async () => {
  const sin = await fetch(`${base}/api/v1/library/books`);
  assert.equal(sin.status, 401);
  assert.equal(((await sin.json()) as any).code, "INVALID_TOKEN");
  const vencido = jwt.sign({ sub: "u-ana", roles: ["student"] }, JWT, { expiresIn: -10 });
  const r = await fetch(`${base}/api/v1/library/books`, { headers: { authorization: `Bearer ${vencido}` } });
  assert.equal(r.status, 401);
  assert.equal(((await r.json()) as any).code, "INVALID_TOKEN");
});

test("gateway reenvía X-User-*, X-Gateway-Key, propaga X-Correlation-Id y no reenvía Authorization", async () => {
  const t = await tokenDe("ana.garcia@uade.edu.ar");
  const r = await fetch(`${base}/api/v1/library/books?q=x`, { headers: { authorization: `Bearer ${t}`, "x-correlation-id": "corr-1" } });
  const b = (await r.json()) as any;
  assert.equal(b.url, "/api/v1/library/books?q=x");
  assert.equal(b.headers["x-user-id"], "u-ana");
  assert.equal(b.headers["x-user-roles"], "student");
  assert.equal(b.headers["x-user-permissions"], "library:read,library:loan,library:pay");
  assert.equal(b.headers["x-gateway-key"], GW);
  assert.equal(b.headers["x-correlation-id"], "corr-1");
  assert.equal(b.headers.authorization, undefined);
});

test("gateway reenvía método, body y Content-Type", async () => {
  const t = await tokenDe("ana.garcia@uade.edu.ar");
  const r = await fetch(`${base}/api/v1/library/loans`, {
    method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify({ isbn: "1" }),
  });
  const b = (await r.json()) as any;
  assert.equal(b.method, "POST");
  assert.equal(b.headers["content-type"], "application/json");
  assert.equal(b.body, '{"isbn":"1"}');
});

test("gateway devuelve tal cual el status y body de la biblioteca (409)", async () => {
  const t = await tokenDe("ana.garcia@uade.edu.ar");
  const r = await fetch(`${base}/api/v1/library/penalties/SAN-1/conflicto`, { method: "POST", headers: { authorization: `Bearer ${t}` } });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { code: "ALREADY_PAID", message: "Esta multa ya fue abonada." });
});

test("gateway rechaza rutas con '..' o separadores codificados: 400 y la biblioteca no se toca", async () => {
  const t = await tokenDe("ana.garcia@uade.edu.ar");
  const antes = golpes;
  for (const ruta of ["/api/v1/library/../../docs", "/api/v1/library/%2e%2e/x", "/api/v1/library/a%2fb", "/api/v1/library/%2E%2E%2Fdocs", "/api/v1/library/books/..\\loans", "/api/v1/library/books\\x"]) {
    // http.get no normaliza la ruta (fetch si, y ocultaria el "..").
    const r = await new Promise<{ status: number; body: string }>((ok, ko) => {
      http.get({ host: "127.0.0.1", port: (core.address() as AddressInfo).port, path: ruta, headers: { authorization: `Bearer ${t}` } }, (res) => {
        let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => ok({ status: res.statusCode!, body: d }));
      }).on("error", ko);
    });
    assert.equal(r.status, 400, ruta);
    assert.equal(JSON.parse(r.body).code, "INVALID_PATH");
  }
  assert.equal(golpes, antes);
});

test("gateway ignora X-User-Id enviado por el cliente: llega u-ana", async () => {
  const t = await tokenDe("ana.garcia@uade.edu.ar");
  const r = await fetch(`${base}/api/v1/library/books`, {
    headers: { authorization: `Bearer ${t}`, "x-user-id": "u-laura", "x-user-roles": "librarian", "x-gateway-key": "robada", "x-service-key": "robada" },
  });
  const b = (await r.json()) as any;
  assert.equal(b.headers["x-user-id"], "u-ana");
  assert.equal(b.headers["x-user-roles"], "student");
  assert.equal(b.headers["x-gateway-key"], GW);
  assert.equal(b.headers["x-service-key"], undefined);
});

test("gateway con biblioteca apagada → 502 LIBRARY_UNAVAILABLE", async () => {
  const muerta = await escuchar(express());
  const u = url(muerta);
  muerta.close();
  const app = await escuchar(crearApp({ jwtSecret: JWT, gatewayKey: GW, serviceClients: CLIENTES, libraryUrl: u, frontendOrigin: ORIGEN }));
  try {
    const t = await tokenDe("ana.garcia@uade.edu.ar");
    const r = await fetch(`${url(app)}/api/v1/library/books`, { headers: { authorization: `Bearer ${t}` } });
    assert.equal(r.status, 502);
    assert.equal(((await r.json()) as any).code, "LIBRARY_UNAVAILABLE");
  } finally { app.close(); }
});

test("CORS: preflight para library y login solo con el origen del frontend", async () => {
  for (const ruta of ["/api/v1/library/loans", "/api/v1/auth/login"]) {
    const r = await fetch(`${base}${ruta}`, {
      method: "OPTIONS",
      headers: { origin: ORIGEN, "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type,x-correlation-id" },
    });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get("access-control-allow-origin"), ORIGEN);
  }
  const otro = await fetch(`${base}/api/v1/auth/login`, { method: "OPTIONS", headers: { origin: "http://malo.com", "access-control-request-method": "POST" } });
  assert.notEqual(otro.headers.get("access-control-allow-origin"), "http://malo.com");
});

const debito = (userId: string, ref: string, amount = "2500.00", clave = ref) =>
  fetch(`${base}/internal/v1/wallets/${userId}/debits`, {
    method: "POST", headers: { ...interno(), "idempotency-key": clave },
    body: JSON.stringify({ amount, currency: "ARS", concept: "LIBRARY_FINE", sourceModule: "library", externalReference: ref }),
  });
const codigo = async (r: Response) => ((await r.json()) as any).code;

test("token de servicio: credenciales buenas → token con los permisos del módulo; malas → 401", async () => {
  const p = jwt.decode(tokenServicio) as any;
  assert.equal(p.sub, "service:library");
  assert.deepEqual(p.permissions, ["events:publish", "wallet:debit:any", "webhooks:manage", "backoffice:read", "backoffice:people:read"]);
  const mal = await fetch(`${base}/internal/v1/service-auth/token`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: "library-service", clientSecret: "otro" }),
  });
  assert.equal(mal.status, 401);
});

test("débito: misma Idempotency-Key y mismo body → misma transacción; saldo baja una vez", async () => {
  const a = await debito("u-martin", "penalty/SAN-1");
  assert.equal(a.status, 201);
  const ba = (await a.json()) as any;
  assert.equal(ba.balanceAfter, "0.00");
  assert.match(ba.transactionId, /^[0-9a-f-]{36}$/);
  const b = await debito("u-martin", "penalty/SAN-1");
  assert.equal(b.status, 201);
  assert.equal(((await b.json()) as any).transactionId, ba.transactionId);
});

test("débito: otra clave sobre la misma referencia → 409 DUPLICATE_REFERENCE con el transactionId existente", async () => {
  const a = (await (await debito("u-julian", "penalty/D1", "10.00", "k1")).json()) as any;
  const b = await debito("u-julian", "penalty/D1", "10.00", "k2");
  assert.equal(b.status, 409);
  const bb = (await b.json()) as any;
  assert.equal(bb.code, "DUPLICATE_REFERENCE");
  assert.equal(bb.transactionId, a.transactionId);
});

test("débito: validaciones, clave reusada con otro body, sin clave, sin billetera y módulo ajeno", async () => {
  assert.equal(await codigo(await debito("u-julian", "penalty/V1", "-5")), "WALLET_INVALID_AMOUNT");
  assert.equal((await debito("u-julian", "penalty/V2", "10.123")).status, 400);
  await debito("u-julian", "penalty/C1", "100.00", "kc");
  assert.equal(await codigo(await debito("u-julian", "penalty/C1", "200.00", "kc")), "IDEMPOTENCY_CONFLICT");
  const sinClave = await fetch(`${base}/internal/v1/wallets/u-julian/debits`, { method: "POST", headers: interno(),
    body: JSON.stringify({ amount: "1.00", currency: "ARS", concept: "LIBRARY_FINE", sourceModule: "library", externalReference: "x" }) });
  assert.equal(await codigo(sinClave), "IDEMPOTENCY_KEY_REQUIRED");
  assert.equal(await codigo(await debito("u-nadie", "penalty/N1")), "WALLET_NOT_FOUND");
  const ajeno = await fetch(`${base}/internal/v1/wallets/u-julian/debits`, { method: "POST", headers: { ...interno(), "idempotency-key": "z" },
    body: JSON.stringify({ amount: "1.00", currency: "ARS", concept: "LIBRARY_FINE", sourceModule: "dining", externalReference: "x" }) });
  assert.equal(await codigo(ajeno), "WALLET_SOURCE_MISMATCH");
});

test("by-reference encuentra el débito; si no existe → 404", async () => {
  const a = (await (await debito("u-julian", "penalty/R1", "5.00")).json()) as any;
  const r = await fetch(`${base}/internal/v1/wallet-transactions/by-reference?sourceModule=library&externalReference=penalty/R1`, { headers: interno() });
  assert.equal(((await r.json()) as any).transactionId, a.transactionId);
  const n = await fetch(`${base}/internal/v1/wallet-transactions/by-reference?sourceModule=library&externalReference=nada`, { headers: interno() });
  assert.equal(await codigo(n), "WALLET_TRANSACTION_NOT_FOUND");
});

test("body demasiado grande al gateway → 413, no 500", async () => {
  const t = await tokenDe("ana.garcia@uade.edu.ar");
  const r = await fetch(`${base}/api/v1/library/loans`, { method: "POST", headers: { authorization: `Bearer ${t}`, "content-type": "text/plain" }, body: "x".repeat(2_000_000) });
  assert.equal(r.status, 413);
});

test("débito sin saldo → 422 WALLET_INSUFFICIENT_FUNDS", async () => {
  const r = await debito("u-camila", "penalty/SAN-2");
  assert.equal(r.status, 422);
  assert.equal(await codigo(r), "WALLET_INSUFFICIENT_FUNDS");
});

test("/internal sin token de servicio (o con la clave vieja) → 401", async () => {
  const ruta = `${base}/internal/v1/wallet-transactions/by-reference?sourceModule=library&externalReference=penalty/x`;
  assert.equal((await fetch(ruta)).status, 401);
  assert.equal((await fetch(ruta, { headers: { "x-service-key": "svc-key" } })).status, 401);
});

test("el directorio de personas no es del CORE: /internal/v1/users no existe", async () => {
  assert.equal((await fetch(`${base}/internal/v1/users?ids=u-ana`, { headers: interno() })).status, 404);
});

test("eventos: envelope válido → 202; mismo eventId con otro contenido → 409; sin envelope → 400; listar pide events:read", async () => {
  const ev = {
    specVersion: "1.0", eventId: "3f8b39be-4050-4e3f-95d0-b6ed6c12ce9f", eventType: "library.penalty.applied.v1", source: "library",
    occurredAt: "2026-11-06T12:00:00.000Z", subject: "user/u-ana", correlationId: "8a3c4e44-2d4b-4b52-9a07-0a3b6a1f2c11", causationId: null,
    actor: { type: "service", id: "library-service" }, data: { userId: "u-ana" },
  };
  const post = (b: unknown) => fetch(`${base}/internal/v1/events`, { method: "POST", headers: interno(), body: JSON.stringify(b) });
  const p = await post(ev);
  assert.equal(p.status, 202);
  assert.deepEqual(await p.json(), { eventId: ev.eventId, status: "ACCEPTED" });
  assert.equal((await post(ev)).status, 202);
  assert.equal(await codigo(await post({ ...ev, data: { userId: "otro" } })), "EVENT_ID_CONFLICT");
  assert.equal(await codigo(await post({ eventType: ev.eventType, source: "library", subject: "x", data: {} })), "EVENT_SCHEMA_INVALID");
  assert.equal(await codigo(await post({ ...ev, eventId: "9f8b39be-4050-4e3f-95d0-b6ed6c12ce9f", source: "dining" })), "EVENT_SOURCE_MISMATCH");
  assert.equal((await fetch(`${base}/internal/v1/events`, { headers: interno() })).status, 403);
});
