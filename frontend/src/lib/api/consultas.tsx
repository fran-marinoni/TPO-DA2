"use client";

import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
  type QueryKey,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { Pagina } from "./adaptadores";
import { ApiError, mensajeDeError } from "./errors";

/* ---------------------------------------------------------------
   Cache de datos del backend (TanStack Query).

   - Cada consulta tiene una clave: dos componentes que piden lo mismo
     comparten un solo pedido y el mismo resultado.
   - Despues de una mutacion se invalidan las consultas (ver http.ts)
     y solo se vuelven a pedir las que estan en pantalla.
   - Los errores de negocio (4xx) no se reintentan; los de red, una vez.
   --------------------------------------------------------------- */

export const clienteConsultas = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (intentos, e) => !(e instanceof ApiError && e.codigo >= 400 && e.codigo < 500) && intentos < 1,
    },
  },
});

export function ProveedorConsultas({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={clienteConsultas}>{children}</QueryClientProvider>;
}

/** Un recurso del backend. `clave` identifica la consulta (incluye los filtros). */
export function useApi<T>(
  clave: QueryKey,
  carga: () => Promise<T>,
  opciones: { activa?: boolean } = {},
): { datos: T | undefined; error: string | null; cargando: boolean; recargar: () => void } {
  const q = useQuery({ queryKey: clave, queryFn: carga, enabled: opciones.activa ?? true });
  return {
    datos: q.data,
    error: q.error ? mensajeDeError(q.error) : null,
    cargando: q.isFetching,
    recargar: () => void q.refetch(),
  };
}

/** Lista paginada con cursor: junta las paginas cargadas y ofrece pedir la siguiente. */
export function useListado<T>(
  clave: QueryKey,
  carga: (cursor: string | undefined) => Promise<Pagina<T>>,
): {
  items: T[] | undefined;
  error: string | null;
  cargando: boolean;
  hayMas: boolean;
  cargandoMas: boolean;
  cargarMas: () => void;
} {
  const q = useInfiniteQuery({
    queryKey: clave,
    queryFn: ({ pageParam }) => carga(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (ultima) => ultima.siguiente ?? undefined,
  });
  return {
    items: q.data?.pages.flatMap((p) => p.items),
    error: q.error ? mensajeDeError(q.error) : null,
    cargando: q.isFetching && !q.isFetchingNextPage,
    hayMas: q.hasNextPage,
    cargandoMas: q.isFetchingNextPage,
    cargarMas: () => void q.fetchNextPage(),
  };
}
