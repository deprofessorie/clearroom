/**
 * Multi-page PDF export. jsPDF is imported lazily so the PDF code stays in a
 * separate chunk and is never part of the first-load bundle.
 */

export type PdfPage = { jpeg: Blob; widthMm: number; heightMm: number }

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error('failed to read blob'))
    reader.readAsDataURL(blob)
  })
}

/**
 * Build a one-page-per-image PDF. Each page uses its own millimetre size and
 * orientation. jsPDF is loaded lazily on first call.
 */
export async function buildPdf(pages: PdfPage[]): Promise<Blob> {
  if (pages.length === 0) throw new Error('no pages to export')
  const { jsPDF } = await import('jspdf')
  const orient = (w: number, h: number) => (w >= h ? 'landscape' : 'portrait') as 'landscape' | 'portrait'
  const first = pages[0]
  const doc = new jsPDF({
    orientation: orient(first.widthMm, first.heightMm),
    unit: 'mm',
    format: [first.widthMm, first.heightMm],
    compress: true,
  })
  doc.addImage(await blobToDataUrl(first.jpeg), 'JPEG', 0, 0, first.widthMm, first.heightMm)
  for (const p of pages.slice(1)) {
    doc.addPage([p.widthMm, p.heightMm], orient(p.widthMm, p.heightMm))
    doc.addImage(await blobToDataUrl(p.jpeg), 'JPEG', 0, 0, p.widthMm, p.heightMm)
  }
  return doc.output('blob')
}