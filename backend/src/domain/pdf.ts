function pdfEscape(value: string): string {
  const ascii = value.replace(/[^\x20-\x7E]/g, "?");
  return ascii.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function pageStream(lines: string[]): string {
  const body = lines.map((line) => `(${pdfEscape(line)}) Tj T*`).join("\n");
  return `BT\n/F1 11 Tf\n40 800 Td\n14 TL\n${body}\nET`;
}

/** Simple multi-page text PDF (Helvetica). Enough for statements and invoices. */
export function renderTextPdf(lines: string[]): Buffer {
  const pageLines = 46;
  const chunks: string[][] = [];
  const source = lines.length ? lines : ["(empty)"];
  for (let i = 0; i < source.length; i += pageLines) chunks.push(source.slice(i, i + pageLines));

  const pageCount = chunks.length;
  const fontObj = 3 + pageCount * 2;
  const objects: string[] = new Array(fontObj);

  const kids = chunks.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[1] = `<< /Type /Pages /Count ${pageCount} /Kids [${kids}] >>`;

  chunks.forEach((chunk, i) => {
    const pageObj = 3 + i * 2;
    const contentObj = pageObj + 1;
    const stream = pageStream(chunk);
    objects[pageObj - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentObj} 0 R /Resources << /Font << /F1 ${fontObj} 0 R >> >> >>`;
    objects[contentObj - 1] = `<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`;
  });
  objects[fontObj - 1] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((body, idx) => {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "utf8");
}
