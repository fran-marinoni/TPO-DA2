"use client";

import { useState } from "react";
import { Cabecera, Contenido } from "@/components/shell/Cabecera";
import { BotonLink } from "@/components/ui/Boton";
import { Card } from "@/components/ui/Card";
import { BarraFiltros, Buscador, Tabs } from "@/components/ui/Filtros";
import { EstadoPrestamoPill } from "@/components/ui/StatusPill";
import { CeldaDoble, Mono, SinResultados, TablaDatos } from "@/components/ui/Tabla";
import { detalleEstadoPrestamo, formatFecha } from "@/lib/formato";
import { nombreSede } from "@/lib/referencias";
import { SinDatos } from "@/components/ui/SinDatos";
import { getLoans, getLoanStats, type FiltroPrestamos } from "@/lib/api/loans";
import { useApi, useListado } from "@/lib/api/consultas";
import { CargarMas } from "@/components/ui/CargarMas";
import { useBusqueda } from "@/lib/useBusqueda";

/* ---------------------------------------------------------------
   Pantalla 20: gestion de prestamos.

   A diferencia de "Mis prestamos", lista los de todo el sistema y
   permite buscar por ID, DNI, legajo, nombre o ISBN.
   --------------------------------------------------------------- */

type Estado = NonNullable<FiltroPrestamos["estado"]>;

export default function PrestamosAdmin() {
  const { texto: q, setTexto: setQ, consulta } = useBusqueda();
  const [estado, setEstado] = useState<Estado>("activos");

  // El backend filtra por estado (una sola definicion de "vencido") y cuenta para las pestanas.
  const conteo = useApi(["prestamos", "stats", { q: consulta }], () => getLoanStats({ q: consulta }));
  const lista = useListado(["prestamos", { q: consulta, estado }], (cursor) => getLoans({ q: consulta, estado }, cursor));
  const filtrados = lista.items ?? [];
  const contar = (filtro: Estado) => conteo.datos?.[filtro];

  return (
    <>
      <Cabecera
        migas={[{ etiqueta: "Biblioteca" }, { etiqueta: "Préstamos" }]}
        titulo="Gestión de préstamos"
      />

      <Contenido>
        <BarraFiltros>
          <Buscador
            valor={q}
            onChange={setQ}
            placeholder="Buscar por ID de préstamo, DNI, legajo, nombre o ISBN"
          />
        </BarraFiltros>

        <div className="mt-3.5">
          <Tabs
            valor={estado}
            onChange={setEstado}
            opciones={[
              { id: "activos", etiqueta: "Activos", cantidad: contar("activos") },
              { id: "vencidos", etiqueta: "Vencidos", cantidad: contar("vencidos") },
              { id: "devueltos", etiqueta: "Devueltos", cantidad: contar("devueltos") },
              { id: "todos", etiqueta: "Todos", cantidad: contar("todos") },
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
            etiqueta="Préstamos del sistema"
            filas={filtrados}
            claveFila={(p) => p.id}
            vacio={
              <SinResultados
                titulo="No hay préstamos para mostrar"
                detalle={
                  q.trim()
                    ? "Ningún préstamo coincide con la búsqueda. Probá con el ID, el DNI o el legajo."
                    : "Cuando se registren préstamos en este estado van a aparecer acá."
                }
              />
            }
            columnas={[
              {
                clave: "id",
                titulo: "ID",
                ancho: "110px",
                render: (p) => <Mono>{p.codigo}</Mono>,
              },
              {
                clave: "estudiante",
                titulo: "Estudiante",
                principal: true,
                render: (p) => (
                  <CeldaDoble
                    principal={p.estudiante.nombre}
                    detalle={`Legajo ${p.estudiante.legajo}`}
                  />
                ),
              },
              {
                clave: "libro",
                titulo: "Libro",
                render: (p) => (
                  <CeldaDoble principal={p.libro.titulo} detalle={p.copia} />
                ),
              },
              {
                clave: "sede",
                titulo: "Sede",
                render: (p) => nombreSede(p.sede),
              },
              {
                clave: "prestamo",
                titulo: "Préstamo",
                render: (p) => formatFecha(p.fechaPrestamo),
              },
              {
                clave: "limite",
                titulo: "Límite",
                render: (p) => formatFecha(p.fechaLimite),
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
                render: (p) =>
                  p.fechaDevolucion ? (
                    <span className="text-xs text-apagado">
                      Devuelto {formatFecha(p.fechaDevolucion)}
                    </span>
                  ) : (
                    <BotonLink
                      href={`/admin/devolucion?q=${p.codigo}`}
                      tamano="pill"
                      variante="avanzar"
                    >
                      Devolución
                    </BotonLink>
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
