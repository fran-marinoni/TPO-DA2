import { test } from "node:test";
import assert from "node:assert/strict";
import { FECHA_MAQUETA, sembrar } from "./seed.js";

test("sembrar con la fecha de la maqueta no corre nada", () => {
  const d = sembrar(FECHA_MAQUETA);
  assert.equal(d.prestamos.find((p) => p.codigo === "PRE-1003")!.fechaLimite, "2026-08-28");
  assert.equal(d.ubicaciones.length, 3);
});

test("sembrar corre también las fechas dentro de los textos", () => {
  const n = sembrar("2026-11-02").notificaciones.find((x) => x.titulo === "Préstamo vencido")!;
  assert.match(n.cuerpo, /venció el 30\/10\/2026/);
});

test("los préstamos y sanciones del seed tienen UUID y conservan el código de la maqueta", () => {
  const d = sembrar(FECHA_MAQUETA);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.ok(d.prestamos.every((p) => uuid.test(p.id)));
  assert.ok(d.sanciones.every((s) => uuid.test(s.id) && uuid.test(s.loanId)));
  const s31 = d.sanciones.find((s) => s.codigo === "SAN-00031")!;
  assert.equal(s31.loanCodigo, "PRE-1001");
  assert.equal(d.prestamos.find((p) => p.id === s31.loanId)!.codigo, "PRE-1001");
});
