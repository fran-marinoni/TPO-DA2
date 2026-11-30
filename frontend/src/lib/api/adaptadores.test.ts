import { describe, expect, test } from "vitest";
import { aActividad, aEjemplar, aPagina, aSancion, aVistaPrestamo, type LoanDto } from "./adaptadores";

const libro = {
  isbn: "9780132350884", title: "Clean Code", author: "R. Martin", publisher: "PH", year: 2008,
  category: "Programación" as const, description: "", active: true, coverUrl: null,
};
const lector = {
  id: "u-ana", name: "Ana García", email: "ana@uade.edu.ar", studentId: "1", nationalId: "1",
  role: "student" as const, defaultSiteId: "monserrat" as const, initials: "AG", label: "Estudiante",
};
const prestamo: LoanDto = {
  id: "00000000-0000-4000-8000-000000001003", code: "PRE-1003", isbn: libro.isbn, copyCode: "BA-001", userId: "u-ana",
  siteId: "monserrat", loanedAt: "2026-08-14", dueAt: "2026-08-28", returnedAt: null, renewals: 0, pickupCode: "RET-1",
  status: "dueSoon", daysLeft: 2, daysLate: 0, book: libro, student: lector, penalty: null,
  renewal: { allowed: false, reason: "Ya usaste las renovaciones." },
  penaltyPreview: null,
};

describe("adaptadores", () => {
  test("préstamo: fechas ISO tal cual, estado traducido y renovación del backend", () => {
    const p = aVistaPrestamo(prestamo);
    expect(p.fechaLimite).toBe("2026-08-28");
    expect(p.estado).toBe("proximo_a_vencer");
    expect(p.codigo).toBe("PRE-1003");
    expect(p.renovacion).toEqual({ puede: false, motivo: "Ya usaste las renovaciones." });
  });

  test("un estado desconocido falla en vez de inventar uno", () => {
    expect(() => aVistaPrestamo({ ...prestamo, status: "lost" as never })).toThrow(/desconocido/);
    expect(() => aEjemplar({ code: "BA-1", isbn: libro.isbn, siteId: "monserrat", status: "stolen" as never })).toThrow(/desconocido/);
  });

  test("dinero: string del contrato a número", () => {
    const s = aSancion({
      id: "x", code: "SAN-00031", loanId: "y", loanCode: "PRE-1001", userId: "u-ana", isbn: libro.isbn,
      amount: "2500.50", currency: "ARS", daysLate: 9, originalDueAt: "2026-08-08", detectedAt: "2026-08-17", paidAt: null, status: "pending",
    });
    expect(s.monto).toBe(2500.5);
    expect(s.estado).toBe("pendiente");
  });

  test("actividad: fecha y hora salen del instante con zona, sin pasar por el reloj del navegador", () => {
    const a = aActividad({ id: "a", type: "loan", text: "x", createdAt: "2026-08-26T23:40:00-03:00" });
    expect(a).toMatchObject({ fecha: "2026-08-26", hora: "23:40" });
  });

  test("página: items adaptados y cursor siguiente", () => {
    expect(aPagina({ items: [1, 2], nextCursor: "abc" }, (n: number) => n * 2)).toEqual({ items: [2, 4], siguiente: "abc" });
    expect(aPagina({ items: [], nextCursor: null }, (n: number) => n).siguiente).toBeNull();
  });
});
