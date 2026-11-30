"use client";

import { useState } from "react";
import { Cabecera, Contenido } from "@/components/shell/Cabecera";
import { BotonLink } from "@/components/ui/Boton";
import { Card, StatCard } from "@/components/ui/Card";
import { BarraFiltros, Buscador, Tabs } from "@/components/ui/Filtros";
import { EstadoSancionPill } from "@/components/ui/StatusPill";
import { CeldaDoble, Mono, SinResultados, TablaDatos } from "@/components/ui/Tabla";
import { formatFecha, formatMonto } from "@/lib/formato";
import { SinDatos } from "@/components/ui/SinDatos";
import { getPenalties, getPenaltyStats, type FiltroSanciones } from "@/lib/api/penalties";
import { useApi, useListado } from "@/lib/api/consultas";
import { CargarMas } from "@/components/ui/CargarMas";
import { useBusqueda } from "@/lib/useBusqueda";

/* ---------------------------------------------------------------
   Pantalla 22: sanciones y multas.

   Contraparte administrativa del "Pago de la sancion" del
   estudiante: aca el bibliotecario controla que multas siguen
   pendientes de regularizar.
   --------------------------------------------------------------- */

type Estado = NonNullable<FiltroSanciones["estado"]>;

export default function SancionesAdmin() {
  const { texto: q, setTexto: setQ, consulta } = useBusqueda();
  const [estado, setEstado] = useState<Estado>("todas");

  // Tarjetas: totales del sistema. Pestanas: cantidades de la busqueda. Lista: la pagina
  // del estado elegido. Todo lo cuenta y filtra el backend.
  const global = useApi(["sanciones", "stats", ""], () => getPenaltyStats());
  const conteo = useApi(["sanciones", "stats", consulta], () => getPenaltyStats(consulta));
  const lista = useListado(["sanciones", { q: consulta, estado }], (cursor) => getPenalties({ q: consulta, estado }, cursor));
  const filtradas = lista.items ?? [];
  const totales = global.datos;

  return (
    <>
      <Cabecera
        migas={[{ etiqueta: "Biblioteca" }, { etiqueta: "Sanciones" }]}
        titulo="Sanciones y multas"
      />

      <Contenido>
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3">
          <StatCard
            label="Sanciones"
            valor={totales?.todas ?? "—"}
            pie="Generadas en el sistema"
          />
          <StatCard
            label="Pendientes"
            valor={totales?.pendientes ?? "—"}
            pie={`${formatMonto(totales?.montoPendiente ?? 0)} por cobrar`}
            tono="rojo"
          />
          <StatCard
            label="Cobradas"
            valor={totales?.cobradas ?? "—"}
            pie={`${formatMonto(totales?.montoCobrado ?? 0)} regularizados`}
            tono="verde"
          />
        </div>

        <div className="mt-5">
          <BarraFiltros>
            <Buscador
              valor={q}
              onChange={setQ}
              placeholder="Buscar por ID, estudiante, legajo o libro"
            />
          </BarraFiltros>
        </div>

        <div className="mt-3.5">
          <Tabs
            valor={estado}
            onChange={setEstado}
            opciones={[
              { id: "todas", etiqueta: "Todas", cantidad: conteo.datos?.todas },
              { id: "cobradas", etiqueta: "Cobradas", cantidad: conteo.datos?.cobradas },
              { id: "pendientes", etiqueta: "Pendientes", cantidad: conteo.datos?.pendientes },
            ]}
          />
        </div>

        {!lista.items ? (
          <div className="mt-4">
            <SinDatos error={lista.error} />
          </div>
        ) : (
        <Card padding={false} className="mt-4">
          <TablaDatos
            etiqueta="Sanciones del sistema"
            filas={filtradas}
            claveFila={(s) => s.id}
            vacio={
              <SinResultados
                titulo="No hay sanciones para mostrar"
                detalle={
                  q.trim()
                    ? "Ninguna sanción coincide con la búsqueda."
                    : "Las multas se generan al registrar una devolución con 8 días o más de atraso."
                }
              />
            }
            columnas={[
              {
                clave: "id",
                titulo: "ID",
                ancho: "110px",
                render: (s) => <Mono>{s.codigo}</Mono>,
              },
              {
                clave: "estudiante",
                titulo: "Estudiante",
                principal: true,
                render: (s) => (
                  <CeldaDoble
                    principal={s.estudiante.nombre}
                    detalle={`Legajo ${s.estudiante.legajo}`}
                  />
                ),
              },
              {
                clave: "libro",
                titulo: "Libro",
                render: (s) => s.libro.titulo,
              },
              {
                clave: "prestamo",
                titulo: "Préstamo",
                render: (s) => (
                  <BotonLink
                    href={`/admin/prestamos?q=${s.loanCodigo}`}
                    variante="texto"
                    tamano="pill"
                  >
                    {s.loanCodigo}
                  </BotonLink>
                ),
              },
              {
                clave: "limite",
                titulo: "Fecha límite",
                render: (s) => formatFecha(s.fechaLimiteOriginal),
              },
              {
                clave: "atraso",
                titulo: "Atraso",
                render: (s) => `${s.diasAtraso} d`,
              },
              {
                clave: "multa",
                titulo: "Multa",
                alinear: "derecha",
                render: (s) => (
                  <span className="font-semibold">{formatMonto(s.monto)}</span>
                ),
              },
              {
                clave: "estado",
                titulo: "Estado",
                alinear: "derecha",
                render: (s) => (
                  <div className="inline-flex flex-col items-end gap-1">
                    <EstadoSancionPill estado={s.estado} />
                    {s.fechaCobro && (
                      <span className="text-[11px] text-apagado">
                        {formatFecha(s.fechaCobro)}
                      </span>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </Card>
        )}
        <CargarMas hayMas={lista.hayMas} cargando={lista.cargandoMas} onCargar={lista.cargarMas} />
      </Contenido>
    </>
  );
}
