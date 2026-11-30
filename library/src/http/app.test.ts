import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import type { Server } from "node:http";
import { almacenEnMemoria } from "../datos/archivos.js";
import { loggerSilencioso } from "../log.js";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import { CoreFalso } from "../integracion/core.js";
import { crearApp } from "./app.js";

const HOY = "2026-10-21";
const CLAVE = "clave-test";
let server: Server;
let base: string;
const core = new CoreFalso();
const archivos = almacenEnMemoria();

before(async () => {
  const app = crearApp({ repo: crearRepositorioEnMemoria(HOY), core, archivos, gatewayKey: CLAVE, hoy: () => HOY, log: loggerSilencioso() });
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/library`;
});
after(() => { server.close(); });

function pedir(ruta: string, quien: string | null, init: { method?: string; body?: unknown; raw?: string; clave?: string | null } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.clave !== null) headers["x-gateway-key"] = init.clave ?? CLAVE;
  if (quien && quien !== "bib") Object.assign(headers, { "x-user-id": quien, "x-user-roles": "student" });
  if (quien === "bib") Object.assign(headers, { "x-user-id": "u-laura", "x-user-roles": "student,librarian" });
  return fetch(base + ruta, {
    method: init.method ?? "GET", headers,
    body: init.raw ?? (init.body ? JSON.stringify(init.body) : undefined),
  }) as Promise<Omit<Response, "json"> & { json(): Promise<any> }>;
}

describe("API HTTP", () => {
  test("sin X-Gateway-Key → 401 GATEWAY_REQUIRED", async () => {
    const r = await pedir("/books", "u-ana", { clave: null });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).code, "GATEWAY_REQUIRED");
  });

  test("clave del mismo largo pero distinta → 401", async () => {
    const r = await pedir("/loans", "u-ana", { clave: "clave-tesx" });
    assert.equal(r.status, 401);
  });

  test("crearApp sin gatewayKey falla al arrancar", () => {
    assert.throws(() => crearApp({ repo: crearRepositorioEnMemoria(HOY), core, archivos, gatewayKey: "", log: loggerSilencioso() }), /GATEWAY_KEY/);
  });

  test("GET /rates/late-fee devuelve la tarifa vigente", async () => {
    const r = await pedir("/rates/late-fee", "u-ana");
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.deepEqual(d, { baseAmount: "5000.00", dailyAmount: "500.00", graceDays: 7, currency: "ARS" });
  });

  test("sin X-User-Id → 401", async () => {
    assert.equal((await pedir("/books", null)).status, 401);
  });

  test("estudiante en GET /indicators → 403 FORBIDDEN", async () => {
    const r = await pedir("/indicators", "u-ana");
    assert.equal(r.status, 403);
    assert.equal((await r.json()).code, "FORBIDDEN");
  });

  test("bibliotecario en GET /indicators → 200", async () => {
    const r = await pedir("/indicators", "bib");
    assert.equal(r.status, 200);
    assert.equal(typeof (await r.json()).available, "number");
  });

  test("GET /loans como u-ana devuelve solo los suyos, paginados y con fechas ISO", async () => {
    const r = await pedir("/loans?status=all", "u-ana");
    assert.equal(r.status, 200);
    const { items, nextCursor } = await r.json();
    assert.ok(items.length > 0);
    assert.equal(nextCursor, null);
    assert.ok(items.every((l: { userId: string }) => l.userId === "u-ana"));
    assert.match(items[0].dueAt, /^\d{4}-\d{2}-\d{2}$/);
  });

  test("paginación: limit y cursor recorren todo sin repetir", async () => {
    const vistos: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const pag: { items: { id: string }[]; nextCursor: string | null } =
        await (await pedir(`/loans?status=all&limit=3${cursor ? `&cursor=${cursor}` : ""}`, "bib")).json();
      assert.ok(pag.items.length <= 3);
      vistos.push(...pag.items.map((x) => x.id));
      cursor = pag.nextCursor;
    }
    const stats = await (await pedir("/loans/stats", "bib")).json();
    assert.equal(vistos.length, stats.all);
    assert.equal(new Set(vistos).size, vistos.length);
    assert.equal((await pedir("/loans?limit=500", "bib")).status, 400);
    assert.equal((await pedir("/loans?cursor=basura", "bib")).status, 400);
  });

  test("GET /penalties/stats suma montos como string", async () => {
    const s = await (await pedir("/penalties/stats", "bib")).json();
    assert.equal(s.all, s.pending + s.paid);
    assert.match(s.pendingAmount, /^\d+\.\d{2}$/);
  });

  test("GET /loans/{id de otro} como estudiante → 404", async () => {
    const todos = (await (await pedir("/loans?status=all", "bib")).json()).items;
    const ajeno = todos.find((l: { userId: string }) => l.userId !== "u-ana");
    const r = await pedir(`/loans/${ajeno.id}`, "u-ana");
    assert.equal(r.status, 404);
    assert.equal((await r.json()).code, "NOT_FOUND");
  });

  test("GET /penalties/{id de otro} y POST …/payments ajeno → 404", async () => {
    const todas = (await (await pedir("/penalties", "bib")).json()).items;
    const ajena = todas.find((p: { userId: string }) => p.userId !== "u-ana");
    assert.equal((await pedir(`/penalties/${ajena.id}`, "u-ana")).status, 404);
    assert.equal((await pedir(`/penalties/${ajena.id}/payments`, "u-ana", { method: "POST" })).status, 404);
  });

  test("POST /books con body inválido → 400 VALIDATION_ERROR", async () => {
    const r = await pedir("/books", "bib", { method: "POST", body: { isbn: "9780132350884" } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).code, "VALIDATION_ERROR");
  });

  test("JSON roto → 400 VALIDATION_ERROR", async () => {
    const r = await pedir("/books", "bib", { method: "POST", raw: "{no" });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).code, "VALIDATION_ERROR");
  });

  test("PATCH de ejemplar a 'loaned' manual → 400", async () => {
    const r = await pedir("/books/9780132350884/copies/XX-1", "bib", { method: "PATCH", body: { status: "loaned" } });
    assert.equal(r.status, 400);
  });

  test("POST /books crea y devuelve 201", async () => {
    const r = await pedir("/books", "bib", {
      method: "POST",
      body: { isbn: "9781234567897", title: "Nuevo", author: "A", publisher: "E", year: 2020, category: "Redes", description: "d", siteId: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a02", quantity: 2 },
    });
    assert.equal(r.status, 201);
    assert.equal((await r.json()).title, "Nuevo");
  });

  test("POST /loans devuelve 201 con el préstamo creado", async () => {
    const libros = (await (await pedir("/books?inStock=true&siteId=8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-ana")).json()).items;
    // u-ana puede tener sancion o tope; se prueba con un titulo en stock
    const r = await pedir("/loans", "u-camila", { method: "POST", body: { isbn: libros[0].isbn, siteId: "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01" } });
    assert.equal(r.status, 201);
    assert.match((await r.json()).dueAt, /^\d{4}-\d{2}-\d{2}$/);
  });

  test("GET /docs responde 200 text/html", async () => {
    const r = await fetch(base.replace("/api/v1/library", "/docs"));
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /text\/html/);
  });
});

describe("Portadas", () => {
  const ISBN = "9780132350884";
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const subir = (cuerpo: Uint8Array | string, tipo: string, quien: "bib" | "u-ana" = "bib"): Promise<Omit<Response, "json"> & { json(): Promise<any> }> =>
    fetch(`${base}/books/${ISBN}/cover`, {
      method: "PUT",
      headers: {
        "x-gateway-key": CLAVE, "content-type": tipo,
        ...(quien === "bib" ? { "x-user-id": "u-laura", "x-user-roles": "librarian" } : { "x-user-id": "u-ana", "x-user-roles": "student" }),
      },
      body: cuerpo,
    });

  test("subir un JPEG guarda el archivo, devuelve coverUrl y se puede leer", async () => {
    const r = await subir(JPEG, "image/jpeg");
    assert.equal(r.status, 200);
    const { coverUrl } = await r.json();
    assert.match(coverUrl, /^\/covers\/[0-9a-f-]{36}\.jpg$/);
    const img = await pedir(coverUrl, "u-ana");
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.match(img.headers.get("cache-control") ?? "", /immutable/);
    assert.deepEqual(new Uint8Array(await img.arrayBuffer()), JPEG);
  });

  test("reemplazar la portada borra el archivo anterior", async () => {
    const primera = (await (await subir(JPEG, "image/jpeg")).json()).coverUrl as string;
    await subir(JPEG, "image/jpeg");
    assert.equal(archivos.archivos.has(primera.replace("/covers/", "")), false);
  });

  test("un texto con Content-Type de imagen se rechaza por su contenido (415)", async () => {
    const r = await subir("hola, no soy una imagen", "image/jpeg");
    assert.equal(r.status, 415);
    assert.equal((await r.json()).code, "COVER_INVALID_TYPE");
  });

  test("más de 1 MB → 413", async () => {
    const grande = new Uint8Array(1024 * 1024 + 1);
    grande.set([0xff, 0xd8, 0xff]);
    assert.equal((await subir(grande, "image/jpeg")).status, 413);
  });

  test("un estudiante no puede cambiar portadas (403)", async () => {
    assert.equal((await subir(JPEG, "image/jpeg", "u-ana")).status, 403);
  });

  test("URL externa: https se acepta; http se rechaza", async () => {
    const ok = await pedir(`/books/${ISBN}/cover`, "bib", { method: "PUT", body: { url: "https://covers.openlibrary.org/b/isbn/x-L.jpg" } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).coverUrl, "https://covers.openlibrary.org/b/isbn/x-L.jpg");
    const mal = await pedir(`/books/${ISBN}/cover`, "bib", { method: "PUT", body: { url: "http://inseguro.com/x.jpg" } });
    assert.equal(mal.status, 400);
  });

  test("quitar la portada la deja en null y borra el archivo", async () => {
    const url = (await (await subir(JPEG, "image/jpeg")).json()).coverUrl as string;
    const r = await pedir(`/books/${ISBN}/cover`, "bib", { method: "DELETE" });
    assert.equal((await r.json()).coverUrl, null);
    assert.equal(archivos.archivos.has(url.replace("/covers/", "")), false);
  });

  test("nombres de archivo que no son los generados → 404", async () => {
    for (const n of ["..%2F..%2Fetc%2Fpasswd", "x.jpg", "demo-123.exe"]) assert.equal((await pedir(`/covers/${n}`, "u-ana")).status, 404);
  });
});
