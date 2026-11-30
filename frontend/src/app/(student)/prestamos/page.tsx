"use client";

import { useState } from "react";
import { Cabecera, Contenido } from "@/components/shell/Cabecera";
import { BotonNotificaciones } from "@/components/shell/PanelNotificaciones";
import { BotonLink } from "@/components/ui/Boton";
import { Card } from "@/components/ui/Card";
import { Tabs, type Opcion } from "@/components/ui/Filtros";
import { EstadoPrestamoPill } from "@/components/ui/StatusPill";
import {
  CeldaDoble,
  Mono,
  SinResultados,
  TablaDatos,
} from "@/components/ui/Tabla";
import { detalleEstadoPrestamo, formatFecha } from "@/lib/formato";
import { nombreSede } from "@/lib/referencias";
import { SinDatos } from "@/components/ui/SinDatos";
import { getLoans, getLoanStats } from "@/lib/api/loans";
import { useApi, useListado } from "@/lib/api/consultas";
import { CargarMas } from "@/components/ui/CargarMas";

/* ---------------------------------------------------------------
   Pantalla 07: seguimiento de los prestamos del estudiante.

   Pestanas de estado sobre la tabla y, en cada fila, el estado con
   su segunda linea ("2 dias restantes", "3 dias de atraso").
   --------------------------------------------------------------- */

type Filtro = "activos" | "vencidos" | "devueltos" | "todos";

const VACIO: Record<Filtro, { titulo: string; detalle: string }> = {
  activos: {
    titulo: "No tenés préstamos activos",
    detalle: "Buscá un título en el catálogo y solicitá un ejemplar.",
  },
  vencidos: {
    titulo: "No tenés préstamos vencidos",
    detalle: "Seguí devolviendo en fecha para evitar sanciones.",
  },
  devueltos: {
    titulo: "Todavía no devolviste ningún préstamo",
    detalle: "Acá vas a ver el historial de tus devoluciones.",
  },
  todos: {
    titulo: "Todavía no pediste préstamos",
    detalle: "Buscá un título en el catálogo y solicitá un ejemplar.",
  },
};

export default function MisPrestamos() {
  const [filtro, setFiltro] = useState<Filtro>("todos");

  // Filtra y cuenta el backend: el estudiante solo ve lo propio (sale del token).
  const conteo = useApi(["prestamos", "stats", {}], () => getLoanStats());
  const lista = useListado(["prestamos", { estado: filtro }], (cursor) => getLoans({ estado: filtro }, cursor));
  const visibles = lista.items ?? [];

  const opciones: Opcion<Filtro>[] = [
    { id: "activos", etiqueta: "Activos", cantidad: conteo.datos?.activos },
    { id: "vencidos", etiqueta: "Vencidos", cantidad: conteo.datos?.vencidos },
    { id: "devueltos", etiqueta: "Devueltos", cantidad: conteo.datos?.devueltos },
    { id: "todos", etiqueta: "Todos", cantidad: conteo.datos?.todos },
  ];

  return (
    <>
      <Cabecera
        migas={[{ etiqueta: "Biblioteca" }, { etiqueta: "Mis préstamos" }]}
        titulo="Mis préstamos"
      >
        <BotonNotificaciones />
      </Cabecera>

      <Contenido>
        {!lista.items ? (
          <SinDatos error={lista.error} />
        ) : (
          <>
        <Tabs
          opciones={opciones}
          valor={filtro}
          onChange={setFiltro}
          etiquetaGrupo="Filtrar préstamos por estado"
        />

        <div className="mt-4">
          <Card padding={false}>
            <TablaDatos
              etiqueta="Préstamos del estudiante"
              filas={visibles}
              claveFila={(p) => p.id}
              vacio={
                <SinResultados
                  titulo={VACIO[filtro].titulo}
                  detalle={VACIO[filtro].detalle}
                />
              }
              columnas={[
                {
                  clave: "libro",
                  titulo: "Libro",
                  principal: true,
                  render: (p) => (
                    <CeldaDoble
                      principal={p.libro.titulo}
                      detalle={<Mono>{p.codigo}</Mono>}
                    />
                  ),
                },
                {
                  clave: "sede",
                  titulo: "Sede",
                  render: (p) => (
                    <span className="text-grafito">{nombreSede(p.sede)}</span>
                  ),
                },
                {
                  clave: "prestamo",
                  titulo: "Préstamo",
                  render: (p) => (
                    <span className="text-grafito">
                      {formatFecha(p.fechaPrestamo)}
                    </span>
                  ),
                },
                {
                  clave: "limite",
                  titulo: "Fecha límite",
                  render: (p) => (
                    <span className="text-grafito">
                      {formatFecha(p.fechaLimite)}
                    </span>
                  ),
                },
                {
                  clave: "estado",
                  titulo: "Estado",
                  render: (p) => (
                    <EstadoPrestamoPill
                      estado={p.estado}
                      detalle={detalleEstadoPrestamo(p)}
                    />
                  ),
                },
                {
                  clave: "accion",
                  titulo: "Acción",
                  accion: true,
                  alinear: "derecha",
                  render: (p) => (
                    <BotonLink href={`/prestamos/${p.id}`} tamano="pill">
                      Ver detalle
                    </BotonLink>
                  ),
                },
              ]}
            />
          </Card>
          <CargarMas hayMas={lista.hayMas} cargando={lista.cargandoMas} onCargar={lista.cargarMas} />
        </div>
          </>
        )}
      </Contenido>
    </>
  );
}
