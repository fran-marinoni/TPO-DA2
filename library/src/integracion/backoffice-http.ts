import { fechaEnZona } from "../dominio/reglas.js";
import type { FechaISO, Lector, Sede } from "../dominio/tipos.js";
import { ClienteServicio, CoreNoDisponible, type Respuesta } from "./servicio.js";

/*
 * Lecturas internas del Backoffice (G8, openapi-internas.yaml). Se llama directo
 * al backend del Backoffice (no pasa por el Gateway) con el token de servicio que
 * emite el CORE. Sedes y multa piden `backoffice:read`; la ficha de la persona, `backoffice:people:read`.
 * Limite del Backoffice: 120 pedidos por minuto por modulo (la cache de personas evita llegar).
 *   GET /internal/v1/sites                     -> sedes (con baja logica: status INACTIVE)
 *   GET /internal/v1/users/{userId}            -> datos de una persona (permiso backoffice:people:read)
 *   GET /internal/v1/rates/library-late-fee    -> multa base + diaria vigente (global o de una sede)
 */

/** Tarifa de la multa como la entrega el Backoffice. */
export interface TarifaBackoffice {
  base: number;
  diaria: number;
  /** null = global. */
  sede: string | null;
  /** effectiveFrom (date-time) pasado a dia de Buenos Aires. */
  vigenteDesde: FechaISO;
}

export interface PuertoBackoffice {
  sedes(correlationId: string): Promise<Sede[]>;
  lectores(ids: string[], correlationId: string): Promise<Lector[]>;
  buscarLectores(q: string, correlationId: string): Promise<Lector[]>;
  /** undefined si el Backoffice no tiene tarifa vigente (404). */
  tarifaMulta(sede: string | null, correlationId: string): Promise<TarifaBackoffice | undefined>;
}

interface SiteDto {
  siteId: string; code: string; name: string; address: string; city: string; province?: string | null;
  status: "ACTIVE" | "INACTIVE";
}

interface UserDto {
  userId: string; email: string; firstName: string; lastName: string; documentId: string; fileNumber: string;
  roles: string[]; status: string; siteId: string;
}

interface RateDto { amount: string; siteId?: string | null; effectiveFrom: string }

export class BackofficeNoDisponible extends CoreNoDisponible {}

/** UserDetail del Backoffice -> Lector de la Biblioteca. */
export function lectorDeUsuario(u: UserDto): Lector {
  const bibliotecario = u.roles.includes("LIBRARIAN");
  const nombre = `${u.firstName} ${u.lastName}`.trim();
  return {
    id: u.userId, nombre, email: u.email, legajo: u.fileNumber, dni: u.documentId,
    rol: bibliotecario ? "bibliotecario" : "estudiante", sedeDefault: u.siteId,
    iniciales: `${u.firstName[0] ?? ""}${u.lastName[0] ?? ""}`.toUpperCase(),
    etiqueta: bibliotecario ? "Bibliotecaria" : "Estudiante",
  };
}

export const sedeDeSite = (s: SiteDto): Sede => ({
  id: s.siteId, codigo: s.code, nombre: s.name, ciudad: s.province ? `${s.city}, ${s.province}` : s.city,
  ...(s.address ? { direccion: s.address } : {}), activa: s.status === "ACTIVE",
});

/** Las personas cambian poco: se cachean unos minutos para no pedir una por una en cada listado. */
const VIDA_CACHE_MS = 5 * 60 * 1000;

export class BackofficeHttp implements PuertoBackoffice {
  private cache = new Map<string, { lector: Lector | null; vence: number }>();

  constructor(
    private o: {
      url: string;
      cliente: ClienteServicio;
      /** Ids entre los que buscar por nombre/DNI/legajo: el Backoffice no ofrece busqueda interna. */
      candidatos: () => Promise<string[]>;
    },
  ) {}

  private async get(ruta: string, correlationId: string): Promise<Respuesta> {
    let r: Respuesta;
    try {
      r = await this.o.cliente.pedir("GET", `${this.o.url}/internal/v1${ruta}`, { correlationId });
    } catch (e) {
      throw new BackofficeNoDisponible((e as Error).message);
    }
    if (r.status >= 500 || r.status === 429) throw new BackofficeNoDisponible(`El Backoffice respondió ${r.status}`);
    // 401/403: token no aceptado o permiso faltante (p. ej. backoffice:people:read para la ficha). Se trata como
    // "no disponible" para que los listados sigan funcionando y el motivo quede en el log.
    if (r.status === 401 || r.status === 403) {
      throw new BackofficeNoDisponible(`El Backoffice rechazó el token (${r.status} ${String(r.datos.code ?? "")}): ${String(r.datos.detail ?? "")}`);
    }
    return r;
  }

  /** Todas las sedes, recorriendo las paginas (son pocas). */
  async sedes(correlationId: string): Promise<Sede[]> {
    const sedes: Sede[] = [];
    let cursor: string | null = null;
    do {
      const q = new URLSearchParams({ limit: "100", ...(cursor ? { cursor } : {}) });
      const r = await this.get(`/sites?${q}`, correlationId);
      if (r.status !== 200 || !Array.isArray(r.datos.items)) throw new Error(`El Backoffice respondió ${r.status} a /sites`);
      sedes.push(...(r.datos.items as SiteDto[]).map(sedeDeSite));
      cursor = typeof r.datos.nextCursor === "string" ? r.datos.nextCursor : null;
    } while (cursor);
    return sedes;
  }

  private async lector(id: string, correlationId: string): Promise<Lector | null> {
    const c = this.cache.get(id);
    if (c && c.vence > Date.now()) return c.lector;
    const r = await this.get(`/users/${encodeURIComponent(id)}`, correlationId);
    let lector: Lector | null;
    if (r.status === 200) lector = lectorDeUsuario(r.datos as unknown as UserDto);
    else if (r.status === 404 || r.status === 400) lector = null;
    else throw new Error(`El Backoffice respondió ${r.status} a /users`);
    this.cache.set(id, { lector, vence: Date.now() + VIDA_CACHE_MS });
    return lector;
  }

  /** El Backoffice expone una persona por pedido: se piden en paralelo (y la cache evita repetirlos). */
  async lectores(ids: string[], correlationId: string): Promise<Lector[]> {
    const todos = await Promise.all([...new Set(ids)].map((id) => this.lector(id, correlationId)));
    return todos.filter((l): l is Lector => l !== null);
  }

  /** Busqueda por nombre, email, DNI o legajo entre las personas que tienen prestamos en la Biblioteca. */
  async buscarLectores(q: string, correlationId: string): Promise<Lector[]> {
    const t = q.trim().toLowerCase();
    const lectores = await this.lectores(await this.o.candidatos(), correlationId);
    return lectores.filter((l) => [l.nombre, l.email, l.legajo, l.dni].some((c) => c.toLowerCase().includes(t)));
  }

  async tarifaMulta(sede: string | null, correlationId: string): Promise<TarifaBackoffice | undefined> {
    const r = await this.get(`/rates/library-late-fee${sede ? `?siteId=${encodeURIComponent(sede)}` : ""}`, correlationId);
    if (r.status === 404) return undefined;
    if (r.status !== 200) throw new Error(`El Backoffice respondió ${r.status} a /rates/library-late-fee`);
    const base = r.datos.base as RateDto | undefined;
    const diaria = r.datos.daily as RateDto | undefined;
    if (!base || !diaria) throw new Error("El Backoffice respondió la multa sin base o daily");
    // Si la sede no tiene una propia, el Backoffice devuelve la global (siteId null).
    const fechas = [base.effectiveFrom, diaria.effectiveFrom].map((f) => fechaEnZona(String(f)));
    if (fechas.some((f) => f === undefined)) throw new Error("El Backoffice respondió la multa con un effectiveFrom inválido");
    const vigente = (fechas as FechaISO[]).sort().at(-1)!;
    return { base: Number(base.amount), diaria: Number(diaria.amount), sede: base.siteId ?? null, vigenteDesde: vigente };
  }
}
