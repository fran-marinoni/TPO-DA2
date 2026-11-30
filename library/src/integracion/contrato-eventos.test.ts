import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { crearRepositorioEnMemoria } from "../datos/memoria.js";
import type { Penalty } from "../dominio/tipos.js";
import { eventoSancion } from "../servicios/eventos.js";
import { LOCATION_KEY, procesarMensaje, RATE_KEY } from "./backoffice.js";

/*
 * Validación contra los contratos del CORE (library/contratos/core, pasados el 19/11/2026):
 * el envelope (JSON Schema 2020-12) y el catálogo de campos obligatorios de `data`.
 * Se leen de los archivos: si el CORE cambia el contrato, se reemplazan y este test lo detecta.
 */
const leer = (archivo: string) => JSON.parse(readFileSync(new URL(`../../contratos/core/${archivo}`, import.meta.url), "utf8"));
const esquema = leer("event-envelope.schema.json");
const catalogo: Record<string, string[]> = leer("catalog.json");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Valida un envelope con las reglas del schema del CORE. Devuelve la lista de violaciones. */
function violaciones(ev: Record<string, unknown>): string[] {
  const p = esquema.properties;
  const v: string[] = [];
  for (const k of Object.keys(ev)) if (!(k in p)) v.push(`campo no permitido (additionalProperties: false): ${k}`);
  for (const k of esquema.required as string[]) if (!(k in ev)) v.push(`falta ${k}`);
  if (ev.specVersion !== p.specVersion.const) v.push("specVersion");
  if (typeof ev.eventType !== "string" || !new RegExp(p.eventType.pattern).test(ev.eventType)) v.push("eventType no cumple el patrón");
  if (!p.source.enum.includes(ev.source)) v.push("source fuera del enum");
  for (const k of ["eventId", "correlationId"]) if (typeof ev[k] !== "string" || !UUID.test(ev[k] as string)) v.push(`${k} no es UUID`);
  if (ev.causationId !== null && (typeof ev.causationId !== "string" || !UUID.test(ev.causationId))) v.push("causationId no es UUID ni null");
  if (typeof ev.occurredAt !== "string" || Number.isNaN(Date.parse(ev.occurredAt)) || !/T.*(Z|[+-]\d{2}:\d{2})$/.test(ev.occurredAt)) v.push("occurredAt no es date-time");
  if (typeof ev.subject !== "string" || ev.subject.length < p.subject.minLength) v.push("subject muy corto");
  const actor = ev.actor as Record<string, unknown> | undefined;
  if (!actor || Object.keys(actor).some((k) => !(k in p.actor.properties)) || !p.actor.properties.type.enum.includes(actor.type) || typeof actor.id !== "string") v.push("actor inválido");
  const data = ev.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") v.push("data no es objeto");
  else for (const k of catalogo[ev.eventType as string] ?? []) if (!(k in data)) v.push(`data.${k} es obligatorio (catálogo)`);
  return v;
}

test("library.penalty.applied.v1 que publica la Biblioteca cumple el envelope y el catálogo del CORE", () => {
  const sancion = { id: randomUUID(), userId: "00000000-0000-4000-8000-000000000102", loanId: randomUUID(), diasAtraso: 8, monto: 5500 } as Penalty;
  for (const correlacion of [randomUUID(), "job-" + randomUUID(), "no-es-uuid"]) {
    const ev = eventoSancion(sancion, correlacion) as unknown as Record<string, unknown>;
    assert.deepEqual(violaciones(ev), [], `correlationId de entrada: ${correlacion}`);
  }
});

test("el validador detecta lo que el CORE rechazaría (control del propio test)", () => {
  const ev = eventoSancion({ id: randomUUID(), userId: "u", loanId: randomUUID(), diasAtraso: 8, monto: 1 } as Penalty, randomUUID()) as unknown as Record<string, unknown>;
  assert.ok(violaciones({ ...ev, extra: 1 }).length);
  assert.ok(violaciones({ ...ev, eventType: "Library.Penalty" }).length);
  assert.ok(violaciones({ ...ev, data: { userId: "u" } }).length);
  assert.ok(violaciones({ ...ev, actor: { type: "robot", id: "x" } }).length);
});

test("la Biblioteca acepta los eventos del Backoffice con SOLO los campos obligatorios del catálogo", async () => {
  const repo = crearRepositorioEnMemoria("2026-08-26");
  const minimos: Record<string, Record<string, unknown>> = {
    [RATE_KEY]: { rateType: "LIBRARY_LATE_FEE", amount: "5000.00", currency: "ARS", effectiveFrom: "2026-11-01T03:00:00Z" },
    [LOCATION_KEY]: { locationId: "loc-9", siteId: "00000001-0000-4000-8000-000000000003", name: "Sala", capacity: 10, status: "ACTIVE" },
  };
  for (const [tipo, data] of Object.entries(minimos)) {
    assert.deepEqual(Object.keys(data).sort(), [...catalogo[tipo]].sort(), `el ejemplo de ${tipo} usa exactamente el catálogo`);
    const ev = { specVersion: "1.0", eventId: randomUUID(), eventType: tipo, source: "backoffice", occurredAt: "2026-11-19T12:00:00Z",
      subject: "x/1", correlationId: randomUUID(), causationId: null, actor: { type: "service", id: "backoffice-service" }, data };
    assert.deepEqual(violaciones(ev), []);
    assert.equal(await procesarMensaje(repo, tipo, Buffer.from(JSON.stringify(ev))), "aplicado", tipo);
  }
});
