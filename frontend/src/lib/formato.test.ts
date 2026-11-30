import { describe, expect, test } from "vitest";
import { detalleEstadoPrestamo, enDias, formatFecha, formatMonto, sumarDias } from "./formato";

describe("formato", () => {
  test("fechas y días", () => {
    expect(formatFecha("2026-08-26")).toBe("26/08/2026");
    expect(enDias(1)).toBe("1 día");
    expect(enDias(3)).toBe("3 días");
    expect(sumarDias("2026-12-30", 3)).toBe("2027-01-02");
  });

  test("montos: sin centavos si es entero, con dos si no", () => {
    expect(formatMonto(2500).replace(/\s/g, " ")).toBe("$ 2.500");
    expect(formatMonto(2500.5).replace(/\s/g, " ")).toBe("$ 2.500,50");
  });

  test("detalle del estado usa los días que calculó el backend", () => {
    expect(detalleEstadoPrestamo({ fechaDevolucion: null, diasAtraso: 3, diasRestantes: -3 })).toBe("3 días de atraso");
    expect(detalleEstadoPrestamo({ fechaDevolucion: null, diasAtraso: 0, diasRestantes: 2 })).toBe("2 días restantes");
    expect(detalleEstadoPrestamo({ fechaDevolucion: "2026-07-29", diasAtraso: 0, diasRestantes: 0 })).toBe("Devuelto 29/07/2026");
  });
});
