import { clienteConsultas } from "./consultas";
import type { User } from "@/lib/domain/types";
import { ApiError } from "./errors";

const CORE_URL = process.env.NEXT_PUBLIC_CORE_URL ?? "http://localhost:4000";
const RUTA_LOGIN = "/api/v1/auth/login";
const RUTA_REFRESH = "/api/v1/auth/refresh";
/**
 * CORE real: el refresh token viaja en una cookie HttpOnly del dominio del CORE
 * (SameSite=None; Secure). Para que el navegador la guarde y la mande, las rutas de
 * /api/v1/auth van con credentials: "include". El CORE simulado no usa cookies.
 */
export const CORE_CON_COOKIES = process.env.NEXT_PUBLIC_CORE_COOKIES === "true";
const CLAVE_SESION = "uadenet-sesion";

/* --- Sesion (sessionStorage) ---------------------------------- */

export interface Sesion {
  token: string;
  usuario: User;
}

const oyentesSesion = new Set<() => void>();
// Cache por texto crudo: useSyncExternalStore pide la misma referencia mientras nada cambie.
let crudo: string | null = null;
let cache: Sesion | null = null;

export function leerSesion(): Sesion | null {
  if (typeof window === "undefined") return null;
  let actual: string | null = null;
  try {
    actual = window.sessionStorage.getItem(CLAVE_SESION);
  } catch {
    return null;
  }
  if (actual !== crudo) {
    crudo = actual;
    try {
      cache = actual ? (JSON.parse(actual) as Sesion) : null;
    } catch {
      cache = null;
    }
  }
  return cache;
}

export function guardarSesion(sesion: Sesion): void {
  try {
    window.sessionStorage.setItem(CLAVE_SESION, JSON.stringify(sesion));
  } catch {
    /* sin storage no hay sesion persistente: el usuario tendra que reingresar */
  }
  oyentesSesion.forEach((fn) => fn());
}

export function borrarSesion(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(CLAVE_SESION);
  } catch {
    /* idem */
  }
  oyentesSesion.forEach((fn) => fn());
}

export function suscribirSesion(fn: () => void): () => void {
  oyentesSesion.add(fn);
  return () => {
    oyentesSesion.delete(fn);
  };
}

/* --- Invalidacion --------------------------------------------- */

/** Despues de una mutacion: las consultas en pantalla se vuelven a pedir (las demas, cuando se usen). */
export function invalidar(): void {
  void clienteConsultas.invalidateQueries();
}

/* --- Cliente -------------------------------------------------- */

/** Arma "?a=1&b=2" salteando los valores vacios. */
export function consulta(params: Record<string, string | boolean | undefined>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "" && v !== false) usp.set(k, String(v));
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
}

/**
 * Pide al CORE Gateway. `ruta` relativa va bajo /api/v1/library;
 * si empieza con /api/ se usa tal cual.
 */
export async function pedir<T>(metodo: string, ruta: string, cuerpo?: unknown): Promise<T> {
  const res = await enviar(
    metodo,
    ruta,
    cuerpo === undefined ? undefined : { datos: JSON.stringify(cuerpo), tipo: "application/json" },
  );
  return leerJson<T>(res, metodo, ruta);
}

/** Como pedir, pero el cuerpo es un archivo (ej. la imagen de una portada). */
export async function pedirConArchivo<T>(metodo: string, ruta: string, archivo: Blob): Promise<T> {
  const res = await enviar(metodo, ruta, { datos: archivo, tipo: archivo.type || "application/octet-stream" });
  return leerJson<T>(res, metodo, ruta);
}

/** GET de un recurso binario protegido (no se puede pedir con <img>: hace falta el token). */
export async function pedirBlob(ruta: string): Promise<Blob> {
  const res = await enviar("GET", ruta);
  if (!res.ok) await leerJson(res, "GET", ruta); // lanza el ApiError con el mensaje del backend
  return res.blob();
}

function urlDe(ruta: string): string {
  const relativa = `/api/v1/library${ruta.startsWith("/") ? "" : "/"}${ruta}`;
  return CORE_URL + (ruta.startsWith("/api/") ? ruta : relativa);
}

/**
 * La sesion vencio o es invalida: se borra y se va al login recordando donde
 * estaba el usuario. Varios pedidos fallando a la vez redirigen una sola vez.
 */
let redirigiendo = false;
function irAlLogin(): void {
  if (redirigiendo || typeof window === "undefined") return;
  redirigiendo = true;
  borrarSesion();
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
  const actual = window.location.pathname.slice(base.length) + window.location.search;
  window.location.assign(`${base}/login?next=${encodeURIComponent(actual)}`);
}

async function enviar(metodo: string, ruta: string, cuerpo?: { datos: BodyInit; tipo: string }, token = leerSesion()?.token): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cuerpo) headers["Content-Type"] = cuerpo.tipo;
  const credentials: RequestCredentials | undefined = CORE_CON_COOKIES && ruta.startsWith("/api/v1/auth/") ? "include" : undefined;
  let res: Response;
  try {
    res = await fetch(urlDe(ruta), { method: metodo, headers, body: cuerpo?.datos, credentials });
  } catch {
    throw new ApiError("No pudimos conectarnos con UADEnet. Revisá tu conexión e intentá de nuevo.", 0);
  }
  // Access token vencido (dura 15 min en el CORE real): se renueva con la cookie y se reintenta una vez.
  if (res.status === 401 && CORE_CON_COOKIES && !ruta.startsWith("/api/v1/auth/") && token) {
    const nuevo = await renovarToken();
    if (nuevo) return enviar(metodo, ruta, cuerpo, nuevo);
  }
  return res;
}

/**
 * POST /api/v1/auth/logout en el CORE real (borra la cookie de refresh y revoca el token).
 * No pasa por leerJson: no tiene que recargar las consultas en pantalla, que saldrían con el
 * token ya revocado. Si falla, igual se cierra la sesión local.
 */
export async function cerrarSesionEnCore(): Promise<void> {
  const token = leerSesion()?.token;
  if (!CORE_CON_COOKIES || !token) return;
  await fetch(urlDe("/api/v1/auth/logout"), { method: "POST", headers: { Authorization: `Bearer ${token}` }, credentials: "include" }).catch(() => undefined);
}

/** Pedido con un token explícito (por ejemplo, justo después del login, antes de guardar la sesión). */
export async function pedirConToken<T>(metodo: string, ruta: string, token: string): Promise<T> {
  return leerJson<T>(await enviar(metodo, ruta, undefined, token), metodo, ruta);
}

/**
 * POST /api/v1/auth/refresh con la cookie: devuelve un accessToken nuevo y rota la cookie.
 * Varios pedidos vencidos a la vez comparten una sola renovación. Si falla (cookie vencida,
 * o Safari que bloquea cookies de otro dominio), devuelve null y el pedido termina en el login.
 */
let renovando: Promise<string | null> | null = null;
export function renovarToken(): Promise<string | null> {
  renovando ??= (async () => {
    try {
      const res = await fetch(urlDe(RUTA_REFRESH), { method: "POST", credentials: "include" });
      if (!res.ok) return null;
      const d = (await res.json()) as { accessToken?: string };
      const sesion = leerSesion();
      if (!d.accessToken || !sesion) return null;
      guardarSesion({ ...sesion, token: d.accessToken });
      return d.accessToken;
    } catch {
      return null;
    } finally {
      setTimeout(() => { renovando = null; }, 0);
    }
  })();
  return renovando;
}

async function leerJson<T>(res: Response, metodo: string, ruta: string): Promise<T> {
  const texto = await res.text();
  let datos: unknown;
  try {
    datos = texto ? JSON.parse(texto) : undefined;
  } catch {
    datos = undefined;
  }

  if (!res.ok) {
    // problem+json trae `detail`; el CORE simulado todavia responde { message }.
    const e = (datos ?? {}) as { code?: string; detail?: string; message?: string };
    if (res.status === 401 && ruta !== RUTA_LOGIN && ruta !== RUTA_REFRESH) irAlLogin();
    throw new ApiError(e.detail ?? e.message ?? "Ocurrió un error inesperado. Intentá de nuevo.", res.status, e.code);
  }

  if (metodo !== "GET") invalidar();
  return datos as T;
}
