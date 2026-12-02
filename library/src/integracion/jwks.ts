import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";

/*
 * Validación local del JWT de la persona con el JWKS del CORE (contrato §4):
 * firma RS256, `iss`, `aud`, `exp` y `nbf`. Las claves se cachean y el JWKS se
 * vuelve a pedir solo si aparece un `kid` desconocido (como mucho una vez por
 * minuto, para que un token con kid inventado no nos haga martillar al CORE).
 */

export class TokenInvalido extends Error {}

export interface OpcionesJwt {
  jwksUrl: string;
  /** `iss` esperado (la URL del CORE). Obligatorio. */
  issuer: string;
  /** `aud` esperado. Por contrato, "uadenet". Obligatorio. */
  audience: string;
  /** Tolerancia de reloj en segundos. */
  margenSeg?: number;
  timeoutMs?: number;
}

export interface Claims {
  sub: string;
  roles?: string[];
  permissions?: string[];
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  [k: string]: unknown;
}

const REFRESCO_MINIMO_MS = 60 * 1000;
const json = (parte: string) => JSON.parse(Buffer.from(parte, "base64url").toString("utf8"));

export class VerificadorJwt {
  private claves = new Map<string, KeyObject>();
  private ultimoRefresco = 0;
  private refrescando?: Promise<void>;

  constructor(private o: OpcionesJwt) {
    // Sin emisor o audiencia esperados, cualquier JWT firmado con una clave del JWKS entraría (W-52).
    if (!o.issuer || !o.audience) throw new Error("VerificadorJwt necesita issuer (JWT_ISSUER) y audience (JWT_AUDIENCE).");
  }

  private async refrescar(): Promise<void> {
    this.refrescando ??= (async () => {
      try {
        const r = await fetch(this.o.jwksUrl, { signal: AbortSignal.timeout(this.o.timeoutMs ?? 5000) });
        if (!r.ok) throw new Error(`JWKS respondió ${r.status}`);
        const { keys } = (await r.json()) as { keys: (JsonWebKey & { kid?: string; use?: string })[] };
        const nuevas = new Map<string, KeyObject>();
        for (const k of keys ?? []) {
          if (k.kty !== "RSA" || !k.kid || (k.use && k.use !== "sig")) continue;
          nuevas.set(k.kid, createPublicKey({ key: k, format: "jwk" }));
        }
        this.claves = nuevas;
      } finally {
        this.ultimoRefresco = Date.now();
        this.refrescando = undefined;
      }
    })();
    return this.refrescando;
  }

  private async clave(kid: string): Promise<KeyObject> {
    let k = this.claves.get(kid);
    if (!k && (this.claves.size === 0 || Date.now() - this.ultimoRefresco > REFRESCO_MINIMO_MS)) {
      await this.refrescar();
      k = this.claves.get(kid);
    }
    if (!k) throw new TokenInvalido(`Clave de firma desconocida (kid ${kid}).`);
    return k;
  }

  /** Devuelve los claims si el token es válido; si no, lanza TokenInvalido. */
  async verificar(token: string): Promise<Claims> {
    const partes = token.split(".");
    if (partes.length !== 3) throw new TokenInvalido("El token no es un JWT.");
    let header: { alg?: string; kid?: string };
    let claims: Claims;
    try {
      header = json(partes[0]);
      claims = json(partes[1]);
    } catch {
      throw new TokenInvalido("El token no es un JWT.");
    }
    if (header.alg !== "RS256" || !header.kid) throw new TokenInvalido("El token tiene que estar firmado con RS256 y traer kid.");
    const clave = await this.clave(header.kid);
    const firmaOk = verify("RSA-SHA256", Buffer.from(`${partes[0]}.${partes[1]}`), clave, Buffer.from(partes[2], "base64url"));
    if (!firmaOk) throw new TokenInvalido("La firma del token no es válida.");

    const ahora = Math.floor(Date.now() / 1000);
    const margen = this.o.margenSeg ?? 30;
    if (typeof claims.exp !== "number" || claims.exp + margen < ahora) throw new TokenInvalido("El token venció.");
    if (typeof claims.nbf === "number" && claims.nbf - margen > ahora) throw new TokenInvalido("El token todavía no es válido.");
    if (claims.iss !== this.o.issuer) throw new TokenInvalido("El token no lo emitió el CORE esperado.");
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(this.o.audience)) throw new TokenInvalido("El token no es para UADEnet.");
    if (typeof claims.sub !== "string" || !claims.sub) throw new TokenInvalido("El token no trae sub.");
    return claims;
  }
}
