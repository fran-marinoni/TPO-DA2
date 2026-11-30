import { Boton } from "./Boton";

/** Pie de una lista paginada: pide la pagina siguiente si la hay. */
export function CargarMas({ hayMas, cargando, onCargar }: { hayMas: boolean; cargando: boolean; onCargar: () => void }) {
  if (!hayMas) return null;
  return (
    <div className="mt-3.5 flex justify-center">
      <Boton type="button" variante="contorno" tamano="chico" cargando={cargando} onClick={onCargar}>
        Cargar más
      </Boton>
    </div>
  );
}
