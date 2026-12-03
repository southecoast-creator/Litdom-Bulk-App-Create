/**
 * Reads the text of every page of a PDF, line by line, with pdf.js.
 * The legacy build is used so it also runs on older phones / iPhone Safari.
 */

/** The small part of a pdf.js document that is used here (so it can be tested without a browser) */
export interface PdfDocumentLike {
  numPages: number;
  getPage(n: number): Promise<{
    getTextContent(): Promise<{ items: any[] }>;
  }>;
}

export async function pageLinesFromPdfDocument(doc: PdfDocumentLike): Promise<string[][]> {
  const pages: string[][] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const lines: string[] = [];
    let line = '';
    let lastY: number | null = null;
    const push = () => {
      if (line.trim() !== '') lines.push(line);
      line = '';
    };
    for (const it of content.items) {
      if (typeof it.str !== 'string') continue;
      const y: number | null = Array.isArray(it.transform) ? it.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) push();
      line += it.str;
      if (y !== null) lastY = y;
      if (it.hasEOL) push();
    }
    push();
    pages.push(lines);
  }
  return pages;
}

export async function loadPdfPageLines(file: Blob): Promise<string[][]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const worker: any = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data }).promise;
  try {
    return await pageLinesFromPdfDocument(doc);
  } finally {
    doc.destroy?.();
  }
}
