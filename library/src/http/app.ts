import { readFileSync } from "node:fs";
import express from "express";
import swaggerUi from "swagger-ui-express";
import YAML from "yaml";
import type { AlmacenArchivos } from "../datos/archivos.js";
import type { Repositorio } from "../datos/repositorio.js";
import type { FechaISO } from "../dominio/tipos.js";
import type { PuertoCore } from "../integracion/core.js";
import { crearLogger, type Logger } from "../log.js";
import type { VerificadorJwt } from "../integracion/jwks.js";
import { autenticacion, correlacion, manejarErrores, type FirmaGateway } from "./middlewares.js";
import { rutasWebhook } from "./webhook.js";
import { problema } from "./problema.js";
import { crearRutas } from "./rutas.js";

export interface DepsApp {
  repo: Repositorio;
  core: PuertoCore;
  /** Archivos subidos (portadas). */
  archivos: AlmacenArchivos;
  gatewayKey: string;
  /** Validación del JWT del CORE real con su JWKS. Sin esto, solo se acepta el Gateway simulado. */
  verificadorJwt?: VerificadorJwt;
  /** Secretos de las suscripciones webhook del CORE (uno por suscripción). Vacío = webhook desactivado. */
  webhookSecretos?: string[];
  /** Validación de X-Core-Signature del Gateway real. Sin esto no se controla la firma. */
  firmaGateway?: FirmaGateway;
  hoy?: () => FechaISO;
  /** Logger estructurado; por defecto pino a stdout. */
  log?: Logger;
  /** Estado de RabbitMQ para /health/ready (si no se pasa, no se informa). */
  estadoMensajeria?: () => "conectado" | "desconectado";
}

export function crearApp(deps: DepsApp): express.Express {
  const log = deps.log ?? crearLogger();
  const app = express();
  app.disable("x-powered-by");
  app.use(correlacion(log));
  // Swagger y health quedan fuera de la autenticación (el Swagger es el contrato publicado).
  // Dos Swagger: el interno (la API que usa el frontend) y el de integraciones (lo que exponemos,
  // consumimos y publicamos hacia el CORE y el Backoffice).
  const leer = (archivo: string) => YAML.parse(readFileSync(new URL(`../../${archivo}`, import.meta.url), "utf8"));
  const doc = leer("openapi.yaml");
  const docIntegraciones = leer("openapi-integraciones.yaml");
  app.get("/docs-json", (_req, res) => { res.json(doc); });
  app.get("/docs/integraciones-json", (_req, res) => { res.json(docIntegraciones); });
  const opciones = { explorer: true, swaggerOptions: { urls: [{ url: "../docs-json", name: "API interna" }, { url: "./integraciones-json", name: "Integraciones" }] } };
  app.use("/docs/integraciones", swaggerUi.serveFiles(docIntegraciones), swaggerUi.setup(docIntegraciones, { customSiteTitle: "Biblioteca · Integraciones" }));
  app.use("/docs", swaggerUi.serveFiles(doc, opciones), swaggerUi.setup(doc, { ...opciones, customSiteTitle: "Biblioteca · API interna" }));
  // Health: sin gateway ni identidad (los usa el orquestador). live = el proceso responde;
  // ready = puede atender (la base contesta). RabbitMQ se informa pero no tumba el ready:
  // sin broker la Biblioteca funciona, solo no recibe novedades del Backoffice.
  app.get("/health/live", (_req, res) => { res.json({ status: "ok" }); });
  app.get("/health/ready", async (_req, res) => {
    const checks: Record<string, string> = {};
    try {
      await deps.repo.ping();
      checks.db = "up";
    } catch {
      checks.db = "down";
    }
    if (deps.estadoMensajeria) checks.rabbitmq = deps.estadoMensajeria() === "conectado" ? "up" : "down";
    res.status(checks.db === "up" ? 200 : 503).json({ status: checks.db === "up" ? "ok" : "unavailable", checks });
  });
  // Eventos por webhook (CORE §10.4): no pasan por el Gateway; se autentican con la firma HMAC.
  app.use(rutasWebhook({ repo: deps.repo, secretos: deps.webhookSecretos ?? [], log }));
  app.use(autenticacion(deps.gatewayKey, deps.verificadorJwt, deps.firmaGateway), express.json());
  // El Gateway real reescribe /api/v1/library/* a /api/v1/* (contrato §6); el simulado reenvía el path completo.
  const rutas = crearRutas(deps);
  app.use("/api/v1/library", rutas);
  app.use("/api/v1", rutas);
  app.use((_req, res) => problema(res, 404, "NOT_FOUND", "Recurso no encontrado."));
  app.use(manejarErrores(log));
  return app;
}
