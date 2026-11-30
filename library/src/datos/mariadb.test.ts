import { after, test } from "node:test";
import assert from "node:assert/strict";
import * as mariadb from "mariadb";
import { CoreFalso } from "../integracion/core.js";
import type { Contexto } from "../servicios/comun.js";
import { devolverPrestamo, solicitarPrestamo } from "../servicios/prestamos.js";
import { aplicarSancion, pagarSancion } from "../servicios/sanciones.js";
import { contratoRepositorio } from "./contrato.js";
import { borrarEsquema, crearRepositorioMariaDB, sembrarDemo } from "./mariadb.js";
import { migrar } from "./migrar.js";
import { SEDE } from "../dominio/reglas.js";
import { idPrestamoDemo, idSancionDemo } from "./seed.js";

const url = process.env.MARIADB_TEST_URL;

if (!url) {
  test.skip("mariadb: MARIADB_TEST_URL no definida");
} else if (!new URL(url).pathname.slice(1).endsWith("_test")) {
  // Los tests borran todas las tablas: nunca contra la base de desarrollo.
  test("mariadb: MARIADB_TEST_URL debe apuntar a una base terminada en _test (ej. biblioteca_test)", () => {
    assert.fail(`MARIADB_TEST_URL apunta a "${new URL(url).pathname.slice(1)}"; usá una base *_test, los tests borran todas las tablas`);
  });
} else {
  const pool = mariadb.createPool({ ...connParams(url), connectionLimit: 10 });
  after(() => pool.end());
  const crear = async (hoy: string) => {
    await borrarEsquema(pool);
    await migrar(pool);
    await sembrarDemo(pool, hoy);
    return crearRepositorioMariaDB(pool);
  };
  /** Siembra al 26/08 (fecha de la maqueta) y opera `hoy`: asi se avanza el reloj sobre el seed. */
  const contexto = async (hoy = "2026-08-26"): Promise<Contexto & { core: CoreFalso }> =>
    ({ repo: await crear("2026-08-26"), core: new CoreFalso(), hoy, correlationId: "test" });

  contratoRepositorio("mariadb", crear);

  test("migrar es idempotente: la segunda corrida no aplica nada", async () => {
    await borrarEsquema(pool);
    assert.deepEqual(await migrar(pool), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(await migrar(pool), []);
  });

  test("migración 005: los ids viejos de sede (monserrat, ...) pasan a los siteId del Backoffice", async () => {
    await borrarEsquema(pool);
    await migrar(pool);
    await pool.query("DELETE FROM schema_migraciones WHERE version = 5");
    await pool.query("INSERT INTO libros (isbn, titulo, autor, editorial, anio, categoria, descripcion, activo) VALUES ('9780132350884', 't', 'a', 'e', 2008, 'Programación', '', 1)");
    await pool.query("INSERT INTO ejemplares (codigo, isbn, sede, estado) VALUES ('BA-900', '9780132350884', 'pinamar', 'disponible')");
    await pool.query("INSERT INTO tarifas_multa (sede, vigente_desde, base, diaria) VALUES ('monserrat', '2026-11-01', 6000, 600)");
    assert.deepEqual(await migrar(pool), [5]);
    const [e] = await pool.query("SELECT sede FROM ejemplares WHERE codigo = 'BA-900'");
    const [t] = await pool.query("SELECT sede FROM tarifas_multa WHERE base = 6000");
    assert.equal(e.sede, SEDE.pinamar);
    assert.equal(t.sede, SEDE.monserrat);
  });

  test("mariadb: inbox de eventos: el mismo eventId se registra una sola vez", async () => {
    const repo = await crear("2026-08-26");
    assert.equal(await repo.registrarEventoRecibido("ev-1", "backoffice.rate.changed.v1", "aplicado"), true);
    assert.equal(await repo.registrarEventoRecibido("ev-1", "backoffice.rate.changed.v1", "aplicado"), false);
  });

  test("mariadb: sedes del Backoffice se guardan, se actualizan y no se borran", async () => {
    const repo = await crear("2026-08-26");
    const s = { id: "0c6f4b52-7e1a-4d2b-8c3e-5a9b1d2e3f40", codigo: "LOM", nombre: "Lomas", ciudad: "Lomas de Zamora", activa: true };
    await repo.guardarSedes([s]);
    await repo.guardarSedes([{ ...s, nombre: "Lomas Centro", activa: false }]);
    assert.deepEqual((await repo.sedes()).find((x) => x.id === s.id), { ...s, nombre: "Lomas Centro", activa: false });
  });

  test("sembrarDemo no vuelve a sembrar una base con libros", async () => {
    await crear("2026-08-26");
    assert.equal(await sembrarDemo(pool, "2026-08-26"), false);
  });

  test("FK compuesta: una sanción no puede apuntar a un préstamo de otro usuario", async () => {
    const repo = await crear("2026-08-26");
    const base = (await repo.sancion(idSancionDemo("SAN-00031")))!;
    const p = (await repo.prestamo(idPrestamoDemo("PRE-1003")))!;
    await assert.rejects(repo.crearSancion({ ...base, id: crypto.randomUUID(), loanId: p.id, userId: "u-otro", isbn: p.isbn }));
  });

  test("CHECK: una sanción cobrada sin fecha de cobro se rechaza", async () => {
    const repo = await crear("2026-08-26");
    const base = (await repo.sancion(idSancionDemo("SAN-00031")))!;
    await assert.rejects(repo.actualizarSancion({ ...base, estado: "cobrada", fechaCobro: null }));
  });

  test("concurrencia real: dos alumnos por el último ejemplar → uno lo obtiene, el otro NO_COPIES", async () => {
    const ctx = await contexto();
    const [a, b] = await Promise.allSettled([
      solicitarPrestamo(ctx, "9780201633610", "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-julian"),
      solicitarPrestamo(ctx, "9780201633610", "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-camila"),
    ]);
    assert.deepEqual([a.status, b.status].sort(), ["fulfilled", "rejected"]);
    const fallo = [a, b].find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.equal(fallo.reason.code, "NO_COPIES");
    const abiertos = (await ctx.repo.prestamos()).filter((p) => p.copia === "BA-005" && !p.fechaDevolucion);
    assert.equal(abiertos.length, 1);
  });

  test("concurrencia real: el mismo alumno pide dos veces el mismo título a la vez → una sola vez", async () => {
    const ctx = await contexto();
    const resultados = await Promise.allSettled([
      solicitarPrestamo(ctx, "9780132350884", "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-julian"),
      solicitarPrestamo(ctx, "9780132350884", "8f1d2c3a-1b4e-4c5d-9a6f-7e8d9c0b1a01", "u-julian"),
    ]);
    assert.equal(resultados.filter((r) => r.status === "fulfilled").length, 1);
    const fallo = resultados.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.ok(["LOAN_EXISTS", "NO_COPIES"].includes(fallo.reason.code), fallo.reason.code);
  });

  test("concurrencia real: devolución y job de atrasos a la vez → una sola sanción", async () => {
    const ctx = await contexto("2026-09-01"); // PRE-1002 vencio el 23/08: 9 dias de atraso
    const id = idPrestamoDemo("PRE-1002");
    const prestamo = (await ctx.repo.prestamo(id))!;
    await Promise.allSettled([devolverPrestamo(ctx, id), aplicarSancion(ctx, prestamo)]);
    assert.equal((await ctx.repo.sanciones()).filter((s) => s.loanId === id).length, 1);
  });

  test("concurrencia real: pago doble de la misma multa → un solo débito", async () => {
    const ctx = await contexto();
    ctx.core.saldos.set("u-ana", 100_000);
    const id = idSancionDemo("SAN-00031");
    await Promise.allSettled([pagarSancion(ctx, id, "u-ana"), pagarSancion(ctx, id, "u-ana")]);
    assert.deepEqual(ctx.core.debitos, [`penalty/${id}`]);
    assert.equal((await ctx.repo.sancion(id))!.estado, "cobrada");
  });

  test("outbox: el evento se guarda con la sanción y se pierde con ella si la transacción falla", async () => {
    const repo = await crear("2026-08-26");
    await repo.transaccion((r) => r.encolarEvento({ eventId: crypto.randomUUID(), eventType: "x.y.v1", envelope: { a: 1 } }));
    await assert.rejects(repo.transaccion(async (r) => {
      await r.encolarEvento({ eventId: crypto.randomUUID(), eventType: "x.y.v1", envelope: { a: 2 } });
      throw new Error("falla después de encolar");
    }));
    const pendientes = await repo.eventosPendientes(10);
    assert.deepEqual(pendientes.map((e) => e.envelope), [{ a: 1 }]);
    await repo.registrarFalloEvento(pendientes[0].eventId, "CORE caído", false);
    assert.equal((await repo.eventosPendientes(10)).length, 0, "espera antes del próximo intento");
  });

  test("migración 002: transaction_id se guarda y se lee", async () => {
    const repo = await crear("2026-08-26");
    const s = (await repo.sancion(idSancionDemo("SAN-00031")))!;
    await repo.actualizarSancion({ ...s, estado: "cobrada", fechaCobro: "2026-08-26", transaccionId: "3f8b39be-4050-4e3f-95d0-b6ed6c12ce9f" });
    assert.equal((await repo.sancion(s.id))!.transaccionId, "3f8b39be-4050-4e3f-95d0-b6ed6c12ce9f");
    assert.equal((await repo.sancionesPorCobrar(50)).some((x) => x.id === s.id), false);
  });

  test("los datos sobreviven a un segundo repositorio sobre el mismo pool (persistencia real)", async () => {
    const repo = await crear("2026-08-26");
    await repo.actualizarLibro({ ...(await repo.libro("9780132350884"))!, titulo: "Persistido" });
    assert.equal((await crearRepositorioMariaDB(pool).libro("9780132350884"))!.titulo, "Persistido");
  });
}

/** El pool de tests necesita varias conexiones para que la concurrencia sea real. */
function connParams(u: string): mariadb.PoolConfig {
  const x = new URL(u);
  return {
    host: x.hostname, port: Number(x.port || 3306), user: decodeURIComponent(x.username),
    password: decodeURIComponent(x.password), database: x.pathname.slice(1),
    allowPublicKeyRetrieval: x.searchParams.get("allowPublicKeyRetrieval") === "true",
  };
}
