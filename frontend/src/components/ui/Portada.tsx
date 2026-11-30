"use client";

import { useEffect, useState } from "react";
import { pedirBlob } from "@/lib/api/http";

/* ---------------------------------------------------------------
   Portada de libro.

   La URL viene del backend (`portadaUrl` del libro):
   - "https://...": imagen externa, va directo en el <img>.
   - "/covers/...": archivo subido a la Biblioteca. Pasa por el gateway
     con el token, asi que se pide con fetch y se muestra como blob.
   Sin portada (o si falla la carga) se dibuja el lomo con trama
   diagonal de la maqueta (.lomo en globals.css), con el titulo encima
   en las tarjetas del catalogo.
   --------------------------------------------------------------- */

const TAMANOS = {
  xs: "h-[46px] w-[34px] rounded-[5px]",
  sm: "h-[70px] w-[52px] rounded-md",
  md: "h-[220px] w-full rounded-[10px]",
  lg: "h-[220px] w-[160px] rounded-xl",
} as const;

export function Portada({
  titulo,
  tamano = "xs",
  mostrarTitulo = false,
  url,
}: {
  titulo: string;
  tamano?: keyof typeof TAMANOS;
  /** Superpone el título sobre la trama (tarjetas y ficha de detalle). */
  mostrarTitulo?: boolean;
  /** `portadaUrl` del libro, o una URL de vista previa (blob:) en el formulario. */
  url?: string | null;
}) {
  const src = useSrcPortada(url);
  // Guardamos la src que fallo (no un booleano) para reintentar si cambia.
  const [fallo, setFallo] = useState<string>();
  if (src && fallo !== src) {
    return (
      // object-contain muestra la tapa entera; el fondo rellena el sobrante de la caja.
      <div className={`shrink-0 overflow-hidden border border-borde bg-[#f3f6f9] ${TAMANOS[tamano]}`}>
        {/* <img> simple: next/image no puede mandar el token ni mostrar blobs */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          // El titulo ya figura al lado en todas las vistas: la imagen es decorativa.
          alt=""
          className="h-full w-full object-contain"
          onError={() => setFallo(src)}
        />
      </div>
    );
  }
  return (
    <div
      className={`lomo shrink-0 ${TAMANOS[tamano]} ${
        mostrarTitulo ? "flex items-center justify-center p-3" : ""
      }`}
      role="img"
      aria-label={`Portada de ${titulo}`}
    >
      {mostrarTitulo && (
        <span className="serif line-clamp-4 text-center text-[13px] leading-snug text-grafito">
          {titulo}
        </span>
      )}
    </div>
  );
}

/**
 * Cache de portadas internas ya descargadas: ruta -> object URL. Los archivos
 * nunca cambian (cada subida tiene nombre nuevo), asi que no hace falta invalidar.
 */
const descargadas = new Map<string, Promise<string>>();

function useSrcPortada(url: string | null | undefined): string | undefined {
  const interna = url?.startsWith("/covers/") ? url : undefined;
  const [blob, setBlob] = useState<{ ruta: string; src: string }>();

  useEffect(() => {
    if (!interna) return;
    let vigente = true;
    let pedido = descargadas.get(interna);
    if (!pedido) {
      pedido = pedirBlob(interna).then((b) => URL.createObjectURL(b));
      // Si falla no se cachea: el proximo render vuelve a intentar.
      pedido.catch(() => descargadas.delete(interna));
      descargadas.set(interna, pedido);
    }
    pedido.then(
      (src) => vigente && setBlob({ ruta: interna, src }),
      () => undefined,
    );
    return () => {
      vigente = false;
    };
  }, [interna]);

  if (!url) return undefined;
  if (!interna) return url;
  return blob?.ruta === interna ? blob.src : undefined;
}
