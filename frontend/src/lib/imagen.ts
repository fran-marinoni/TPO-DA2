/* ---------------------------------------------------------------
   Preparacion de la portada antes de subirla.

   Una foto de celular pesa 3-5 MB y el gateway corta en 1 MB: se
   redimensiona a lo que la UI necesita (la tapa mas grande se ve a
   160x220) y se reencodea como JPEG. Queda en ~100-200 KB.
   --------------------------------------------------------------- */

const LADO_MAXIMO = 900;
const CALIDAD = 0.85;
export const TIPOS_ACEPTADOS = "image/jpeg,image/png,image/webp";

export async function prepararPortada(archivo: File): Promise<Blob> {
  if (!TIPOS_ACEPTADOS.split(",").includes(archivo.type)) {
    throw new Error("La portada tiene que ser una imagen JPG, PNG o WebP.");
  }
  let imagen: ImageBitmap;
  try {
    imagen = await createImageBitmap(archivo);
  } catch {
    throw new Error("No pudimos leer esa imagen. Probá con otro archivo.");
  }
  const escala = Math.min(1, LADO_MAXIMO / Math.max(imagen.width, imagen.height));
  const ancho = Math.round(imagen.width * escala);
  const alto = Math.round(imagen.height * escala);

  const lienzo = document.createElement("canvas");
  lienzo.width = ancho;
  lienzo.height = alto;
  const ctx = lienzo.getContext("2d");
  if (!ctx) throw new Error("Tu navegador no permite procesar la imagen.");
  // JPEG no tiene transparencia: un PNG con fondo transparente queda sobre blanco.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, ancho, alto);
  ctx.drawImage(imagen, 0, 0, ancho, alto);
  imagen.close();

  return new Promise((resolver, rechazar) =>
    lienzo.toBlob(
      (b) => (b ? resolver(b) : rechazar(new Error("No pudimos procesar la imagen."))),
      "image/jpeg",
      CALIDAD,
    ),
  );
}
