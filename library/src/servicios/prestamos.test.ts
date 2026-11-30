import assert from "node:assert/strict";
import { test } from "node:test";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import { idPrestamoDemo as P } from "../datos/seed.js";
import { sumarDias } from "../dominio/reglas.js";
import { CoreFalso } from "../integracion/core.js";
import type { Contexto } from "./comun.js";
import { detectarAtrasos } from "./deteccion.js";
import { publicarPendientes } from "./eventos.js";
import { reintentarCobros } from "./sanciones.js";
import { devolverPrestamo, listarPrestamos, obtenerPrestamo, renovarPrestamo, solicitarPrestamo } from "./prestamos.js";

const HOY = "2026-08-26";
const DESIGN_PATTERNS = "9780201633610";
const rechazo = (code: string, status?: number) => (e: unknown) =>
  (e as { code: string }).code === code && (status === undefined || (e as { status: number }).status === status);

/** Contexto con el seed de HOY; `desfase` corre el "hoy" de los servicios. */
function contexto(desfase = 0): Contexto & { core: CoreFalso } {
  return { repo: crearRepositorioEnMemoria(HOY), core: new CoreFalso(), hoy: sumarDias(HOY, desfase), correlationId: "test-corr" };
}

test("solicitar con sanción pendiente → SANCTION_PENDING con el mensaje 'Tenés una sanción pendiente de pago…'", async () => {
  const ctx = contexto();
  await assert.rejects(solicitarPrestamo(ctx, DESIGN_PATTERNS, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-ana"), (e: Error) => {
    assert.ok(rechazo("SANCTION_PENDING")(e));
    assert.equal(e.message, "Tenés una sanción pendiente de pago. Regularizá la multa para volver a solicitar préstamos.");
    return true;
  });
});

test("último ejemplar: dos solicitudes lanzadas a la vez con Promise.allSettled → una fulfilled, otra rejected NO_COPIES, y el ejemplar asignado a un solo préstamo", async () => {
  const ctx = contexto();
  const [a, b] = await Promise.allSettled([
    solicitarPrestamo(ctx, DESIGN_PATTERNS, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-julian"),
    solicitarPrestamo(ctx, DESIGN_PATTERNS, "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-camila"),
  ]);
  const estados = [a.status, b.status].sort();
  assert.deepEqual(estados, ["fulfilled", "rejected"]);
  const fallo = [a, b].find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.ok(rechazo("NO_COPIES", 409)(fallo.reason));
  assert.equal(fallo.reason.message, "No hay ejemplares disponibles de Design Patterns en Monserrat.");
  const conBA005 = (await ctx.repo.prestamos()).filter((p) => p.copia === "BA-005");
  assert.equal(conBA005.length, 1);
  assert.equal((await ctx.repo.ejemplares(DESIGN_PATTERNS)).find((c) => c.codigo === "BA-005")?.estado, "prestado");
});

test("renovar suma 3 días; la tercera renovación falla con RENEWAL_LIMIT", async () => {
  const ctx = contexto();
  const r1 = await renovarPrestamo(ctx, P("PRE-1003"), "u-ana");
  assert.equal(r1.fechaLimite, "2026-08-31");
  const r2 = await renovarPrestamo(ctx, P("PRE-1003"), "u-ana");
  assert.equal(r2.fechaLimite, "2026-09-03");
  assert.equal(r2.renovaciones, 2);
  await assert.rejects(renovarPrestamo(ctx, P("PRE-1003"), "u-ana"), rechazo("RENEWAL_LIMIT", 409));
});

test("renovar préstamo ajeno → 404 NOT_FOUND", async () => {
  const ctx = contexto();
  await assert.rejects(renovarPrestamo(ctx, P("PRE-1003"), "u-martin"), (e: Error) => {
    assert.ok(rechazo("NOT_FOUND", 404)(e));
    assert.equal(e.message, "No encontramos ese préstamo.");
    return true;
  });
  await assert.rejects(obtenerPrestamo(ctx, P("PRE-1003"), "u-martin"), rechazo("NOT_FOUND", 404));
});

test("devolver con 9 días de atraso crea sanción de 6000 (5000 + 500 × 2), libera el ejemplar y publica 1 evento con subject 'user/<id>' y data.amount '6000.00'", async () => {
  const ctx = contexto(6); // PRE-1002 vencio el 23/08: al 01/09 son 9 dias
  const { prestamo, sancion } = await devolverPrestamo(ctx, P("PRE-1002"));
  assert.equal(prestamo.fechaDevolucion, ctx.hoy);
  assert.equal(sancion?.monto, 6000);
  assert.equal(sancion?.diasAtraso, 9);
  assert.equal(sancion?.estado, "pendiente");
  assert.equal((await ctx.repo.ejemplares("9780321125217")).find((c) => c.codigo === "BA-009")?.estado, "disponible");
  assert.equal(ctx.core.eventos.length, 1);
  const e = ctx.core.eventos[0];
  assert.equal(e.specVersion, "1.0");
  assert.match(e.eventId, /^[0-9a-f-]{36}$/);
  assert.match(e.correlationId, /^[0-9a-f-]{36}$/, "correlationId UUID aunque el pedido traiga otro formato");
  assert.ok(!Number.isNaN(Date.parse(e.occurredAt)));
  assert.deepEqual(e.actor, { type: "service", id: "library-service" });
  assert.deepEqual({ eventType: e.eventType, source: e.source, subject: e.subject, data: e.data }, {
    eventType: "library.penalty.applied.v1",
    source: "library",
    subject: "user/u-ana",
    data: { userId: "u-ana", loanId: P("PRE-1002"), daysLate: 9, amount: "6000.00", currency: "ARS" },
  });
});

test("débito automático: con saldo, la sanción nueva queda cobrada con su transactionId", async () => {
  const ctx = contexto(6);
  ctx.core.saldos.set("u-ana", 10000);
  const { sancion } = await devolverPrestamo(ctx, P("PRE-1002"));
  const s = await ctx.repo.sancion(sancion!.id);
  assert.equal(s?.estado, "cobrada");
  assert.match(s?.transaccionId ?? "", /^[0-9a-f-]{36}$/);
  assert.deepEqual(ctx.core.debitos, [`penalty/${sancion!.id}`]);
});

test("débito automático sin saldo: queda pendiente y el job lo cobra cuando hay saldo", async () => {
  const ctx = contexto(6);
  const { sancion } = await devolverPrestamo(ctx, P("PRE-1002"));
  assert.equal((await ctx.repo.sancion(sancion!.id))?.estado, "pendiente");
  ctx.core.saldos.set("u-ana", 100000);
  assert.ok((await reintentarCobros(ctx)) >= 1);
  assert.equal((await ctx.repo.sancion(sancion!.id))?.estado, "cobrada");
});

test("detectarAtrasos sanciona un préstamo abierto con 8 días y no duplica si corre dos veces (1 sanción, 1 evento)", async () => {
  const ctx = contexto(5);
  const nuevas = await detectarAtrasos(ctx);
  assert.deepEqual(nuevas.map((s) => [s.loanId, s.diasAtraso]), [[P("PRE-1002"), 8]]);
  assert.deepEqual(await detectarAtrasos(ctx), []);
  assert.equal((await ctx.repo.sanciones()).filter((s) => s.loanId === P("PRE-1002")).length, 1);
  assert.equal(ctx.core.eventos.length, 1);
});

test("devolver un préstamo ya sancionado por la detección no crea otra sanción", async () => {
  const ctx = contexto(5);
  await detectarAtrasos(ctx);
  const { sancion } = await devolverPrestamo(ctx, P("PRE-1002"));
  assert.equal(sancion, null);
  assert.equal((await ctx.repo.sanciones()).filter((s) => s.loanId === P("PRE-1002")).length, 1);
  assert.equal(ctx.core.eventos.length, 1);
});

test("con el CORE caído la sanción queda guardada y el evento espera en la outbox hasta que vuelve", async () => {
  const ctx = contexto(6);
  ctx.core.caido = true;
  const { sancion } = await devolverPrestamo(ctx, P("PRE-1002"));
  assert.ok(sancion);
  assert.equal((await ctx.repo.sancionDe(P("PRE-1002")))?.id, sancion.id);
  assert.equal(ctx.core.eventos.length, 0);
  assert.equal((await ctx.repo.eventosPendientes(10)).length, 1);
  ctx.core.caido = false;
  assert.equal(await publicarPendientes(ctx), 1);
  assert.equal(ctx.core.eventos.length, 1);
  assert.equal((await ctx.repo.eventosPendientes(10)).length, 0);
});

test("listarPrestamos busca por DNI y legajo con un solo pedido de lectores al CORE", async (t) => {
  const ctx = contexto();
  const pedidos = t.mock.method(ctx.core, "lectores");
  const porDni = (await listarPrestamos(ctx, { q: "42.118" })).items;
  assert.deepEqual(porDni.map((p) => p.id), [P("PRE-1006")]);
  assert.equal(porDni[0].estudiante.nombre, "Martín Souza");
  assert.equal(pedidos.mock.callCount(), 1);
  const porLegajo = (await listarPrestamos(ctx, { q: "1103662" })).items;
  assert.deepEqual(porLegajo.map((p) => p.id), [P("PRE-1007")]);
});
