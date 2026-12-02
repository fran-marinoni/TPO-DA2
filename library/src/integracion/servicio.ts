/*
 * Token de servicio del CORE (contrato §4): POST /internal/v1/service-auth/token
 * con clientId/clientSecret. Se cachea hasta un minuto antes de vencer y, si un
 * pedido vuelve 401, se descarta y se pide uno nuevo una sola vez.
 */

import { correlacionUuid } from "./correlacion.js";

export class CoreNoDisponible extends Error {}

export interface OpcionesServicio {
  /** Base del CORE que emite el token. */
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  timeoutMs?: number;
}

export interface Respuesta {
  status: number;
  datos: Record<string, unknown>;
}

export class ClienteServicio {
  private token?: { valor: string; vence: number };
  private pidiendo?: Promise<string>;

  constructor(private o: OpcionesServicio) {}

  private async nuevoToken(): Promise<string> {
    let r: Response;
    try {
      r = await fetch(`${this.o.tokenUrl}/internal/v1/service-auth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: this.o.clientId, clientSecret: this.o.clientSecret }),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 5000),
      });
    } catch (e) {
      throw new CoreNoDisponible(`No se pudo pedir el token de servicio: ${(e as Error).message}`);
    }
    const d = (await r.json().catch(() => ({}))) as { accessToken?: string; expiresIn?: number; code?: string };
    if (!r.ok || !d.accessToken) {
      // 401 = credenciales mal configuradas: no es una caida, pero tampoco se puede seguir.
      throw new CoreNoDisponible(`El CORE rechazó las credenciales de servicio (${r.status} ${d.code ?? ""})`);
    }
    this.token = { valor: d.accessToken, vence: Date.now() + ((d.expiresIn ?? 900) - 60) * 1000 };
    return d.accessToken;
  }

  /** Token vigente; varios pedidos simultaneos comparten la misma renovacion. */
  private async tokenVigente(): Promise<string> {
    if (this.token && this.token.vence > Date.now()) return this.token.valor;
    this.pidiendo ??= this.nuevoToken().finally(() => { this.pidiendo = undefined; });
    return this.pidiendo;
  }

  /**
   * Pedido autenticado a `url` (absoluta). Devuelve status y cuerpo para que el
   * llamador interprete los codigos de negocio. Red caida o timeout -> CoreNoDisponible.
   */
  async pedir(metodo: string, url: string, opciones: { body?: unknown; headers?: Record<string, string>; correlationId: string }): Promise<Respuesta> {
    for (let intento = 1; ; intento++) {
      const headers: Record<string, string> = {
        authorization: `Bearer ${await this.tokenVigente()}`,
        "x-service-name": this.o.clientId,
        // UUID siempre (I-11): el CORE lo copia al correlationId de sus eventos y M7 exige UUID.
        "x-correlation-id": correlacionUuid(opciones.correlationId),
        ...(opciones.body !== undefined ? { "content-type": "application/json" } : {}),
        ...opciones.headers,
      };
      let r: Response;
      try {
        r = await fetch(url, {
          method: metodo, headers, body: opciones.body === undefined ? undefined : JSON.stringify(opciones.body),
          signal: AbortSignal.timeout(this.o.timeoutMs ?? 5000),
        });
      } catch (e) {
        throw new CoreNoDisponible(`Sin respuesta de ${new URL(url).host}: ${(e as Error).message}`);
      }
      if (r.status === 401 && intento === 1) {
        this.token = undefined; // vencido o revocado: se pide otro y se reintenta una vez
        continue;
      }
      const datos = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: r.status, datos };
    }
  }
}
