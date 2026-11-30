import { Suspense } from "react";
import { Guard } from "@/components/shell/Guard";

/** Area del bibliotecario: pantallas 14 a 22. */
export default function LayoutAdmin({
  children,
}: {
  children: React.ReactNode;
}) {
  // Suspense: las paginas leen ?q= con useSearchParams (ver useBusqueda).
  return (
    <Guard rol="bibliotecario">
      <Suspense>{children}</Suspense>
    </Guard>
  );
}
