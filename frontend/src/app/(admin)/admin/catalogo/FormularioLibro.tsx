"use client";

import { useCategorias, useSedes } from "@/lib/referencias";
import { useEffect, useRef, useState } from "react";
import { Boton, BotonLink } from "@/components/ui/Boton";
import { Aviso } from "@/components/ui/Card";
import {
  AccionesForm,
  Campo,
  CampoSelect,
  CampoTexto,
  GrillaCampos,
} from "@/components/ui/Form";
import { Portada } from "@/components/ui/Portada";
import type { CambioPortada } from "@/lib/api/books";
import { mensajeDeError } from "@/lib/api/errors";
import { prepararPortada, TIPOS_ACEPTADOS } from "@/lib/imagen";
import { validarAnio, validarCantidad, validarIsbn, validarObligatorio } from "@/lib/validacion";
import type { Categoria, SedeId } from "@/lib/domain/types";

/* ---------------------------------------------------------------
   Formulario compartido por el alta (pantalla 16) y la edicion
   (pantalla 17) de un titulo.

   Las dos pantallas muestran la misma grilla de campos: la unica
   diferencia es que en la edicion el ISBN viene deshabilitado y no
   se piden sede ni cantidad, porque los ejemplares se administran
   en la pantalla 18.

   La validacion es en vivo: cada campo se valida al perder el foco
   y todos de nuevo al enviar, igual que el estado de error que el
   mockup 16 muestra sobre el ISBN.
   --------------------------------------------------------------- */

/** Sin categoria elegida: las validas las da la API y hay que elegir una. */
export const CATEGORIA_INICIAL: Categoria = "";

/** Valores del formulario: todo texto, como lo maneja un input. */
export interface ValoresLibro {
  titulo: string;
  autor: string;
  isbn: string;
  editorial: string;
  anio: string;
  categoria: Categoria;
  sede: SedeId;
  cantidad: string;
  descripcion: string;
}

/** Valores ya convertidos a los tipos que espera la API. */
export interface DatosLibro {
  titulo: string;
  autor: string;
  isbn: string;
  editorial: string;
  anio: number;
  categoria: Categoria;
  sede: SedeId;
  cantidad: number;
  descripcion: string;
  /** Que hacer con la portada; se aplica despues de guardar la ficha. */
  portada: CambioPortada;
}

type Campos = keyof ValoresLibro;
type Errores = Partial<Record<Campos, string>>;

export function FormularioLibro({
  modo,
  inicial,
  bajada,
  textoGuardar,
  avisoExtra,
  portadaActual = null,
  onGuardar,
}: {
  /** "alta" pide ISBN, sede y cantidad; "edicion" deshabilita el ISBN. */
  modo: "alta" | "edicion";
  inicial: ValoresLibro;
  bajada: string;
  textoGuardar: string;
  /** Bloque opcional sobre las acciones, como la nota de la pantalla 17. */
  avisoExtra?: React.ReactNode;
  /** portadaUrl actual del libro (edicion). */
  portadaActual?: string | null;
  onGuardar: (datos: DatosLibro) => Promise<void>;
}) {
  const esAlta = modo === "alta";
  const categorias = useCategorias(true);
  const { sedes } = useSedes();

  const [valores, setValores] = useState<ValoresLibro>(inicial);
  const [errores, setErrores] = useState<Errores>({});
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [portada, setPortada] = useState<CambioPortada>({ tipo: "ninguno" });

  /** Valida un solo campo. Devuelve null cuando el campo esta bien. */
  function validar(campo: Campos, valores: ValoresLibro): string | null {
    switch (campo) {
      case "titulo":
        return validarObligatorio(valores.titulo, "El título");
      case "autor":
        return validarObligatorio(valores.autor, "El autor");
      case "isbn":
        return esAlta ? validarIsbn(valores.isbn) : null;
      case "anio":
        return validarAnio(valores.anio);
      case "categoria":
        return valores.categoria ? null : "Elegí una categoría.";
      case "cantidad":
        return esAlta ? validarCantidad(valores.cantidad) : null;
      default:
        return null;
    }
  }

  /** Campos que participan de la validacion, segun el modo. */
  const validables: Campos[] = esAlta
    ? ["titulo", "autor", "isbn", "anio", "categoria", "cantidad"]
    : ["titulo", "autor", "anio", "categoria"];

  function cambiar<C extends Campos>(campo: C, valor: ValoresLibro[C]) {
    const siguientes = { ...valores, [campo]: valor };
    setValores(siguientes);

    // Si el campo ya tenia error, lo revalidamos mientras se escribe
    // para que el mensaje desaparezca en cuanto se corrige.
    if (errores[campo]) {
      setErrores({ ...errores, [campo]: validar(campo, siguientes) ?? undefined });
    }
  }

  function alSalir(campo: Campos) {
    setErrores((previos) => ({
      ...previos,
      [campo]: validar(campo, valores) ?? undefined,
    }));
  }

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();
    setError(null);

    const encontrados: Errores = {};
    for (const campo of validables) {
      const mensaje = validar(campo, valores);
      if (mensaje) encontrados[campo] = mensaje;
    }
    setErrores(encontrados);
    if (Object.keys(encontrados).length > 0) return;

    setEnviando(true);
    try {
      await onGuardar({
        titulo: valores.titulo,
        autor: valores.autor,
        isbn: valores.isbn.replace(/[\s-]/g, ""),
        editorial: valores.editorial,
        anio: Number(valores.anio),
        categoria: valores.categoria,
        sede: valores.sede,
        cantidad: Number(valores.cantidad),
        descripcion: valores.descripcion,
        portada,
      });
    } catch (e) {
      setError(mensajeDeError(e));
      setEnviando(false);
    }
  }

  return (
    <form onSubmit={enviar} noValidate>
      <p className="text-[13px] leading-relaxed text-tenue">{bajada}</p>

      <div className="mt-5">
        <GrillaCampos>
          <div className="sm:col-span-2">
            <Campo
              label="Título"
              value={valores.titulo}
              onChange={(e) => cambiar("titulo", e.target.value)}
              onBlur={() => alSalir("titulo")}
              error={errores.titulo}
              placeholder="Refactoring"
              obligatorio
            />
          </div>

          <Campo
            label="Autor"
            value={valores.autor}
            onChange={(e) => cambiar("autor", e.target.value)}
            onBlur={() => alSalir("autor")}
            error={errores.autor}
            placeholder="Martin Fowler"
            obligatorio
          />

          <Campo
            label="ISBN"
            inputMode="numeric"
            value={valores.isbn}
            onChange={(e) => cambiar("isbn", e.target.value)}
            onBlur={() => alSalir("isbn")}
            error={esAlta ? errores.isbn : undefined}
            ayuda={
              esAlta
                ? undefined
                : "El ISBN identifica al título y no se puede modificar."
            }
            placeholder="9780134757599"
            disabled={!esAlta}
            obligatorio
          />

          <Campo
            label="Editorial"
            value={valores.editorial}
            onChange={(e) => cambiar("editorial", e.target.value)}
            placeholder="Addison-Wesley"
          />

          <Campo
            label="Año"
            inputMode="numeric"
            value={valores.anio}
            onChange={(e) => cambiar("anio", e.target.value)}
            onBlur={() => alSalir("anio")}
            error={errores.anio}
            placeholder="2018"
            obligatorio
          />

          <CampoSelect
            label="Categoría"
            value={valores.categoria}
            onChange={(e) => cambiar("categoria", e.target.value as Categoria)}
            opciones={[
              ...(valores.categoria ? [] : [{ valor: "", etiqueta: "Elegí una categoría" }]),
              ...(categorias ?? []).map((categoria) => ({ valor: categoria, etiqueta: categoria })),
            ]}
            error={errores.categoria}
          />

          {esAlta && (
            <>
              <CampoSelect
                label="Sede asignada"
                value={valores.sede}
                onChange={(e) => cambiar("sede", e.target.value as SedeId)}
                opciones={(sedes ?? []).map((sede) => ({
                  valor: sede.id,
                  etiqueta: `${sede.nombre} (${sede.ciudad})`,
                }))}
                ayuda="Sede donde ingresan los primeros ejemplares."
              />

              <Campo
                label="Cantidad de ejemplares"
                inputMode="numeric"
                value={valores.cantidad}
                onChange={(e) => cambiar("cantidad", e.target.value)}
                onBlur={() => alSalir("cantidad")}
                error={errores.cantidad}
                placeholder="3"
                obligatorio
              />
            </>
          )}

          <div className="sm:col-span-2">
            <CampoTexto
              label="Descripción"
              value={valores.descripcion}
              onChange={(e) => cambiar("descripcion", e.target.value)}
              placeholder="Resumen del contenido y uso que se le da en las materias."
            />
          </div>
        </GrillaCampos>
      </div>

      <CampoPortada titulo={valores.titulo} actual={portadaActual} cambio={portada} onCambio={setPortada} />

      {avisoExtra && <div className="mt-4">{avisoExtra}</div>}

      {error && (
        <div className="mt-4">
          <Aviso tono="error">{error}</Aviso>
        </div>
      )}

      <div className="mt-5">
        <AccionesForm>
          <Boton type="submit" variante="confirmar" cargando={enviando}>
            {textoGuardar}
          </Boton>
          <BotonLink href="/admin/catalogo" variante="neutro">
            Cancelar
          </BotonLink>
        </AccionesForm>
      </div>
    </form>
  );
}

/**
 * Recuadro de portada del mockup: subir una imagen, pegar una URL externa o
 * quitar la actual. No se manda nada hasta que se guarda el formulario.
 */
function CampoPortada({
  titulo,
  actual,
  cambio,
  onCambio,
}: {
  titulo: string;
  actual: string | null;
  cambio: CambioPortada;
  onCambio: (c: CambioPortada) => void;
}) {
  const entrada = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [procesando, setProcesando] = useState(false);
  const [mostrarUrl, setMostrarUrl] = useState(false);
  const [vistaPrevia, setVistaPrevia] = useState<string>();

  // La vista previa de un archivo es un blob: URL que hay que liberar.
  useEffect(() => {
    if (cambio.tipo !== "archivo") return setVistaPrevia(undefined);
    const u = URL.createObjectURL(cambio.imagen);
    setVistaPrevia(u);
    return () => URL.revokeObjectURL(u);
  }, [cambio]);

  const urlMostrada =
    cambio.tipo === "archivo" ? vistaPrevia
    : cambio.tipo === "url" ? cambio.url
    : cambio.tipo === "quitar" ? null
    : actual;
  const hayPortada = Boolean(urlMostrada);

  async function elegirArchivo(archivo: File | undefined) {
    if (!archivo) return;
    setError(null);
    setProcesando(true);
    try {
      onCambio({ tipo: "archivo", imagen: await prepararPortada(archivo) });
      setMostrarUrl(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProcesando(false);
      if (entrada.current) entrada.current.value = "";
    }
  }

  return (
    <div className="mt-4">
      <p className="mb-1.5 text-xs font-semibold text-grafito">Portada</p>
      <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-dashed border-borde-fuerte bg-[#FBFCFD] px-4 py-3.5">
        <Portada titulo={titulo || "Sin título"} tamano="sm" url={urlMostrada} />
        <div className="min-w-0 flex-1">
          <p className="text-xs leading-relaxed text-tenue">
            {cambio.tipo === "archivo" ? "Imagen lista: se sube al guardar."
              : cambio.tipo === "url" ? "Se usará la imagen de esa URL al guardar."
              : cambio.tipo === "quitar" ? "La portada se quita al guardar."
              : hayPortada ? "Portada actual del título."
              : "Sin portada: el catálogo muestra un recuadro con el título."}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              ref={entrada}
              type="file"
              accept={TIPOS_ACEPTADOS}
              className="sr-only"
              id="archivo-portada"
              onChange={(e) => void elegirArchivo(e.target.files?.[0])}
            />
            <Boton type="button" variante="contorno" tamano="chico" cargando={procesando}
              onClick={() => entrada.current?.click()}>
              Subir imagen
            </Boton>
            <Boton type="button" variante="texto" tamano="chico" onClick={() => setMostrarUrl((v) => !v)}>
              Usar una URL
            </Boton>
            {(hayPortada || cambio.tipo !== "ninguno") && (
              <Boton type="button" variante="texto" tamano="chico"
                onClick={() => { onCambio(actual ? { tipo: "quitar" } : { tipo: "ninguno" }); setMostrarUrl(false); setError(null); }}>
                {cambio.tipo === "ninguno" ? "Quitar portada" : actual ? "Quitar portada" : "Descartar"}
              </Boton>
            )}
          </div>
          {mostrarUrl && (
            <div className="mt-2">
              <Campo
                type="url"
                inputMode="url"
                label="URL de la imagen"
                value={cambio.tipo === "url" ? cambio.url : ""}
                onChange={(e) => onCambio(e.target.value.trim() ? { tipo: "url", url: e.target.value } : { tipo: "ninguno" })}
                placeholder="https://covers.openlibrary.org/b/isbn/9780132350884-L.jpg"
              />
            </div>
          )}
          {error && <p className="mt-2 text-xs text-rojo" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  );
}
