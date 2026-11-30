"use client";

import { useState } from "react";
import { Cabecera, Contenido } from "@/components/shell/Cabecera";
import { BotonLink } from "@/components/ui/Boton";
import { Aviso, Card, CardHeader, StatCard } from "@/components/ui/Card";
import { Buscador, Tabs } from "@/components/ui/Filtros";
import { Pill } from "@/components/ui/StatusPill";
import { Mono, SinResultados } from "@/components/ui/Tabla";
import { getEjemplares, getIndicadores, setCopyEstado } from "@/lib/api/books";
import { SinDatos } from "@/components/ui/SinDatos";
import { useApi, useListado } from "@/lib/api/consultas";
import { CargarMas } from "@/components/ui/CargarMas";
import { useSedes } from "@/lib/referencias";
import { useBusqueda } from "@/lib/useBusqueda";
import type { EjemplarConLibro } from "@/lib/api/adaptadores";
import { useSedeActiva } from "@/lib/sedeActiva";
import { mensajeDeError } from "@/lib/api/errors";
import { nombreSede } from "@/lib/referencias";
import type { Copy, EstadoEjemplar, SedeId } from "@/lib/domain/types";

/* ---------------------------------------------------------------
   Pantalla 19: stock y ejemplares por sede.

   Inventario filtrable por sede con los contadores por estado y,
   para cada titulo, sus ejemplares fisicos individuales.
   --------------------------------------------------------------- */

type Filtro = SedeId | "todas";

/** Par fondo/texto de cada estado, igual que las pills del sistema. */
const ESTADO: Record<EstadoEjemplar, { etiqueta: string; clases: string }> = {
  disponible: { etiqueta: "Disponible", clases: "bg-ok-bg text-ok-fg" },
  prestado: { etiqueta: "Prestado", clases: "bg-alerta-bg text-alerta-fg" },
  mantenimiento: { etiqueta: "En mantenimiento", clases: "bg-neutro-bg text-tenue" },
  baja: { etiqueta: "Dado de baja", clases: "bg-error-bg text-error-fg" },
};

export default function StockPorSede() {
  const sedeActiva = useSedeActiva();
  const [sede, setSede] = useState<Filtro>(sedeActiva);
  const { texto: q, setTexto: setQ, consulta } = useBusqueda();
  const { sedes } = useSedes();
  const [error, setError] = useState<string | null>(null);

  const statsApi = useApi(["indicadores", sede], () => getIndicadores(sede));
  const stats = statsApi.datos;

  // Una sola lista paginada de ejemplares ordenada por titulo (antes era un pedido por
  // titulo); se agrupan los consecutivos del mismo ISBN. Filtra y busca el backend.
  const lista = useListado(["ejemplares", { sede, q: consulta }], (cursor) => getEjemplares({ sede, q: consulta }, cursor));
  const gruposApi = { datos: lista.items, error: lista.error };
  const grupos: { libro: { isbn: string; titulo: string; activo: boolean }; ejemplares: EjemplarConLibro[] }[] = [];
  for (const e of lista.items ?? []) {
    const ultimo = grupos[grupos.length - 1];
    if (ultimo?.libro.isbn === e.isbn) ultimo.ejemplares.push(e);
    else grupos.push({ libro: { isbn: e.isbn, titulo: e.titulo, activo: e.libroActivo }, ejemplares: [e] });
  }

  async function cambiarEstado(isbn: string, codigo: string, estado: EstadoEjemplar) {
    setError(null);
    try {
      await setCopyEstado(isbn, codigo, estado);
    } catch (e) {
      setError(mensajeDeError(e));
    }
  }

  return (
    <>
      <Cabecera
        migas={[{ etiqueta: "Biblioteca" }, { etiqueta: "Stock por sede" }]}
        titulo="Stock y ejemplares por sede"
      />

      <Contenido>
        <Tabs
          etiquetaGrupo="Filtrar por sede"
          valor={sede}
          onChange={setSede}
          opciones={[
            ...(sedes ?? []).map((s) => ({
              id: s.id as Filtro,
              etiqueta: `${s.nombre}${s.ciudad === "CABA" ? " (CABA)" : ""}`,
            })),
            { id: "todas" as Filtro, etiqueta: "Todas las sedes" },
          ]}
        />

        {!stats ? (
          <div className="mt-4">
            <SinDatos error={statsApi.error} />
          </div>
        ) : (
        <div className="mt-4 grid grid-cols-2 gap-3.5 sm:grid-cols-4">
          <StatCard label="Total" valor={stats.ejemplares} pie="Ejemplares físicos" />
          <StatCard
            label="Disponibles"
            valor={stats.disponibles}
            pie="Listos para prestar"
            tono="verde"
          />
          <StatCard label="Prestados" valor={stats.prestados} pie="Fuera de sede" />
          <StatCard
            label="Mantenimiento"
            valor={stats.mantenimiento}
            pie="Fuera de circulación"
          />
        </div>
        )}

        {error && (
          <div className="mt-4">
            <Aviso tono="error">{error}</Aviso>
          </div>
        )}

        <div className="mt-5 max-w-xl">
          <Buscador
            valor={q}
            onChange={setQ}
            placeholder="Buscar por título, ISBN o código de ejemplar"
          />
        </div>

        <Card padding={false} className="mt-4">
          <CardHeader
            titulo={
              <>
                Ejemplares físicos
                <span className="ml-2 font-normal text-apagado">
                  {sede === "todas" ? "todas las sedes" : nombreSede(sede)}
                </span>
              </>
            }
            accion={
              <span className="text-xs text-apagado">
                {grupos.length} {grupos.length === 1 ? "título" : "títulos"}
              </span>
            }
          />

          {!gruposApi.datos ? (
            <div className="px-5 py-10">
              <SinDatos error={gruposApi.error} />
            </div>
          ) : grupos.length === 0 ? (
            <div className="px-5 py-10">
              <SinResultados
                titulo="No hay ejemplares en esta sede"
                detalle="Cambiá de sede o ingresá ejemplares desde la gestión de catálogo."
              />
            </div>
          ) : (
            <ul className="divide-y divide-borde-fino">
              {grupos.map(({ libro, ejemplares }) => (
                <li
                  key={libro.isbn}
                  className="grid gap-3 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,260px)_1fr] lg:gap-6"
                >
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">{libro.titulo}</h3>
                    <p className="mt-0.5">
                      <Mono>{libro.isbn}</Mono>
                    </p>
                    {!libro.activo && (
                      <p className="mt-1.5">
                        <Pill tono="rojo">Título dado de baja</Pill>
                      </p>
                    )}
                  </div>

                  <ul className="flex flex-wrap gap-2">
                    {ejemplares.map((ejemplar) => (
                      <li key={ejemplar.codigo}>
                        <ChipEjemplar
                          ejemplar={ejemplar}
                          mostrarSede={sede === "todas"}
                          onCambiar={cambiarEstado}
                        />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <CargarMas hayMas={lista.hayMas} cargando={lista.cargandoMas} onCargar={lista.cargarMas} />
        <p className="mt-4 text-xs text-apagado">
          Para ingresar ejemplares nuevos entrá a{" "}
          <BotonLink href="/admin/catalogo" variante="texto" tamano="pill">
            Gestión de catálogo
          </BotonLink>{" "}
          y elegí «Ejemplares» en el título.
        </p>
      </Contenido>
    </>
  );
}

/**
 * Ejemplar individual con su estado y, si no esta prestado, un selector para
 * moverlo entre estados. El mockup muestra el caso "Dado de baja / Reactivar";
 * el selector cubre el resto de las transiciones (disponible, mantenimiento y baja).
 */
function ChipEjemplar({
  ejemplar,
  mostrarSede,
  onCambiar,
}: {
  ejemplar: Copy;
  mostrarSede: boolean;
  onCambiar: (isbn: string, codigo: string, estado: EstadoEjemplar) => void;
}) {
  const { etiqueta, clases } = ESTADO[ejemplar.estado];
  const bloqueado = ejemplar.estado === "prestado";

  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-borde bg-white py-1 pl-3 pr-1">
      <span className="font-mono text-xs text-grafito">{ejemplar.codigo}</span>
      {mostrarSede && (
        <span className="text-[11px] text-apagado">
          {nombreSede(ejemplar.sede)}
        </span>
      )}
      {bloqueado ? (
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${clases}`}>
          {etiqueta}
        </span>
      ) : (
        <label>
          <span className="sr-only">Estado del ejemplar {ejemplar.codigo}</span>
          <select
            value={ejemplar.estado}
            onChange={(e) =>
              onCambiar(ejemplar.isbn, ejemplar.codigo, e.target.value as EstadoEjemplar)
            }
            className={`cursor-pointer appearance-none rounded-full px-2.5 py-1 text-[11px] font-semibold ${clases}`}
          >
            <option value="disponible">Disponible</option>
            <option value="mantenimiento">En mantenimiento</option>
            <option value="baja">Dado de baja</option>
          </select>
        </label>
      )}
    </span>
  );
}
