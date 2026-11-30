// Regenera docs/entregas/informe-vistas-arquitectura-integraciones.pdf desde informe.html.
// Necesita Playwright con Chromium:  npx -y playwright@1 install chromium  y luego
//   NODE_PATH=$(npm root -g) node docs/informe/generar-pdf.cjs   (o con playwright instalado localmente)
const path = require("node:path");
const { chromium } = require("playwright");

const html = path.join(__dirname, "informe.html");
const pdf = path.join(__dirname, "..", "entregas", "informe-vistas-arquitectura-integraciones.pdf");

(async () => {
  const navegador = await chromium.launch();
  const pagina = await navegador.newPage();
  await pagina.goto("file://" + html);
  await pagina.waitForLoadState("networkidle");
  await pagina.evaluate(() => document.fonts.ready);
  await pagina.pdf({
    path: pdf, format: "A4", printBackground: true, displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: '<div style="font-size:8px;color:#888;width:100%;text-align:center;font-family:sans-serif">UADEnet Biblioteca (G3) — Página <span class="pageNumber"></span> de <span class="totalPages"></span></div>',
    margin: { top: "16mm", bottom: "18mm", left: "15mm", right: "15mm" },
  });
  await navegador.close();
  console.log("PDF generado en", pdf);
})();
