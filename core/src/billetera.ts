import { randomUUID } from "node:crypto";
import { LECTORES } from "./usuarios.js";

/*
 * Billetera simulada con la semantica del CORE real (contrato §7):
 * - Idempotency-Key obligatoria: misma clave y mismo body devuelve la misma
 *   respuesta; misma clave con otro body es IDEMPOTENCY_CONFLICT.
 * - externalReference unica por modulo: otra clave sobre el mismo hecho es
 *   DUPLICATE_REFERENCE y trae el transactionId existente.
 * Montos en centavos enteros (nunca float).
 */

// Saldos iniciales de la demo (en centavos). Ana alcanza para UNA multa de $2.500: al arrancar la
// Biblioteca le debita una sola y la otra queda pendiente, para mostrar "sin saldo -> cargar -> pagar".
// u-camila no tiene saldo (rechazo por fondos insuficientes).
const inicial = (id: string) => (id === "u-ana" ? 250000 : id === "u-laura" || id === "u-camila" ? 0 : 250000);
const saldos = new Map<string, number>(LECTORES.map((l) => [l.id, inicial(l.id)]));

export interface Movimiento {
  transactionId: string;
  status: "POSTED";
  type: "DEBIT";
  concept: string;
  amount: string;
  currency: "ARS";
  balanceAfter: string;
  sourceModule: string;
  externalReference: string;
  userId: string;
  createdAt: string;
}

const porClave = new Map<string, { huella: string; movimiento: Movimiento }>();
const porReferencia = new Map<string, Movimiento>(); // `${sourceModule}|${externalReference}`

export const formato = (centavos: number) => (centavos / 100).toFixed(2);
export const saldoDe = (userId: string) => saldos.get(userId);

export interface PedidoDebito {
  userId: string; amount: string; concept: string; sourceModule: string; externalReference: string;
  description?: string; metadata?: unknown;
}

export type ResultadoDebito =
  | { estado: "ok" | "repetido"; movimiento: Movimiento }
  | { estado: "sin_fondos" | "sin_billetera" | "conflicto_clave" }
  | { estado: "referencia_duplicada"; movimiento: Movimiento };

export function debitar(clave: string, p: PedidoDebito): ResultadoDebito {
  const huella = JSON.stringify([p.userId, p.amount, p.concept, p.sourceModule, p.externalReference]);
  const previo = porClave.get(clave);
  if (previo) return previo.huella === huella ? { estado: "repetido", movimiento: previo.movimiento } : { estado: "conflicto_clave" };
  const ref = porReferencia.get(`${p.sourceModule}|${p.externalReference}`);
  if (ref) return { estado: "referencia_duplicada", movimiento: ref };

  const saldo = saldos.get(p.userId);
  if (saldo === undefined) return { estado: "sin_billetera" };
  const centavos = Math.round(Number(p.amount) * 100);
  if (saldo < centavos) return { estado: "sin_fondos" };
  saldos.set(p.userId, saldo - centavos);
  const movimiento: Movimiento = {
    transactionId: randomUUID(), status: "POSTED", type: "DEBIT", concept: p.concept, amount: formato(centavos), currency: "ARS",
    balanceAfter: formato(saldo - centavos), sourceModule: p.sourceModule, externalReference: p.externalReference,
    userId: p.userId, createdAt: new Date().toISOString(),
  };
  porClave.set(clave, { huella, movimiento });
  porReferencia.set(`${p.sourceModule}|${p.externalReference}`, movimiento);
  return { estado: "ok", movimiento };
}

export interface Carga {
  transactionId: string; status: "POSTED" | "REJECTED" | "PENDING"; type: "CREDIT"; concept: "TOP_UP";
  amount: string; currency: "ARS"; balanceAfter: string; createdAt: string;
}
const cargas = new Map<string, { huella: string; carga: Carga }>();

/**
 * Carga de saldo del propio usuario (POST /api/v1/wallets/me/top-ups del contrato).
 * El pago es simulado: "mock-approved" (por defecto) acredita, "mock-rejected" no,
 * "mock-pending" queda pendiente sin acreditar.
 */
export function cargarSaldo(clave: string, userId: string, amount: string, medio = "mock-approved"):
  { estado: "ok"; carga: Carga } | { estado: "conflicto_clave" | "sin_billetera" } {
  const huella = JSON.stringify([userId, amount, medio]);
  const previa = cargas.get(clave);
  if (previa) return previa.huella === huella ? { estado: "ok", carga: previa.carga } : { estado: "conflicto_clave" };
  const saldo = saldos.get(userId);
  if (saldo === undefined) return { estado: "sin_billetera" };
  const centavos = Math.round(Number(amount) * 100);
  const status = medio === "mock-rejected" ? "REJECTED" : medio === "mock-pending" ? "PENDING" : "POSTED";
  const nuevo = status === "POSTED" ? saldo + centavos : saldo;
  saldos.set(userId, nuevo);
  const carga: Carga = {
    transactionId: randomUUID(), status, type: "CREDIT", concept: "TOP_UP", amount: formato(centavos), currency: "ARS",
    balanceAfter: formato(nuevo), createdAt: new Date().toISOString(),
  };
  cargas.set(clave, { huella, carga });
  return { estado: "ok", carga };
}

export const buscarPorReferencia = (sourceModule: string, externalReference: string) =>
  porReferencia.get(`${sourceModule}|${externalReference}`);
