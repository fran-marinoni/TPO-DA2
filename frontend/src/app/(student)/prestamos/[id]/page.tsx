"use client";

import { useReglas } from "@/lib/referencias";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Cabecera, Contenido } from "@/components/shell/Cabecera";
import { BotonNotificaciones } from "@/components/shell/PanelNotificaciones";
import { Boton, BotonLink } from "@/components/ui/Boton";
import { Aviso, Card, Dato, Datos } from "@/components/ui/Card";
import { EstadoPrestamoPill } from "@/components/ui/StatusPill";
import { Mono, SinResultados } from "@/components/ui/Tabla";
import { mensajeDeError } from "@/lib/api/errors";
import { getLoan, renewLoan } from "@/lib/api/loans";
import { useApi } from "@/lib/api/consultas";
import { SinDatos } from "@/components/ui/SinDatos";
import { enDias, formatFecha } from "@/lib/formato";
import { nombreSede } from "@/lib/referencias";
import type { LoanView } from "@/lib/domain/types";

/* ---------------------------------------------------------------
   Pantalla 08: ficha de un prestamo con sus fechas, el ejemplar
   asignado y la renovacion.

   El backend filtra por el token: un prestamo ajeno responde error.
   --------------------------------------------------------------- */

/** Texto del renglon "Dias restantes" segun en que situacion esta el prestamo. */
function textoDias(prestamo: LoanView): string {
  if (prestamo.fechaDevolucion) {
    return `Devuelto el ${formatFecha(prestamo.fechaDevolucion)}`;
  }
  if (prestamo.diasAtraso > 0) return `${enDias(prestamo.diasAtraso)} de atraso`;
  return enDias(prestamo.diasRestantes);
}

export default function DetallePrestamo() {
  const { id } = useParams<{ id: string }>();
  const [error, setError] = useState<string | null>(null);
  const [renovado, setRenovado] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  const { datos: prestamo, error: errorCarga, cargando } = useApi(["getLoan", id], () => getLoan(id));

  async function renovar() {
    if (!prestamo) return;
    setError(null);
    setEnviando(true);
    try {
      const actualizado = await renewLoan(prestamo.id);
      // Los dias salen de las fechas que devolvio el backend, no de una constante del front.
      const dias = Math.round((Date.parse(actualizado.fechaLimite) - Date.parse(prestamo.fechaLimite)) / 86_400_000);
      setRenovado(
        `Renovamos el préstamo por ${enDias(dias)}. La nueva fecha límite es el ${formatFecha(actualizado.fechaLimite)}.`,
      );
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <>
      <Cabecera
        migas={[
          { etiqueta: "Biblioteca" },
          { etiqueta: "Mis préstamos", href: "/prestamos" },
          { etiqueta: prestamo?.codigo ?? "Préstamo" },
        ]}
        titulo="Detalle de préstamo"
      >
        <BotonNotificaciones />
      </Cabecera>

      <Contenido ancho="angosto">
        {!prestamo && (cargando || errorCarga) ? (
          <SinDatos error={errorCarga} />
        ) : !prestamo ? (
          <Card>
            <SinResultados
              titulo="No encontramos ese préstamo"
              detalle="Puede que el identificador esté mal escrito o que el préstamo sea de otra cuenta."
            />
            <div className="mt-5 flex justify-center">
              <BotonLink href="/prestamos" variante="neutro" tamano="chico">
                Volver a mis préstamos
              </BotonLink>
            </div>
          </Card>
        ) : (
          <FichaPrestamo
            prestamo={prestamo}
            error={error}
            renovado={renovado}
            enviando={enviando}
            onRenovar={renovar}
          />
        )}
      </Contenido>
    </>
  );
}

function FichaPrestamo({
  prestamo,
  error,
  renovado,
  enviando,
  onRenovar,
}: {
  prestamo: LoanView;
  error: string | null;
  renovado: string | null;
  enviando: boolean;
  onRenovar: () => void;
}) {
  // Si se puede renovar lo decide el backend; el motivo ya viene escrito para pantalla.
  const reglas = useReglas();
  const evaluacion = {
    puede: prestamo.renovacion.puede,
    motivo: prestamo.renovacion.puede
      ? `Podés extender la devolución ${enDias(reglas?.diasRenovacion ?? 3)}.`
      : (prestamo.renovacion.motivo ?? "Este préstamo no se puede renovar."),
  };

  return (
    <Card>
      {/* Encabezado de la ficha */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="serif text-xl sm:text-[23px]">
            {prestamo.libro.titulo}
          </h2>
          <p className="mt-1 text-[13px] text-tenue">
            {prestamo.libro.autor} · {nombreSede(prestamo.sede)}
          </p>
        </div>
        <EstadoPrestamoPill estado={prestamo.estado} />
      </div>

      <div className="mt-4 rounded-[12px] border border-borde-suave px-4">
        <Datos>
          <Dato label="ID de préstamo" destacado>
            <Mono>{prestamo.codigo}</Mono>
          </Dato>
          <Dato label="Ejemplar" destacado>
            <Mono>{prestamo.copia}</Mono>
          </Dato>
          <Dato label="Fecha de préstamo" destacado>
            {formatFecha(prestamo.fechaPrestamo)}
          </Dato>
          <Dato label="Fecha límite" destacado>
            {formatFecha(prestamo.fechaLimite)}
          </Dato>
          <Dato label="Días restantes" destacado>
            {textoDias(prestamo)}
          </Dato>
          <Dato label="Renovaciones" destacado>
            {prestamo.renovaciones} de {reglas?.maxRenovaciones ?? "—"}
          </Dato>
        </Datos>
      </div>

      {/* Renovacion: el motivo lo escribe el backend */}
      <div className="mt-4 flex flex-col gap-3">
        {renovado ? (
          <Aviso tono="ok" titulo="Préstamo renovado">
            {renovado}
          </Aviso>
        ) : (
          <Aviso tono={evaluacion.puede ? "info" : "alerta"}>
            {evaluacion.motivo}
          </Aviso>
        )}

        {error && <Aviso tono="error">{error}</Aviso>}

        {prestamo.sancion && (
          <p className="text-[13px] text-tenue">
            Este préstamo tiene una sanción asociada.{" "}
            <Link
              href={`/sanciones/${prestamo.sancion.id}`}
              className="font-semibold text-secundario hover:text-institucional"
            >
              Ver sanción
            </Link>
          </p>
        )}
      </div>

      <div className="mt-5 flex flex-wrap gap-2.5">
        <Boton
          variante="avanzar"
          tamano="chico"
          disabled={!evaluacion.puede || renovado !== null}
          cargando={enviando}
          onClick={onRenovar}
        >
          Renovar por {enDias(reglas?.diasRenovacion ?? 3)}
        </Boton>
        <BotonLink href="/prestamos" variante="neutro" tamano="chico">
          Volver
        </BotonLink>
      </div>
    </Card>
  );
}
