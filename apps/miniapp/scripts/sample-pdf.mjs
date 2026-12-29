export function samplePdf(revision) {
  const line = 'BT /F1 18 Tf 40 108 Td (CAMPUS / TEST ONLY R' + revision + ') Tj 0 -40 Td (CNY 128.50) Tj ET'
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 170] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + line.length + ' >>\nstream\n' + line + '\nendstream',
  ]
  let doc = '%PDF-1.4\n'
  const offsets = []
  for (const [i, part] of parts.entries()) {
    offsets.push(String(doc.length).padStart(10, '0') + ' 00000 n \n')
    doc += (i + 1) + ' 0 obj\n' + part + '\nendobj\n'
  }
  const start = doc.length
  doc += 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('')
  doc += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n'
  return Buffer.from(doc)
}
