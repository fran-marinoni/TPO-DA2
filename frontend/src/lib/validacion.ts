/* ---------------------------------------------------------------
   Validaciones de formulario para avisar mientras se escribe. Son
   ayuda de UX: el backend valida de nuevo y es el que decide (por
   ejemplo, el digito verificador del ISBN).
   --------------------------------------------------------------- */

export function validarIsbn(valor: string): string | null {
  const limpio = valor.replace(/[\s-]/g, "").toUpperCase();
  if (!limpio) return "El ISBN es obligatorio.";
  if (!/^(\d{9}[\dX]|\d{13})$/.test(limpio)) return "El ISBN tiene que tener 10 o 13 dígitos (el ISBN-10 puede terminar en X).";
  return null;
}

export function validarObligatorio(valor: string, campo: string): string | null {
  return valor.trim() ? null : `${campo} es obligatorio.`;
}

export function validarAnio(valor: string): string | null {
  if (!valor.trim()) return "El año es obligatorio.";
  const anio = Number(valor);
  if (!Number.isInteger(anio)) return "El año debe ser un número entero.";
  if (anio < 1450 || anio > new Date().getFullYear() + 1) return "Ingresá un año de edición válido.";
  return null;
}

export function validarCantidad(valor: string): string | null {
  if (!valor.trim()) return "La cantidad es obligatoria.";
  const cantidad = Number(valor);
  if (!Number.isInteger(cantidad) || cantidad < 1) return "La cantidad debe ser un número entero mayor a cero.";
  return null;
}
