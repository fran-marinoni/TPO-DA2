/*
 * Suscribe la Biblioteca a los eventos del Backoffice por webhook (contrato del CORE §10.4):
 *   POST /internal/v1/subscriptions { eventType, callbackUrl }  (permiso webhooks:manage)
 * El CORE verifica la URL (GET ?challenge=) y devuelve un secreto por suscripción: hay que
 * guardarlos en library/.env como WEBHOOK_SECRETS=secreto1,secreto2 y reiniciar la Biblioteca.
 *
 * Uso: npm run suscribir:eventos -w @uadenet/library            (lista las suscripciones)
 *      npm run suscribir:eventos -w @uadenet/library -- --crear (crea las que falten)
 * Usa CORE_URL con CORE_CLIENT_ID / CORE_CLIENT_SECRET.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { LOCATION_KEY, RATE_KEY } from "../integracion/backoffice.js";
import { ClienteServicio } from "../integracion/servicio.js";

// Solo CORE_URL (W-36): el CORE al que apunta este .env, nunca uno de prod por defecto.
const url = process.env.CORE_URL;
const clientId = process.env.CORE_CLIENT_ID;
const clientSecret = process.env.CORE_CLIENT_SECRET;
const callbackUrl = process.env.WEBHOOK_CALLBACK_URL || "https://asignia.app/uade-net/biblioteca-api/internal/v1/eventos";
if (!url || !clientId || !clientSecret) {
  console.error("Faltan CORE_URL, CORE_CLIENT_ID o CORE_CLIENT_SECRET en library/.env");
  process.exit(1);
}
const cliente = new ClienteServicio({ tokenUrl: url, clientId, clientSecret, timeoutMs: 15000 });
const correlationId = randomUUID();

const lista = await cliente.pedir("GET", `${url}/internal/v1/subscriptions`, { correlationId });
const existentes = (Array.isArray(lista.datos.items) ? lista.datos.items : Array.isArray(lista.datos) ? lista.datos : []) as { id?: string; eventType?: string; callbackUrl?: string; status?: string }[];
console.log(`CORE: ${url} · callback: ${callbackUrl}`);
console.log(`Suscripciones actuales (${lista.status}):`, existentes.map((s) => `${s.eventType} → ${s.callbackUrl} [${s.status ?? "?"}]`).join(" | ") || "ninguna");

if (process.argv.includes("--crear")) {
  const nuevos: string[] = [];
  for (const eventType of [RATE_KEY, LOCATION_KEY]) {
    if (existentes.some((s) => s.eventType === eventType && s.callbackUrl === callbackUrl)) {
      console.log(`  = ${eventType}: ya existe`);
      continue;
    }
    const r = await cliente.pedir("POST", `${url}/internal/v1/subscriptions`, { correlationId, body: { eventType, callbackUrl } });
    if (r.status >= 200 && r.status < 300) {
      const secreto = String(r.datos.secret ?? "");
      if (secreto) nuevos.push(secreto);
      console.log(`  + ${eventType}: creada (id ${String(r.datos.id ?? "?")}). Secreto ${secreto ? `recibido (…${secreto.slice(-4)})` : "NO vino en la respuesta"}`);
    } else {
      console.log(`  ✖ ${eventType}: ${r.status} ${String(r.datos.code ?? "")} ${String(r.datos.detail ?? "")}`);
      process.exitCode = 1;
    }
  }
  // El CORE devuelve cada secreto una sola vez: se guarda directo en .env (sin mostrarlo).
  if (nuevos.length && existsSync(".env")) {
    const env = readFileSync(".env", "utf8");
    const previos = /^WEBHOOK_SECRETS=(.*)$/m.exec(env)?.[1].split(",").map((x) => x.trim()).filter(Boolean) ?? [];
    const linea = `WEBHOOK_SECRETS=${[...previos, ...nuevos].join(",")}`;
    writeFileSync(".env", /^WEBHOOK_SECRETS=.*$/m.test(env) ? env.replace(/^WEBHOOK_SECRETS=.*$/m, linea) : `${env.trimEnd()}\n${linea}\n`, { mode: 0o600 });
    console.log(`Guardé ${nuevos.length} secreto(s) en library/.env (WEBHOOK_SECRETS). Reiniciá la Biblioteca para que los use.`);
  } else if (nuevos.length) {
    console.log("No encontré library/.env: guardá los secretos a mano en WEBHOOK_SECRETS.");
  }
}
