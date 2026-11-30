import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Prefijo opcional para publicar bajo una subruta (ej. /uade-net). En local queda vacío.
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  // Carpeta del build: permite tener dos builds del mismo código (demo y CORE real) lado a lado.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // nginx manda /uade-net -> /uade-net/; si Next redirige la barra final de vuelta, queda en loop.
  skipTrailingSlashRedirect: true,
  // El indicador flotante de desarrollo se superpone al pie del menu lateral.
  devIndicators: false,
};

export default nextConfig;
