/*
 * Para la demo: carga saldo en la billetera de un alumno del CORE simulado, como
 * lo haria el Portal del Estudiante (POST /api/v1/wallets/me/top-ups).
 *
 *   npm run cargar-saldo -w @uadenet/core -- ana.garcia@uade.edu.ar 5000
 *
 * Usa la contraseña de la demo (uade1234) y el CORE local (PORT de core/.env, 4000 por defecto).
 */
import { randomUUID } from "node:crypto";

const [email, monto = "5000"] = process.argv.slice(2);
const core = process.env.CORE_URL || `http://localhost:${process.env.PORT || 4000}`;
if (!email) {
  console.error("Uso: npm run cargar-saldo -w @uadenet/core -- <mail del alumno> [monto]");
  process.exit(1);
}
const login = await fetch(`${core}/api/v1/auth/login`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "uade1234" }),
});
const { token } = (await login.json()) as { token?: string };
if (!token) {
  console.error(`No se pudo entrar como ${email} (${login.status}).`);
  process.exit(1);
}
const r = await fetch(`${core}/api/v1/wallets/me/top-ups`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "idempotency-key": randomUUID() },
  body: JSON.stringify({ amount: Number(monto).toFixed(2), currency: "ARS", paymentMethodToken: "mock-approved" }),
});
const d = (await r.json()) as { status?: string; balanceAfter?: string; detail?: string };
if (!r.ok) {
  console.error(`No se pudo cargar: ${r.status} ${d.detail ?? ""}`);
  process.exit(1);
}
console.log(`Saldo cargado a ${email}: $${Number(monto).toFixed(2)} (${d.status}). Saldo actual: $${d.balanceAfter}.`);
