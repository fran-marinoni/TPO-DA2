import { crearApp } from "./app.js";
import { leerClientes } from "./auth.js";

const env = (k: string, d = "") => process.env[k] ?? d;
const app = crearApp({
  jwtSecret: env("JWT_SECRET"), gatewayKey: env("GATEWAY_KEY"),
  // "library-service:<secreto>": los mismos clientId/clientSecret que entrega el CORE real.
  serviceClients: leerClientes(env("SERVICE_CLIENTS")),
  libraryUrl: env("LIBRARY_URL", "http://127.0.0.1:4001"),
  frontendOrigin: env("FRONTEND_ORIGIN", "http://localhost:3000"), log: true,
});
const puerto = Number(env("PORT", "4000"));
app.listen(puerto, "127.0.0.1", () => console.log(`[core] escuchando en 127.0.0.1:${puerto}`));
