import { createHmac, timingSafeEqual } from "node:crypto";
import express, { Router } from "express";
import type { Repositorio } from "../datos/repositorio.js";
import { LOCATION_KEY, procesarMensaje, RATE_KEY } from "../integracion/backoffice.js";
import type { Logger } from "../log.js";
import { problema } from "./problema.js";

/*
 * Entrega de eventos por webhook (contrato del CORE §10.4), alternativa a la cola:
 *   GET  /internal/v1/eventos?topic=...&challenge=...  -> el CORE verifica la suscripción: devolvemos el challenge.
 *   POST /internal/v1/eventos                          -> el evento (envelope). Headers X-UADEnet-Event-Id y
 *        X-UADEnet-Signature: sha256=<hmac hex del cuerpo crudo con el secreto de la suscripción>.
 * Respuestas: 2xx confirma (aplicado, ignorado o reentrega ya procesada); 400 = inválido, no se reintenta;
 * 5xx = error transitorio, el CORE reintenta (10 s, 60 s, 600 s). Sin secreto configurado responde 503.
 */

const TIPOS = new Set([RATE_KEY, LOCATION_KEY]);

/** Compara la firma en tiempo constante contra cada secreto configurado (uno por suscripción). */
export function firmaValida(cuerpo: Buffer, firma: string | undefined, secretos: string[]): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(firma ?? "");
  if (!m) return false;
  const recibida = Buffer.from(m[1].toLowerCase(), "hex");
  return secretos.some((s) => {
    const esperada = createHmac("sha256", s).update(cuerpo).digest();
    return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
  });
}

export function rutasWebhook(deps: { repo: Repositorio; secretos: string[]; log: Logger }): Router {
  const r = Router();

  r.get("/internal/v1/eventos", (req, res) => {
    const topic = String(req.query.topic ?? "");
    const challenge = req.query.challenge;
    if (!TIPOS.has(topic) || typeof challenge !== "string" || !challenge) {
      problema(res, 404, "NOT_FOUND", "No hay suscripción para ese tipo de evento.");
      return;
    }
    res.type("text/plain").send(challenge);
  });

  r.post("/internal/v1/eventos", express.raw({ type: "*/*", limit: "256kb" }), async (req, res) => {
    if (!deps.secretos.length) {
      problema(res, 503, "WEBHOOK_NOT_CONFIGURED", "La recepción de eventos por webhook no está configurada.");
      return;
    }
    const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!firmaValida(cuerpo, req.header("x-uadenet-signature"), deps.secretos)) {
      problema(res, 401, "INVALID_SIGNATURE", "La firma del evento no es válida.");
      return;
    }
    let envelope: { eventId?: unknown; eventType?: unknown };
    try {
      envelope = JSON.parse(cuerpo.toString("utf8"));
    } catch {
      problema(res, 400, "EVENT_SCHEMA_INVALID", "El cuerpo no es JSON.");
      return;
    }
    const idHeader = req.header("x-uadenet-event-id");
    if (typeof envelope.eventId !== "string" || (idHeader && idHeader !== envelope.eventId)) {
      problema(res, 400, "EVENT_SCHEMA_INVALID", "Falta eventId o no coincide con X-UADEnet-Event-Id.");
      return;
    }
    try {
      const resultado = await procesarMensaje(deps.repo, String(envelope.eventType ?? ""), cuerpo);
      deps.log.info({ eventId: envelope.eventId, eventType: envelope.eventType, resultado, canal: "webhook" }, "evento recibido");
      if (resultado === "invalido") {
        problema(res, 400, "EVENT_SCHEMA_INVALID", "El evento no cumple el contrato.");
        return;
      }
      res.json({ eventId: envelope.eventId, status: resultado });
    } catch (e) {
      // Error transitorio (base caída, deadlock): 500 para que el CORE reintente.
      deps.log.error({ err: e, eventId: envelope.eventId }, "error procesando evento por webhook");
      problema(res, 500, "INTERNAL_ERROR", "No se pudo procesar el evento. Reintentá.");
    }
  });

  return r;
}
