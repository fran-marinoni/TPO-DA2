import type { User } from "@/lib/domain/types";
import { aUsuario, type LectorDto } from "./adaptadores";
import { clienteConsultas } from "./consultas";
import { ApiError } from "./errors";
import { borrarSesion, cerrarSesionEnCore, guardarSesion, leerSesion, pedir, pedirConToken } from "./http";

/* ---------------------------------------------------------------
   POST /api/v1/auth/login
   Body: { email, password }
     CORE real:     { accessToken, expiresIn, user: { id, email, roles, ... } }
     CORE simulado: { token, user }
   El perfil (nombre, legajo, sede) se pide después a la Biblioteca: GET /me,
   que lo arma con el Backoffice, porque el CORE real no lo trae.
   --------------------------------------------------------------- */

/**
 * Credenciales que se muestran en el login solo en modo demo
 * (NEXT_PUBLIC_DEMO=true en el build). Sin el flag no llegan al bundle:
 * la condicion es constante y el minificador descarta la lista.
 */
export const MODO_DEMO = process.env.NEXT_PUBLIC_DEMO === "true";

const CUENTAS = [
  {
    email: "ana.garcia@uade.edu.ar",
    password: "uade1234",
    descripcion: "Estudiante — 4 préstamos y 1 sanción pendiente",
  },
  {
    email: "laura.fernandez@uade.edu.ar",
    password: "uade1234",
    descripcion: "Bibliotecaria — panel bibliotecario",
  },
] as const;

export const CUENTAS_DEMO: readonly (typeof CUENTAS)[number][] = MODO_DEMO ? CUENTAS : [];

export async function login(email: string, password: string): Promise<User> {
  const normalizado = email.trim().toLowerCase();

  // El dominio permitido lo valida el CORE; aca solo se evita mandar el form vacio.
  if (!normalizado) throw new ApiError("Ingresá tu mail institucional.");
  if (!password) throw new ApiError("Ingresá tu contraseña.");

  const r = await pedir<{ token?: string; accessToken?: string }>("POST", "/api/v1/auth/login", { email: normalizado, password });
  const token = r.accessToken ?? r.token;
  if (!token) throw new ApiError("No pudimos iniciar sesión. Intentá de nuevo.");
  const usuario = aUsuario(await pedirConToken<LectorDto>("GET", "/me", token));
  guardarSesion({ token, usuario });
  return usuario;
}

export async function logout(): Promise<void> {
  // Las consultas en pantalla no tienen que volver a salir: el token queda revocado.
  await clienteConsultas.cancelQueries();
  await cerrarSesionEnCore();
  clienteConsultas.clear();
  borrarSesion();
}

/** Usuario de la sesión actual, o null si nadie inició sesión. */
export function usuarioActual(): User | null {
  return leerSesion()?.usuario ?? null;
}
