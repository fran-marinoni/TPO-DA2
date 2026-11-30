import { STATUS_CODES } from "node:http";
import type { Response } from "express";

/**
 * Errores en application/problem+json (RFC 9457), como pide el contrato de
 * UADEnet: el cliente programa contra `code` y muestra `detail`.
 */
export function problema(res: Response, status: number, code: string, detail: string): void {
  res.status(status).type("application/problem+json").json({
    type: `https://uadenet.local/errors/${code.toLowerCase().replace(/_/g, "-")}`,
    title: STATUS_CODES[status] ?? "Error",
    status,
    code,
    detail,
    instance: res.req.originalUrl.split("?")[0],
    correlationId: res.locals.correlationId,
  });
}
