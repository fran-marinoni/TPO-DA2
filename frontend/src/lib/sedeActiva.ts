"use client";

import { useSyncExternalStore } from "react";
import type { SedeId } from "@/lib/domain/types";
import { suscribirSesion } from "@/lib/api/http";
import { useUsuario } from "@/lib/api/sesion";
import { primeraSede, sedeVigente } from "@/lib/referencias";

/* Sede elegida en la cabecera. Vive en memoria: es una preferencia de la pestaña, no un dato del backend. */
let elegida: SedeId | null = null;
const oyentes = new Set<() => void>();

// Al entrar o salir alguien, se vuelve a la sede por defecto del usuario:
// la eleccion del anterior no se hereda en la misma pestaña.
suscribirSesion(() => {
  elegida = null;
  oyentes.forEach((fn) => fn());
});

export function elegirSede(sede: SedeId): void {
  elegida = sede;
  oyentes.forEach((fn) => fn());
}

export function useSedeActiva(): SedeId {
  const usuario = useUsuario();
  const actual = useSyncExternalStore(
    (fn) => {
      oyentes.add(fn);
      return () => void oyentes.delete(fn);
    },
    () => elegida,
    () => null,
  );
  // Sin eleccion: la sede del usuario o, si no tiene (o el Backoffice la dio de baja), la primera que informa la API.
  if (sedeVigente(actual)) return actual;
  return sedeVigente(usuario?.sedeDefault) ? usuario.sedeDefault : primeraSede() ?? "";
}
