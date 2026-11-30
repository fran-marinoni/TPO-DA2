"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

const ESPERA_MS = 300;

/**
 * Texto de un buscador sincronizado con `?q=` de la URL.
 *
 * - Arranca con el `?q=` que trae el link (los paneles linkean con ?q=ID).
 * - `consulta` es el texto con debounce: es lo que hay que mandar al backend,
 *   asi no se dispara un pedido por tecla.
 * - Al cambiar `consulta` se reescribe la URL (replace, sin historial), asi
 *   recargar o compartir el link conserva la busqueda.
 *
 * Usa useSearchParams: la pagina tiene que estar dentro de un <Suspense>
 * (lo ponen los layouts de (admin) y (student)).
 */
export function useBusqueda(param = "q"): {
  texto: string;
  setTexto: (v: string) => void;
  consulta: string;
} {
  const params = useSearchParams();
  const router = useRouter();
  const ruta = usePathname();
  const inicial = params.get(param) ?? "";
  const [texto, setTexto] = useState(inicial);
  const [consulta, setConsulta] = useState(inicial.trim());

  useEffect(() => {
    const t = setTimeout(() => setConsulta(texto.trim()), ESPERA_MS);
    return () => clearTimeout(t);
  }, [texto]);

  useEffect(() => {
    if ((params.get(param) ?? "") === consulta) return;
    const nuevos = new URLSearchParams(params.toString());
    if (consulta) nuevos.set(param, consulta);
    else nuevos.delete(param);
    const qs = nuevos.toString();
    router.replace(qs ? `${ruta}?${qs}` : ruta, { scroll: false });
  }, [consulta, param, params, router, ruta]);

  return { texto, setTexto, consulta };
}
