import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { timingSafeEqual } from "node:crypto";
import { LECTORES, passwordValida, type Lector } from "./usuarios.js";

export const MSG = {
  mailVacio: "Ingresá tu mail institucional.",
  dominio: "Usá tu mail institucional @uade.edu.ar.",
  passVacia: "Ingresá tu contraseña.",
  credenciales: "El mail o la contraseña no son correctos.",
};

export const rolesDe = (l: Lector) => (l.rol === "bibliotecario" ? ["librarian"] : ["student"]);
export const permisosDe = (l: Lector) =>
  l.rol === "bibliotecario" ? ["library:read", "library:admin"] : ["library:read", "library:loan", "library:pay"];

export const firmar = (l: Lector, secreto: string) =>
  jwt.sign({ sub: l.id, roles: rolesDe(l), permissions: permisosDe(l) }, secreto, { algorithm: "HS256", expiresIn: "8h" });

/** Valida credenciales; devuelve el lector o lanza {status, code, message}. */
export function autenticar(email: unknown, password: unknown): Lector {
  const mail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const pass = typeof password === "string" ? password : "";
  if (!mail) throw { status: 400, code: "VALIDATION_ERROR", message: MSG.mailVacio };
  if (!mail.endsWith("@uade.edu.ar")) throw { status: 400, code: "VALIDATION_ERROR", message: MSG.dominio };
  if (!pass) throw { status: 400, code: "VALIDATION_ERROR", message: MSG.passVacia };
  const l = LECTORES.find((u) => u.email.toLowerCase() === mail);
  if (!l || !passwordValida(pass)) throw { status: 401, code: "INVALID_CREDENTIALS", message: MSG.credenciales };
  return l;
}

/** Bearer -> res.locals.lector. */
export const exigirToken = (secreto: string): RequestHandler => (req, res, next) => {
  const m = /^Bearer (.+)$/.exec(req.header("authorization") ?? "");
  try {
    if (!m) throw new Error("sin token");
    const p = jwt.verify(m[1], secreto, { algorithms: ["HS256"], maxAge: "8h" }) as jwt.JwtPayload;
    const l = LECTORES.find((u) => u.id === p.sub);
    if (!l) throw new Error("usuario desconocido");
    res.locals.lector = l;
    next();
  } catch {
    res.status(401).json({ code: "INVALID_TOKEN", message: "Tu sesión venció. Iniciá sesión de nuevo." });
  }
};

/** Cliente de servicio registrado: clientId -> secreto, modulo y permisos (como los asigna el CORE real). */
export interface ClienteServicio { secret: string; service: string; permissions: string[] }

/** Permisos que el CORE real le da a cada modulo (verificado contra Railway el 06/11/2026 para library-service). */
export const PERMISOS_POR_MODULO: Record<string, string[]> = {
  // backoffice:read: el CORE se lo asigna a cada modulo que el Backoffice aprueba (para sus /internal/v1).
  library: ["events:publish", "wallet:debit:any", "webhooks:manage", "backoffice:read", "backoffice:people:read"],
};

/**
 * "library-service:secreto,otro-service:secreto2" -> clientes. El modulo es el
 * clientId sin "-service". Los permisos son los del CORE real para ese modulo.
 */
export function leerClientes(valor: string): Record<string, ClienteServicio> {
  const clientes: Record<string, ClienteServicio> = {};
  for (const par of valor.split(",").map((x) => x.trim()).filter(Boolean)) {
    const i = par.indexOf(":");
    if (i <= 0) continue;
    const clientId = par.slice(0, i);
    const service = clientId.replace(/-service$/, "");
    clientes[clientId] = { secret: par.slice(i + 1), service, permissions: PERMISOS_POR_MODULO[service] ?? [] };
  }
  return clientes;
}

const TTL_SERVICIO_S = 900;

/** POST /internal/v1/service-auth/token: valida clientId/clientSecret en tiempo constante y emite el token. */
export function emitirTokenServicio(clientes: Record<string, ClienteServicio>, secreto: string, clientId: unknown, clientSecret: unknown) {
  const c = typeof clientId === "string" ? clientes[clientId] : undefined;
  const dado = Buffer.from(typeof clientSecret === "string" ? clientSecret : "");
  const esperado = Buffer.from(c?.secret ?? "\0".repeat(32));
  const ok = c && dado.length === esperado.length && timingSafeEqual(dado, esperado);
  if (!ok) throw { status: 401, code: "AUTH_INVALID_CLIENT", message: "Las credenciales del cliente no son válidas." };
  const accessToken = jwt.sign(
    { sub: `service:${c.service}`, service: c.service, clientId, permissions: c.permissions, kind: "service" },
    secreto, { algorithm: "HS256", expiresIn: TTL_SERVICIO_S },
  );
  return { accessToken, expiresIn: TTL_SERVICIO_S, tokenType: "Bearer" as const };
}

export interface Servicio { service: string; clientId: string; permissions: string[] }

/** Bearer de servicio -> res.locals.servicio; `permiso` es el que exige la ruta (como el CORE real). */
export const exigirServicio = (secreto: string, permiso?: string): RequestHandler => (req, res, next) => {
  const m = /^Bearer (.+)$/.exec(req.header("authorization") ?? "");
  let p: jwt.JwtPayload | undefined;
  try {
    if (m) p = jwt.verify(m[1], secreto, { algorithms: ["HS256"] }) as jwt.JwtPayload;
  } catch {
    p = undefined;
  }
  if (!p || p.kind !== "service") {
    res.status(401).type("application/problem+json").json({
      type: "https://uadenet.local/errors/unauthorized", title: "Unauthorized", status: 401, code: "UNAUTHORIZED",
      detail: "Falta un token de servicio válido.",
    });
    return;
  }
  const servicio: Servicio = { service: p.service, clientId: p.clientId, permissions: p.permissions ?? [] };
  if (permiso && !servicio.permissions.includes(permiso)) {
    res.status(403).type("application/problem+json").json({
      type: "https://uadenet.local/errors/forbidden", title: "Forbidden", status: 403, code: "FORBIDDEN",
      detail: `El token no tiene el permiso ${permiso}.`,
    });
    return;
  }
  res.locals.servicio = servicio;
  next();
};
