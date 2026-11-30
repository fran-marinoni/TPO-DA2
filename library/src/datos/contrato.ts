import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { diasAtraso, diasRestantes } from "../dominio/reglas.js";
import type { FechaISO, Loan } from "../dominio/tipos.js";
import { ErrorDuplicado, ErrorNoExiste, type NuevoPrestamo, type Repositorio } from "./repositorio.js";
import { idPrestamoDemo, idSancionDemo } from "./seed.js";

const PRE = idPrestamoDemo;
const SAN = idSancionDemo;

/** Prestamo nuevo sobre un ejemplar libre del seed (BA-002, Clean Code en Monserrat). */
const nuevoPrestamo = (cambios: Partial<NuevoPrestamo> = {}): NuevoPrestamo => ({
  id: randomUUID(), isbn: "9780132350884", copia: "BA-002", userId: "u-test", sede: "monserrat",
  fechaPrestamo: "2026-08-26", fechaLimite: "2026-09-09", fechaDevolucion: null, renovaciones: 0,
  codigoRetiro: `RET-${Math.floor(Math.random() * 1e6)}`, ...cambios,
});

const rechazaPor = async (p: Promise<unknown>, restriccion: string) =>
  assert.rejects(p, (e) => e instanceof ErrorDuplicado && e.restriccion === restriccion);

/** Tests de contrato: los corre cada implementacion de Repositorio (memoria, MariaDB). */
export function contratoRepositorio(nombre: string, crear: (hoy: FechaISO) => Promise<Repositorio>): void {
  test(`${nombre}: seed desplazado: PRE-1003 vence en 2 días y PRE-1001 lleva 18 de atraso`, async () => {
    const hoy = "2026-11-02";
    const repo = await crear(hoy);
    assert.equal(diasRestantes((await repo.prestamo(PRE("PRE-1003")))!, hoy), 2);
    assert.equal(diasAtraso((await repo.prestamo(PRE("PRE-1001")))!, hoy), 18);
  });

  test(`${nombre}: crearPrestamo asigna el código siguiente al del seed`, async () => {
    const repo = await crear("2026-08-26");
    const a = await repo.crearPrestamo(nuevoPrestamo());
    const b = await repo.crearPrestamo(nuevoPrestamo({ copia: "BA-028", userId: "u-otro" }));
    assert.equal(a.codigo, "PRE-1009");
    assert.equal(b.codigo, "PRE-1010");
    assert.equal((await repo.prestamo(a.id))!.codigo, "PRE-1009");
  });

  test(`${nombre}: un ejemplar no puede tener dos préstamos abiertos`, async () => {
    const repo = await crear("2026-08-26");
    await repo.crearPrestamo(nuevoPrestamo());
    await rechazaPor(repo.crearPrestamo(nuevoPrestamo({ userId: "u-otro" })), "uq_prestamos_copia_abierta");
  });

  test(`${nombre}: un usuario no puede tener dos préstamos abiertos del mismo título`, async () => {
    const repo = await crear("2026-08-26");
    await repo.crearPrestamo(nuevoPrestamo());
    await rechazaPor(repo.crearPrestamo(nuevoPrestamo({ copia: "BA-028" })), "uq_prestamos_titulo_abierto");
  });

  test(`${nombre}: el código de retiro no se repite entre préstamos abiertos`, async () => {
    const repo = await crear("2026-08-26");
    await repo.crearPrestamo(nuevoPrestamo({ codigoRetiro: "RET-111111" }));
    await rechazaPor(
      repo.crearPrestamo(nuevoPrestamo({ copia: "BA-028", userId: "u-otro", codigoRetiro: "RET-111111" })),
      "uq_prestamos_retiro_abierto",
    );
  });

  test(`${nombre}: devuelto el préstamo, el ejemplar se puede volver a prestar`, async () => {
    const repo = await crear("2026-08-26");
    const p = await repo.crearPrestamo(nuevoPrestamo());
    await repo.actualizarPrestamo({ ...p, fechaDevolucion: "2026-08-27" });
    const otro = await repo.crearPrestamo(nuevoPrestamo({ fechaPrestamo: "2026-08-27" }));
    assert.equal(otro.copia, "BA-002");
  });

  test(`${nombre}: actualizar algo que no existe falla en vez de crearlo`, async () => {
    const repo = await crear("2026-08-26");
    const p = (await repo.prestamo(PRE("PRE-1003")))!;
    await assert.rejects(repo.actualizarPrestamo({ ...p, id: randomUUID() }), ErrorNoExiste);
    const l = (await repo.libro("9780132350884"))!;
    await assert.rejects(repo.actualizarLibro({ ...l, isbn: "9780000000002" }), ErrorNoExiste);
  });

  test(`${nombre}: crear algo que ya existe falla en vez de pisarlo`, async () => {
    const repo = await crear("2026-08-26");
    const l = (await repo.libro("9780132350884"))!;
    await assert.rejects(repo.crearLibro({ ...l, titulo: "Otro" }), ErrorDuplicado);
    assert.equal((await repo.libro(l.isbn))!.titulo, l.titulo);
    await assert.rejects(repo.crearEjemplares([{ codigo: "BA-001", isbn: l.isbn, sede: "belgrano", estado: "disponible" }]), ErrorDuplicado);
  });

  test(`${nombre}: transaccion descarta todo si el trabajo lanza`, async () => {
    const repo = await crear("2026-08-26");
    const antes = (await repo.prestamos()).length;
    await assert.rejects(repo.transaccion(async (r) => { await r.crearPrestamo(nuevoPrestamo()); throw new Error("x"); }));
    assert.equal((await repo.prestamos()).length, antes);
  });

  test(`${nombre}: transaccion exitosa persiste y devuelve el valor del trabajo`, async () => {
    const repo = await crear("2026-08-26");
    let creado: Loan | undefined;
    const r = await repo.transaccion(async (t) => {
      creado = await t.crearPrestamo(nuevoPrestamo());
      return 42;
    });
    assert.equal(r, 42);
    assert.equal((await repo.prestamo(creado!.id))!.codigo, creado!.codigo);
  });

  test(`${nombre}: transacción anidada se rechaza`, async () => {
    const repo = await crear("2026-08-26");
    await assert.rejects(repo.transaccion((r) => r.transaccion(async () => 1)));
  });

  test(`${nombre}: tomarEjemplarDisponible devuelve el primero libre de la sede`, async () => {
    const repo = await crear("2026-08-26");
    const libres = (await repo.ejemplares("9780132350884"))
      .filter((c) => c.sede === "monserrat" && c.estado === "disponible")
      .map((c) => c.codigo)
      .sort();
    const e = await repo.transaccion((r) => r.tomarEjemplarDisponible("9780132350884", "monserrat"));
    assert.equal(e?.codigo, libres[0]);
    assert.equal(await repo.transaccion((r) => r.tomarEjemplarDisponible("9780132350884", "pinamar")), undefined);
  });

  test(`${nombre}: reservarNumerosEjemplar sigue desde el mayor del seed y no repite`, async () => {
    const repo = await crear("2026-08-26");
    const maximo = Math.max(...(await repo.ejemplares()).map((e) => Number(e.codigo.replace(/\D/g, ""))));
    const a = await repo.reservarNumerosEjemplar(2);
    const b = await repo.reservarNumerosEjemplar(1);
    assert.deepEqual([...a, ...b], [maximo + 1, maximo + 2, maximo + 3]);
  });

  test(`${nombre}: tarifa inicial global base 5000 + diaria 500 vigente desde la fecha de arranque`, async () => {
    assert.deepEqual(await (await crear("2026-08-26")).tarifas(), [{ base: 5000, diaria: 500, sede: null, vigenteDesde: "2026-08-26" }]);
  });

  test(`${nombre}: guardarTarifa: misma sede y día pisa; otra sede u otro día agregan`, async () => {
    const repo = await crear("2026-08-26");
    await repo.guardarTarifa({ base: 3000, diaria: 300, sede: null, vigenteDesde: "2026-09-01" });
    await repo.guardarTarifa({ base: 3500, diaria: 350, sede: null, vigenteDesde: "2026-09-01" });
    await repo.guardarTarifa({ base: 9000, diaria: 900, sede: "pinamar", vigenteDesde: "2026-09-01" });
    const t = (await repo.tarifas()).sort((a, b) => `${a.vigenteDesde}${a.sede}`.localeCompare(`${b.vigenteDesde}${b.sede}`));
    assert.deepEqual(t, [
      { base: 5000, diaria: 500, sede: null, vigenteDesde: "2026-08-26" },
      { base: 3500, diaria: 350, sede: null, vigenteDesde: "2026-09-01" },
      { base: 9000, diaria: 900, sede: "pinamar", vigenteDesde: "2026-09-01" },
    ]);
  });

  test(`${nombre}: las lecturas devuelven copias`, async () => {
    const repo = await crear("2026-08-26");
    (await repo.libros())[0].titulo = "mutado";
    assert.notEqual((await repo.libros())[0].titulo, "mutado");
  });

  test(`${nombre}: sanciones: códigos, sancionDe, pendientes y una sola por préstamo`, async () => {
    const repo = await crear("2026-08-26");
    const base = (await repo.sancion(SAN("SAN-00031")))!;
    assert.equal(base.codigo, "SAN-00031");
    assert.equal(base.loanCodigo, "PRE-1001");
    assert.equal((await repo.sancionDe(PRE("PRE-1001")))!.id, base.id);
    assert.equal(await repo.sancionDe(PRE("PRE-1003")), undefined);
    assert.equal(await repo.tieneSancionPendiente("u-ana"), true);
    assert.equal(await repo.tieneSancionPendiente("u-nadie"), false);

    await repo.actualizarSancion({ ...base, estado: "cobrada", fechaCobro: "2026-08-26" });
    assert.equal((await repo.sancion(base.id))!.estado, "cobrada");

    const p = (await repo.prestamo(PRE("PRE-1003")))!;
    const datos = { ...base, id: randomUUID(), loanId: p.id, userId: p.userId, isbn: p.isbn, estado: "pendiente" as const, fechaCobro: null };
    const nueva = await repo.crearSancion(datos);
    assert.equal(nueva.codigo, "SAN-00032");
    assert.equal(nueva.loanCodigo, "PRE-1003");
    await rechazaPor(repo.crearSancion({ ...datos, id: randomUUID() }), "uq_sanciones_prestamo");
  });

  test(`${nombre}: notificaciones: por usuario, de la más nueva a la más vieja, y marcar leídas`, async () => {
    const repo = await crear("2026-08-26");
    const ana = await repo.notificaciones("u-ana");
    assert.ok(ana.length > 1 && ana.every((x) => x.userId === "u-ana"));
    assert.deepEqual(ana.map((n) => n.fecha), [...ana.map((n) => n.fecha)].sort().reverse());
    assert.equal((await repo.notificaciones("u-martin")).length, 1);

    const hoy = { ...ana[0], id: randomUUID(), fecha: ana[0].fecha, leida: false };
    await repo.crearNotificacion(hoy);
    assert.equal((await repo.notificaciones("u-ana"))[0].id, hoy.id, "la recién creada va primero dentro del día");

    const sinLeer = (await repo.notificaciones("u-ana")).filter((n) => !n.leida).length;
    assert.equal(await repo.marcarNotificacionesLeidas("u-ana", [hoy.id]), 1);
    assert.equal(await repo.marcarNotificacionesLeidas("u-ana"), sinLeer - 1);
    assert.ok((await repo.notificaciones("u-ana")).every((n) => n.leida));
    assert.equal((await repo.notificaciones("u-martin")).filter((n) => n.leida).length, 0, "no toca a otros usuarios");
  });

  test(`${nombre}: actividad se registra y vuelve de la más nueva a la más vieja`, async () => {
    const repo = await crear("2026-08-26");
    const a = { id: randomUUID(), tipo: "prestamo" as const, texto: "x", fecha: "2026-08-27", hora: "10:00" };
    await repo.registrarActividad(a);
    const todas = await repo.actividad();
    assert.deepEqual(todas[0], a);
  });

  test(`${nombre}: ubicaciones: guardar agrega y hace upsert por locationId`, async () => {
    const repo = await crear("2026-08-26");
    const antes = await repo.ubicaciones();
    assert.ok(antes.length > 0);
    await repo.guardarUbicacion({ ...antes[0], capacity: 999 });
    await repo.guardarUbicacion({ locationId: "LOC-X", siteId: "belgrano", name: "Nueva", capacity: 5, status: "active" });
    const despues = await repo.ubicaciones();
    assert.equal(despues.length, antes.length + 1);
    assert.equal(despues.find((u) => u.locationId === antes[0].locationId)!.capacity, 999);
  });

  test(`${nombre}: ejemplares filtra por isbn; actualizarEjemplar cambia el estado`, async () => {
    const repo = await crear("2026-08-26");
    const cc = await repo.ejemplares("9780132350884");
    assert.deepEqual(cc.map((c) => c.codigo).sort(), ["BA-001", "BA-002", "BA-003", "BA-028"]);
    assert.deepEqual(await repo.ejemplares("0000000000"), []);
    await repo.actualizarEjemplar({ ...(await repo.ejemplar("BA-001"))!, estado: "baja" });
    assert.equal((await repo.ejemplar("BA-001"))!.estado, "baja");
  });
}
