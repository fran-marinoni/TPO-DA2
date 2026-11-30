import * as m001 from "./001_inicial.js";
import * as m002 from "./002_cobro_y_outbox.js";
import * as m003 from "./003_tarifa_base_diaria.js";
import * as m004 from "./004_sin_reservas.js";
import * as m005 from "./005_sedes_del_backoffice.js";
import * as m006 from "./006_inbox_eventos.js";

export interface Migracion {
  version: number;
  nombre: string;
  sentencias: string[];
}

/**
 * Migraciones en orden. Una migracion aplicada NO se edita nunca: los cambios
 * van en una nueva (002_..., 003_...). MySQL no hace DDL transaccional, asi que
 * cada migracion tiene que poder reintentarse si falla a mitad de camino.
 */
export const MIGRACIONES: Migracion[] = [
  { version: 1, nombre: "inicial", sentencias: m001.sentencias },
  { version: 2, nombre: "cobro_y_outbox", sentencias: m002.sentencias },
  { version: 3, nombre: "tarifa_base_diaria", sentencias: m003.sentencias },
  { version: 4, nombre: "sin_reservas", sentencias: m004.sentencias },
  { version: 5, nombre: "sedes_del_backoffice", sentencias: m005.sentencias },
  { version: 6, nombre: "inbox_eventos", sentencias: m006.sentencias },
];
