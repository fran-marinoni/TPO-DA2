"use client";

import { useState } from "react";
import { Cabecera, Contenido } from "@/components/shell/Cabecera";
import {
  BotonNotificaciones,
  FilaNotificacion,
} from "@/components/shell/PanelNotificaciones";
import { Boton } from "@/components/ui/Boton";
import { Card } from "@/components/ui/Card";
import { Tabs, type Opcion } from "@/components/ui/Filtros";
import { SinResultados } from "@/components/ui/Tabla";
import { SinDatos } from "@/components/ui/SinDatos";
import {
  getNotifications,
  getUnreadCount,
  markAllRead,
  type FiltroNotificaciones,
} from "@/lib/api/notifications";
import { useApi, useListado } from "@/lib/api/consultas";
import { CargarMas } from "@/components/ui/CargarMas";

/* ---------------------------------------------------------------
   Pantalla 13: historial completo de notificaciones del estudiante.

   Reutiliza FilaNotificacion del desplegable del header (pantalla
   12) para que las dos vistas se vean exactamente igual.
   --------------------------------------------------------------- */

const VACIO: Record<FiltroNotificaciones, { titulo: string; detalle: string }> =
  {
    todas: {
      titulo: "No tenés notificaciones",
      detalle: "Acá te vamos a avisar de vencimientos, sanciones y préstamos.",
    },
    sin_leer: {
      titulo: "No tenés notificaciones sin leer",
      detalle: "Ya estás al día con todos los avisos.",
    },
    vencimientos: {
      titulo: "No tenés avisos de vencimiento",
      detalle: "Te vamos a avisar cuando se acerque una fecha límite.",
    },
    sanciones: {
      titulo: "No tenés avisos de sanciones",
      detalle: "Devolvé los ejemplares en fecha y no vas a recibir multas.",
    },
  };

export default function TodasLasNotificaciones() {
  const [filtro, setFiltro] = useState<FiltroNotificaciones>("todas");
  // El backend filtra y pagina; el contador de sin leer tambien sale de ahi.
  const lista = useListado(["notificaciones", filtro], (cursor) => getNotifications(filtro, cursor));
  const { error } = lista;
  const datos = lista.items;
  const visibles = datos ?? [];
  const { datos: sinLeer = 0 } = useApi(["notificaciones", "sin-leer"], getUnreadCount);

  const opciones: Opcion<FiltroNotificaciones>[] = [
    { id: "todas", etiqueta: "Todas" },
    { id: "sin_leer", etiqueta: "Sin leer", cantidad: sinLeer },
    { id: "vencimientos", etiqueta: "Vencimientos" },
    { id: "sanciones", etiqueta: "Sanciones" },
  ];

  return (
    <>
      <Cabecera
        migas={[{ etiqueta: "Biblioteca" }, { etiqueta: "Notificaciones" }]}
        titulo="Todas las notificaciones"
      >
        <BotonNotificaciones />
      </Cabecera>

      <Contenido>
        {!datos ? (
          <SinDatos error={error} />
        ) : (
          <>
        <Tabs
          opciones={opciones}
          valor={filtro}
          onChange={setFiltro}
          etiquetaGrupo="Filtrar notificaciones"
        />

        <div className="mt-4 max-w-[820px]">
          <Card padding={false}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-borde-suave px-5 py-3.5">
              <h2 className="text-[15px] font-semibold">
                {sinLeer === 1 ? "1 notificación sin leer" : `${sinLeer} notificaciones sin leer`}
              </h2>
              {sinLeer > 0 && (
                <Boton
                  variante="texto"
                  tamano="chico"
                  onClick={() => markAllRead()}
                >
                  Marcar todas como leídas
                </Boton>
              )}
            </div>

            {visibles.length === 0 ? (
              <div className="px-5 py-10">
                <SinResultados
                  titulo={VACIO[filtro].titulo}
                  detalle={VACIO[filtro].detalle}
                />
              </div>
            ) : (
              <>
                <ul className="divide-y divide-borde-fino">
                  {visibles.map((notificacion) => (
                    <li key={notificacion.id}>
                      <FilaNotificacion notificacion={notificacion} />
                    </li>
                  ))}
                </ul>
                <div className="pb-4"><CargarMas hayMas={lista.hayMas} cargando={lista.cargandoMas} onCargar={lista.cargarMas} /></div>
                <p className="border-t border-borde-fino bg-[#FBFCFD] px-5 py-3.5 text-center text-[13px] text-apagado">
                  No hay notificaciones más antiguas
                </p>
              </>
            )}
          </Card>
        </div>
          </>
        )}
      </Contenido>
    </>
  );
}
