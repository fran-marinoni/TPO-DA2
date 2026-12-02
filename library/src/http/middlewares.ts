import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { CoreNoDisponible } from "../integracion/core.js";
import { TokenInvalido, type Claims, type VerificadorJwt } from "../integracion/jwks.js";
import type { Rol } from "../dominio/tipos.js";
import { ErrorDuplicado } from "../datos/repositorio.js";
import type { Logger } from "../log.js";
import { ErrorNegocio } from "../servicios/errores.js";
import { problema } from "./problema.js";

export interface Usuario { id: string; rol: Rol }

const prohibido = (res: Parameters<RequestHandler>[1]) =>
  problema(res, 403, "FORBIDDEN", "No tenés permisos para realizar esta acción.");

/** Acepta el X-Correlation-Id del gateway solo si tiene forma razonable; si no, genera uno. */
const CORRELACION_VALIDA = /^[\w.:-]{1,100}$/;

export const correlacion = (log: Logger): RequestHandler => (req, res, next) => {
  const recibido = req.header("x-correlation-id");
  const id = recibido && CORRELACION_VALIDA.test(recibido) ? recibido : randomUUID();
  res.locals.correlationId = id;
  res.set("x-correlation-id", id);
  const t0 = Date.now();
  res.on("finish", () =>
    log.info({ correlationId: id, method: req.method, path: req.originalUrl.split("?")[0], status: res.statusCode, ms: Date.now() - t0 }, "pedido"));
  next();
};

/** Roles del Gateway, en minúscula (CORE simulado) o mayúscula (CORE real: STUDENT, LIBRARIAN) -> rol interno. */
export function rolDe(roles: string[]): Rol | null {
  const r = roles.map((x) => x.trim().toLowerCase());
  return r.includes("librarian") ? "bibliotecario" : r.includes("student") ? "estudiante" : null;
}

/**
 * Autenticación de los pedidos a la API. Se acepta una de dos formas:
 *  1. Gateway del CORE real: `Authorization: Bearer <JWT de la persona>`. El JWT se valida
 *     localmente con el JWKS del CORE (firma RS256, iss, aud, exp; contrato §4) y la
 *     identidad sale de sus claims (`sub`, `roles`). Si además viene `X-User-Id`, tiene que
 *     coincidir con `sub`.
 *  2. Gateway del CORE simulado (desarrollo y demo): `X-Gateway-Key` + `X-User-Id` + `X-User-Roles`.
 * Sin ninguna de las dos -> 401. Los headers de identidad solos nunca alcanzan.
 */
/** Firma del Gateway del CORE real (X-Core-Signature). */
export interface FirmaGateway {
  secreto: string;
  /** Prefijo que el proxy le saca a la ruta antes de llegar a la app y que el CORE incluye al firmar. */
  prefijo: string;
  /** Diferencia máxima de reloj aceptada (por defecto, 5 minutos). */
  toleranciaMs?: number;
}

/**
 * X-Core-Signature = HMAC-SHA256 (hex) con el secreto del Gateway de:
 *   MÉTODO \n ruta completa sin query (con el prefijo público) \n sub \n X-Correlation-Id \n X-Core-Timestamp
 * Se compara en tiempo constante y se rechaza un timestamp a más de 5 minutos.
 */
export function firmaGatewayValida(req: Parameters<RequestHandler>[0], sub: string, f: FirmaGateway): boolean {
  const firma = req.header("x-core-signature") ?? "";
  const ts = req.header("x-core-timestamp") ?? "";
  if (!/^[0-9a-f]{64}$/i.test(firma) || !/^\d{10,16}$/.test(ts)) return false;
  if (Math.abs(Date.now() - Number(ts)) > (f.toleranciaMs ?? 5 * 60 * 1000)) return false;
  const ruta = f.prefijo + req.originalUrl.split("?")[0];
  const texto = [req.method.toUpperCase(), ruta, sub, req.header("x-correlation-id") ?? "", ts].join("\n");
  const esperada = createHmac("sha256", f.secreto).update(texto).digest();
  const recibida = Buffer.from(firma.toLowerCase(), "hex");
  return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
}

export const autenticacion = (clave: string, verificador?: VerificadorJwt, firma?: FirmaGateway): RequestHandler => {
  if (!clave && !verificador) throw new Error("Falta GATEWAY_KEY o JWT_JWKS_URL: la Biblioteca no arranca sin forma de autenticar.");
  const esperada = Buffer.from(clave ?? "");
  // Con el Gateway real (JWKS) el modo simulado queda apagado: X-Gateway-Key + X-User-* no alcanzan (W-24).
  const claveOk = (req: Parameters<RequestHandler>[0]) => {
    if (!clave || verificador) return false;
    const recibida = Buffer.from(req.header("x-gateway-key") ?? "");
    return recibida.length === esperada.length && timingSafeEqual(recibida, esperada);
  };
  const fijar = (res: Parameters<RequestHandler>[1], next: () => void, id: string, roles: string[]) => {
    const rol = rolDe(roles);
    if (!rol) {
      prohibido(res);
      return;
    }
    res.locals.usuario = { id, rol } satisfies Usuario;
    next();
  };

  return async (req, res, next) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(req.header("authorization") ?? "")?.[1];
    if (bearer && verificador) {
      let claims: Claims;
      try {
        claims = await verificador.verificar(bearer);
      } catch (e) {
        if (e instanceof TokenInvalido) {
          problema(res, 401, "UNAUTHENTICATED", `Iniciá sesión de nuevo. ${e.message}`);
          return;
        }
        // El JWKS no respondió y no hay claves en caché: no se puede validar.
        problema(res, 503, "CORE_UNAVAILABLE", "No pudimos validar tu sesión en este momento. Intentá de nuevo en unos minutos.");
        return;
      }
      // Con el secreto configurado, el pedido tiene que venir firmado por el Gateway (defensa en profundidad).
      if (firma && !firmaGatewayValida(req, claims.sub, firma)) {
        problema(res, 401, "INVALID_GATEWAY_SIGNATURE", "La solicitud no viene firmada por el Gateway del CORE.");
        return;
      }
      const delGateway = req.header("x-user-id");
      if (delGateway && delGateway !== claims.sub) {
        problema(res, 401, "UNAUTHENTICATED", "La identidad del Gateway no coincide con el token.");
        return;
      }
      fijar(res, next, claims.sub, Array.isArray(claims.roles) ? claims.roles : []);
      return;
    }
    if (!claveOk(req)) {
      problema(res, 401, "GATEWAY_REQUIRED", "Las solicitudes deben pasar por el Gateway.");
      return;
    }
    const id = req.header("x-user-id");
    if (!id) {
      problema(res, 401, "UNAUTHENTICATED", "Iniciá sesión para continuar.");
      return;
    }
    fijar(res, next, id, (req.header("x-user-roles") ?? "").split(","));
  };
};

export const permitir = (...roles: Rol[]): RequestHandler => (_req, res, next) => {
  if (!roles.includes((res.locals.usuario as Usuario).rol)) {
    prohibido(res);
    return;
  }
  next();
};

export const manejarErrores = (log: Logger): ErrorRequestHandler => (err, _req, res, _next) => {
  if (err instanceof ErrorNegocio) {
    problema(res, err.status, err.code, err.message);
  } else if (err instanceof CoreNoDisponible) {
    problema(res, 503, "CORE_UNAVAILABLE", "No pudimos obtener los datos de UADEnet en este momento. Intentá de nuevo en unos minutos.");
  } else if (err instanceof ZodError) {
    problema(res, 400, "VALIDATION_ERROR", err.issues[0]?.message ?? "Datos inválidos.");
  } else if (err instanceof ErrorDuplicado) {
    // Red de seguridad: los servicios traducen los duplicados esperables a un error con su propio codigo.
    problema(res, 409, "CONFLICT", "La operación choca con datos existentes. Revisá e intentá de nuevo.");
  } else if (err?.type === "entity.too.large") {
    problema(res, 413, "PAYLOAD_TOO_LARGE", "El archivo o los datos enviados superan el tamaño permitido.");
  } else if (err?.type === "entity.parse.failed") {
    problema(res, 400, "VALIDATION_ERROR", "El cuerpo de la solicitud no es un JSON válido.");
  } else {
    log.error({ correlationId: res.locals.correlationId, err }, "error no controlado");
    problema(res, 500, "INTERNAL_ERROR", "Ocurrió un error inesperado. Intentá de nuevo.");
  }
};
