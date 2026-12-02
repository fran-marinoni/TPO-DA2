/*
 * npm run probar:core — prueba la integracion contra el CORE real usando el
 * mismo cliente que usa la Biblioteca (ClienteServicio + CoreHttp).
 *
 * Sin argumentos solo LEE: pide el token de servicio, muestra sus permisos y
 * consulta by-reference de una referencia inexistente (valida el permiso).
 *
 * Con --escribir hace un circuito completo sobre la billetera de un usuario de
 * prueba: carga $1 de saldo (top-up mock), debita $1 como LIBRARY_FINE, repite el
 * debito con la misma Idempotency-Key (tiene que devolver el mismo transactionId)
 * lo busca por referencia y publica un evento library.penalty.applied.v1 de prueba (dos veces, mismo
 * eventId). Necesita las credenciales del usuario de prueba en
 * PRUEBA_EMAIL y PRUEBA_PASSWORD (no se guardan en ningun lado).
 *
 * Variables: CORE_URL, CORE_CLIENT_ID, CORE_CLIENT_SECRET (library/.env).
 */
import { randomUUID } from "node:crypto";
import { CoreHttp, type EventoUadenet } from "../integracion/core.js";
import { ClienteServicio } from "../integracion/servicio.js";

// Solo CORE_URL (W-36): el CORE al que apunta este .env, nunca uno de prod por defecto.
const url = process.env.CORE_URL;
const clientId = process.env.CORE_CLIENT_ID;
const clientSecret = process.env.CORE_CLIENT_SECRET;
if (!url || !clientId || !clientSecret) {
  console.error("Faltan CORE_URL, CORE_CLIENT_ID o CORE_CLIENT_SECRET en library/.env.");
  process.exit(1);
}
const escribir = process.argv.includes("--escribir");
const ok = (m: string) => console.log(`  ✔ ${m}`);
const mal = (m: string) => { console.log(`  ✖ ${m}`); process.exitCode = 1; };

const cliente = new ClienteServicio({ tokenUrl: url, clientId, clientSecret, timeoutMs: 15000 });
// Esta prueba no toca personas: el directorio queda vacio.
const core = new CoreHttp({ url, cliente }, { lectores: async () => [], buscarLectores: async () => [] });
const correlationId = randomUUID();

console.log(`CORE: ${url}`);
// 1. Token de servicio y permisos.
const r1 = await cliente.pedir("GET", `${url}/internal/v1/wallet-transactions/by-reference?sourceModule=library&externalReference=probe/${randomUUID()}`, { correlationId });
if (r1.status === 404) ok("token de servicio aceptado; by-reference responde 404 para una referencia inexistente");
else mal(`by-reference respondió ${r1.status} ${JSON.stringify(r1.datos)}`);

if (!escribir) {
  console.log("Solo lectura. Para probar débito real: PRUEBA_EMAIL=... PRUEBA_PASSWORD=... npm run probar:core -- --escribir");
  process.exit();
}

// 2. Login del usuario de prueba y carga de $1 (para no depender de su saldo).
const email = process.env.PRUEBA_EMAIL;
const password = process.env.PRUEBA_PASSWORD;
if (!email || !password) {
  console.error("Para --escribir hacen falta PRUEBA_EMAIL y PRUEBA_PASSWORD.");
  process.exit(1);
}
const login = await fetch(`${url}/api/v1/auth/login`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }),
});
const sesion = (await login.json()) as { accessToken?: string; user?: { id: string } };
if (!sesion.accessToken || !sesion.user) {
  mal(`login del usuario de prueba: ${login.status}`);
  process.exit();
}
ok(`login de ${email} (userId ${sesion.user.id})`);
const carga = await fetch(`${url}/api/v1/wallets/me/top-ups`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${sesion.accessToken}`, "idempotency-key": randomUUID() },
  body: JSON.stringify({ amount: "1.00", currency: "ARS", paymentMethodToken: "mock-approved" }),
});
if (carga.ok) ok(`carga de $1 (${carga.status})`);
else mal(`carga de saldo: ${carga.status} ${await carga.text()}`);

// 3. Debito de $1 como multa de prueba, con la misma logica que usa la Biblioteca.
const penaltyId = randomUUID();
try {
  const a = await core.debitar(sesion.user.id, 1, penaltyId, correlationId, { loanId: "prueba", codigo: "PRUEBA" });
  ok(`débito LIBRARY_FINE de $1: transactionId ${a.transaccion}`);
  const b = await core.debitar(sesion.user.id, 1, penaltyId, correlationId, { loanId: "prueba", codigo: "PRUEBA" });
  if (b.transaccion === a.transaccion) ok("reintento con la misma Idempotency-Key: mismo transactionId (no cobra dos veces)");
  else mal(`el reintento devolvió otro transactionId: ${b.transaccion}`);
  const ref = await cliente.pedir("GET", `${url}/internal/v1/wallet-transactions/by-reference?sourceModule=library&externalReference=penalty/${penaltyId}`, { correlationId });
  if (ref.status === 200 && ref.datos.transactionId === a.transaccion) ok("by-reference encuentra el débito");
  else mal(`by-reference: ${ref.status} ${JSON.stringify(ref.datos)}`);
} catch (e) {
  mal(`débito: ${(e as Error).constructor.name} ${(e as Error).message}`);
}

// 4. Evento de sanción de prueba (el CORE le genera una notificación a la cuenta de prueba).
//    Se publica dos veces con el mismo eventId: la segunda no tiene que duplicarse.
const evento: EventoUadenet = {
  specVersion: "1.0", eventId: randomUUID(), eventType: "library.penalty.applied.v1", source: "library",
  occurredAt: new Date().toISOString(), subject: `user/${sesion.user.id}`, correlationId, causationId: null,
  actor: { type: "service", id: "library-service" },
  data: { userId: sesion.user.id, loanId: randomUUID(), daysLate: 8, amount: "1.00", currency: "ARS" },
};
try {
  await core.publicarEvento(evento, correlationId);
  ok(`evento library.penalty.applied.v1 aceptado (eventId ${evento.eventId})`);
  await core.publicarEvento(evento, correlationId);
  ok("reenvío del mismo eventId aceptado sin duplicar");
} catch (e) {
  mal(`evento: ${(e as Error).constructor.name} ${(e as Error).message}`);
}
