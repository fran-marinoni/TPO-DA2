import express from "express";
import cors from "cors";
import { autenticar, emitirTokenServicio, exigirServicio, exigirToken, firmar, type ClienteServicio, type Servicio } from "./auth.js";
import { buscarPorReferencia, cargarSaldo, debitar, formato, saldoDe } from "./billetera.js";
import { listar, publicar } from "./eventos.js";
import { gateway } from "./gateway.js";
import { LECTORES, lectorDto, type Lector } from "./usuarios.js";

export interface DepsCore {
  jwtSecret: string; gatewayKey: string;
  /** Clientes de servicio (clientId -> secreto, modulo y permisos). */
  serviceClients: Record<string, ClienteServicio>;
  libraryUrl: string; frontendOrigin: string; log?: boolean;
}

export function crearApp(deps: DepsCore): express.Express {
  if (!deps.jwtSecret || !deps.gatewayKey || Object.keys(deps.serviceClients).length === 0) {
    throw new Error("Faltan JWT_SECRET, GATEWAY_KEY o SERVICE_CLIENTS.");
  }
  const log = (l: string) => { if (deps.log) console.log(l); };
  const app = express();
  app.use(cors({
    origin: deps.frontendOrigin,
    allowedHeaders: ["Authorization", "Content-Type", "X-Correlation-Id"],
    exposedHeaders: ["X-Correlation-Id"],
  }));
  const token = exigirToken(deps.jwtSecret);

  app.post("/api/v1/auth/login", express.json(), (req, res) => {
    const lector = autenticar(req.body?.email, req.body?.password);
    res.json({ token: firmar(lector, deps.jwtSecret), user: lectorDto(lector) });
  });

  app.get("/api/v1/wallets/me", token, (_req, res) => {
    res.json({ balance: formato(saldoDe((res.locals.lector as Lector).id) ?? 0), currency: "ARS" });
  });

  // Carga de saldo (contrato: la usa el Portal del Estudiante). En la demo sirve para pagar una multa pendiente.
  app.post("/api/v1/wallets/me/top-ups", token, express.json(), (req, res) => {
    const clave = req.header("idempotency-key");
    const { amount, currency, paymentMethodToken } = req.body ?? {};
    const problema = (status: number, code: string, detail: string) =>
      res.status(status).type("application/problem+json").json({ status, code, detail });
    if (!clave) return void problema(400, "IDEMPOTENCY_KEY_REQUIRED", "Falta el header Idempotency-Key.");
    if (typeof amount !== "string" || !/^\d{1,9}(\.\d{1,2})?$/.test(amount) || !(Number(amount) > 0) || currency !== "ARS"
      || (paymentMethodToken !== undefined && !["mock-approved", "mock-rejected", "mock-pending"].includes(paymentMethodToken))) {
      return void problema(400, "WALLET_INVALID_AMOUNT", "Monto, moneda o medio de pago inválidos.");
    }
    const r = cargarSaldo(clave, (res.locals.lector as Lector).id, amount, paymentMethodToken);
    if (r.estado === "ok") res.status(201).json(r.carga);
    else if (r.estado === "sin_billetera") problema(404, "WALLET_NOT_FOUND", "La billetera no existe.");
    else problema(409, "IDEMPOTENCY_CONFLICT", "La Idempotency-Key ya se usó con otro body.");
  });

  app.all("/api/v1/library/*splat", token, ...gateway({ libraryUrl: deps.libraryUrl, gatewayKey: deps.gatewayKey, log }));

  /*
   * Rutas internas con el contrato del CORE real: token de servicio (Bearer),
   * permisos por ruta, problem+json, Idempotency-Key en el debito y envelope en
   * los eventos. Los datos de las personas no son del CORE: la Biblioteca los
   * lee del Backoffice (GET /internal/v1/users/{userId}).
   */
  const problema = (res: express.Response, status: number, code: string, detail: string, extra: object = {}) =>
    res.status(status).type("application/problem+json").json({
      type: `https://uadenet.local/errors/${code.toLowerCase().replace(/_/g, "-")}`, title: code, status, code, detail, ...extra,
    });
  const servicio = (permiso?: string) => exigirServicio(deps.jwtSecret, permiso);
  const interno = express.Router();
  interno.use(express.json());

  interno.post("/service-auth/token", (req, res) => {
    res.json(emitirTokenServicio(deps.serviceClients, deps.jwtSecret, req.body?.clientId, req.body?.clientSecret));
  });

  const CONCEPTOS = ["TOP_UP", "PAYROLL", "SCHOLARSHIP", "ADJUSTMENT", "LIBRARY_FINE", "DINING_RESERVATION", "STORE_PURCHASE", "EVENT_REGISTRATION", "REFUND"];
  interno.post("/wallets/:userId/debits", servicio("wallet:debit:any"), (req, res) => {
    const clave = req.header("idempotency-key");
    if (!clave) {
      problema(res, 400, "IDEMPOTENCY_KEY_REQUIRED", "Falta el header Idempotency-Key.");
      return;
    }
    const { amount, currency, concept, sourceModule, externalReference, description, metadata } = req.body ?? {};
    if (typeof amount !== "string" || !/^\d{1,9}(\.\d{1,2})?$/.test(amount) || !(Number(amount) > 0) || currency !== "ARS"
      || !CONCEPTOS.includes(concept) || typeof sourceModule !== "string" || typeof externalReference !== "string" || !externalReference) {
      problema(res, 400, "WALLET_INVALID_AMOUNT", "Monto, moneda, concepto o referencia inválidos.");
      return;
    }
    if (sourceModule !== (res.locals.servicio as Servicio).service) {
      problema(res, 403, "WALLET_SOURCE_MISMATCH", "sourceModule no coincide con el módulo del token.");
      return;
    }
    const r = debitar(clave, { userId: String(req.params.userId), amount, concept, sourceModule, externalReference, description, metadata });
    if (r.estado === "sin_billetera") problema(res, 404, "WALLET_NOT_FOUND", "La billetera no existe.");
    else if (r.estado === "conflicto_clave") problema(res, 409, "IDEMPOTENCY_CONFLICT", "La Idempotency-Key ya se usó con otro body.");
    else if (r.estado === "referencia_duplicada") {
      problema(res, 409, "DUPLICATE_REFERENCE", "Ese hecho ya fue cobrado.", { transactionId: r.movimiento.transactionId });
    } else if (r.estado === "ok" || r.estado === "repetido") res.status(201).json(r.movimiento);
    else problema(res, 422, "WALLET_INSUFFICIENT_FUNDS", "Saldo insuficiente.");
  });

  interno.get("/wallet-transactions/by-reference", servicio("wallet:debit:any"), (req, res) => {
    const { sourceModule, externalReference } = req.query;
    const m = typeof sourceModule === "string" && typeof externalReference === "string"
      ? buscarPorReferencia(sourceModule, externalReference) : undefined;
    if (!m) problema(res, 404, "WALLET_TRANSACTION_NOT_FOUND", "No hay movimientos con esa referencia.");
    else res.json(m);
  });

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  interno.post("/events", servicio("events:publish"), (req, res) => {
    const e = req.body ?? {};
    const valido = e.specVersion === "1.0" && UUID.test(e.eventId ?? "") && typeof e.eventType === "string"
      && /^[a-z]+\.[a-z.-]+\.v\d+$/.test(e.eventType) && typeof e.source === "string" && !Number.isNaN(Date.parse(e.occurredAt))
      && typeof e.subject === "string" && UUID.test(e.correlationId ?? "") && (e.causationId === null || UUID.test(e.causationId ?? ""))
      && ["user", "service", "system"].includes(e.actor?.type) && typeof e.actor?.id === "string"
      && e.data !== null && typeof e.data === "object";
    if (!valido) {
      problema(res, 400, "EVENT_SCHEMA_INVALID", "El envelope del evento no es válido.");
      return;
    }
    if (e.source !== (res.locals.servicio as Servicio).service) {
      problema(res, 403, "EVENT_SOURCE_MISMATCH", "source no coincide con el módulo del token.");
      return;
    }
    const r = publicar(e);
    if (r === "conflicto") problema(res, 409, "EVENT_ID_CONFLICT", "Ese eventId ya existe con otro contenido.");
    else res.status(202).json({ eventId: e.eventId, status: "ACCEPTED" });
  });
  interno.get("/events", servicio("events:read"), (_req, res) => { res.json({ items: listar(), nextCursor: null }); });
  app.use("/internal/v1", interno);

  app.use(((err, _req, res, _next) => {
    if (err?.status && err?.code) res.status(err.status).json({ code: err.code, message: err.message, detail: err.message });
    else if (err?.type === "entity.parse.failed" || (err?.status >= 400 && err?.status < 500)) res.status(err.status ?? 400).json({ code: "VALIDATION_ERROR", message: err.status === 413 ? "El cuerpo de la solicitud es demasiado grande." : err.status === 415 ? "Tipo de contenido no soportado." : "El cuerpo de la solicitud no es un JSON válido." });
    else { log(`[core] ERROR ${err?.stack ?? err}`); res.status(500).json({ code: "INTERNAL_ERROR", message: "Ocurrió un error inesperado. Intentá de nuevo." }); }
  }) as express.ErrorRequestHandler);
  return app;
}
