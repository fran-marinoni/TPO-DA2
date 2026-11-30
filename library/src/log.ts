import pino from "pino";

/**
 * Logger estructurado (JSON por linea) de la Biblioteca. Cada linea lleva
 * `correlationId` cuando lo hay, para seguir un pedido entre CORE y Biblioteca.
 * Nivel con LOG_LEVEL (info por defecto; "silent" en los tests).
 */
export type Logger = pino.Logger;

export function crearLogger(nivel = process.env.LOG_LEVEL ?? "info"): Logger {
  return pino({ level: nivel, base: { servicio: "library" }, timestamp: pino.stdTimeFunctions.isoTime });
}

export const loggerSilencioso = (): Logger => pino({ level: "silent" });
