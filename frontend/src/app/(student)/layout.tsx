import { Suspense } from "react";
import { Guard } from "@/components/shell/Guard";

/** Area del estudiante: pantallas 02 a 13. */
export default function LayoutEstudiante({
  children,
}: {
  children: React.ReactNode;
}) {
  // Suspense: las paginas leen ?q= con useSearchParams (ver useBusqueda).
  return (
    <Guard rol="estudiante">
      <Suspense>{children}</Suspense>
    </Guard>
  );
}
