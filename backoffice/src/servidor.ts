/*
 * Backoffice simulado (G8): las lecturas internas de openapi-internas.yaml que
 * consume la Biblioteca, con el mismo contrato que el Backoffice real.
 *   GET /internal/v1/sites                   sedes (items + nextCursor)
 *   GET /internal/v1/users/{userId}          una persona (UserDetail)
 *   GET /internal/v1/rates/library-late-fee  multa base + diaria vigente (?siteId)
 * Solo entra un token de servicio emitido por el CORE (simulado: HS256 con su
 * JWT_SECRET) con backoffice:read (la ficha de personas pide backoffice:people:read).
 * Errores en problem+json.
 *
 * Solo para la demo: POST /mock/library-late-fee cambia la multa vigente (lo usa
 * `npm run publish:rate`), porque el Backoffice real la cambia desde su portal.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import jwt from "jsonwebtoken";
import { MULTAS, PERSONAS, rate, SEDES, type MultaVigente } from "./datos.js";

const secreto = process.env.JWT_SECRET;
if (!secreto) {
  console.error("[backoffice] Falta JWT_SECRET (el mismo del CORE simulado, para validar sus tokens de servicio).");
  process.exit(1);
}
const puerto = Number(process.env.PORT || 4002);
const host = process.env.BIND_HOST || "127.0.0.1";

const json = (res: ServerResponse, status: number, cuerpo: unknown, tipo = "application/json") => {
  res.writeHead(status, { "content-type": tipo }).end(JSON.stringify(cuerpo));
};
const problema = (res: ServerResponse, status: number, code: string, detail: string) =>
  json(res, status, { type: `https://uadenet.local/errors/${code.toLowerCase().replace(/_/g, "-")}`, title: code, status, code, detail }, "application/problem+json");

/** Token de servicio del CORE con backoffice:read. Un token de persona da 403 (ADR-0019). */
function autorizar(req: IncomingMessage, res: ServerResponse, permiso = "backoffice:read"): boolean {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
  let p: jwt.JwtPayload;
  try {
    if (!m) throw new Error("sin token");
    p = jwt.verify(m[1], secreto!, { algorithms: ["HS256"] }) as jwt.JwtPayload;
  } catch {
    problema(res, 401, "UNAUTHORIZED", "Falta un token de servicio válido del CORE.");
    return false;
  }
  if (!String(p.sub ?? "").startsWith("service:")) {
    problema(res, 403, "FORBIDDEN", "Estas rutas son solo para tokens de servicio.");
    return false;
  }
  if (!(p.permissions ?? []).includes(permiso)) {
    problema(res, 403, "FORBIDDEN", `El token de servicio no tiene el permiso ${permiso}.`);
    return false;
  }
  return true;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** La multa de la sede si tiene una propia; si no, la global. La mas reciente que ya rige. */
function multaVigente(siteId: string | null): MultaVigente | undefined {
  const ahora = Date.now();
  const rigen = MULTAS.filter((m) => Date.parse(m.effectiveFrom) <= ahora).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return (siteId ? rigen.find((m) => m.siteId === siteId) : undefined) ?? rigen.find((m) => m.siteId === null);
}

async function leerCuerpo(req: IncomingMessage): Promise<Record<string, unknown>> {
  let t = "";
  for await (const parte of req) t += parte;
  try { return JSON.parse(t || "{}"); } catch { return {}; }
}

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  const ruta = url.pathname;
  console.log(`[backoffice] ${req.method} ${url.pathname}${url.search}`);

  if (req.method === "GET" && ruta === "/health") return json(res, 200, { status: "ok" });

  if (req.method === "POST" && ruta === "/mock/library-late-fee") {
    const b = await leerCuerpo(req);
    const monto = (v: unknown) => (typeof v === "string" && /^\d+(\.\d{1,2})?$/.test(v) ? Number(v).toFixed(2) : undefined);
    const base = monto(b.base), daily = monto(b.daily);
    const siteId = typeof b.siteId === "string" ? b.siteId : null;
    const effectiveFrom = typeof b.effectiveFrom === "string" && !Number.isNaN(Date.parse(b.effectiveFrom)) ? new Date(b.effectiveFrom).toISOString() : undefined;
    if (!base || !daily || !effectiveFrom) return problema(res, 400, "VALIDATION_ERROR", "Mandá base, daily y effectiveFrom (date-time).");
    MULTAS.push({ base, daily, siteId, effectiveFrom });
    return json(res, 201, { base: rate(MULTAS.at(-1)!, "BASE"), daily: rate(MULTAS.at(-1)!, "DAILY") });
  }

  if (!ruta.startsWith("/internal/v1/")) return problema(res, 404, "NOT_FOUND", "Ruta inexistente.");
  if (req.method !== "GET") return problema(res, 405, "METHOD_NOT_ALLOWED", "Las rutas internas del Backoffice son de solo lectura.");
  // La ficha de una persona tiene datos personales: pide backoffice:people:read (card #78 de G8).
  if (!autorizar(req, res, ruta.startsWith("/internal/v1/users/") ? "backoffice:people:read" : "backoffice:read")) return;

  if (ruta === "/internal/v1/sites") {
    const status = url.searchParams.get("status");
    if (status && status !== "ACTIVE" && status !== "INACTIVE") return problema(res, 400, "VALIDATION_ERROR", "status debe ser ACTIVE o INACTIVE.");
    return json(res, 200, { items: SEDES.filter((s) => !status || s.status === status), nextCursor: null });
  }

  const persona = /^\/internal\/v1\/users\/([^/]+)$/.exec(ruta);
  if (persona) {
    const p = PERSONAS.find((x) => x.userId === decodeURIComponent(persona[1]));
    if (!p) return problema(res, 404, "USER_NOT_FOUND", "No existe esa persona.");
    return json(res, 200, p);
  }

  if (ruta === "/internal/v1/rates/library-late-fee") {
    const siteId = url.searchParams.get("siteId");
    if (siteId && !UUID.test(siteId)) return problema(res, 400, "VALIDATION_ERROR", "siteId debe ser un UUID.");
    const m = multaVigente(siteId);
    if (!m) return problema(res, 404, "RATE_NOT_FOUND", "No hay una multa vigente.");
    return json(res, 200, { base: rate(m, "BASE"), daily: rate(m, "DAILY") });
  }

  return problema(res, 404, "NOT_FOUND", "Ruta inexistente.");
});

servidor.listen(puerto, host, () => console.log(`[backoffice] Backoffice simulado en ${host}:${puerto}`));
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => servidor.close(() => process.exit(0)));
