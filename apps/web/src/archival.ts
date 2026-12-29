// Integer fen only. Never round a floating-point amount for a signed document.
export function uppercaseAmount(fen: number): string {
  if (!Number.isSafeInteger(fen) || fen < 0) throw new RangeError('金额超出范围')
  const digits = '零壹贰叁肆伍陆柒捌玖'
  const integer = String(Math.floor(fen / 100))
  let result = '', gap = false, group = false
  for (let i = 0; i < integer.length; i++) {
    const n = Number(integer[i]), pos = integer.length - i - 1
    if (n) {
      if (gap && result) result += '零'
      result += digits[n] + ['', '拾', '佰', '仟'][pos % 4]
      gap = false
      group = true
    } else gap = true
    if (pos % 4 === 0 && group) {
      result += ['', '万', '亿', '兆'][pos / 4]
      group = false
    }
  }
  const jiao = Math.floor(fen / 10) % 10, fraction = fen % 10
  return (result || '零') + '元' + (jiao ? digits[jiao] + '角' : fraction ? '零' : '')
    + (fraction ? digits[fraction] + '分' : jiao ? '' : '整')
}

// One flattened, browser-rendered JPEG per A4 sheet. Offsets count bytes, including binary streams.
export function evidencePdf(images: Blob[], width: number, height: number) {
  if (!images.length || !images.every(x => x.type === 'image/jpeg' && x.size)) throw new Error('无凭证页')
  const chunks: BlobPart[] = [], offsets = [0]
  let size = 0
  function add(chunk: string | Blob) {
    chunks.push(chunk)
    size += typeof chunk === 'string' ? chunk.length : chunk.size // PDF control strings are ASCII
  }
  function object(id: number, value: string, stream?: Blob) {
    offsets[id] = size
    add(id + ' 0 obj\n<< ' + value)
    if (stream) {
      add(' /Length ' + stream.size + ' >>\nstream\n')
      add(stream)
      add('\nendstream')
    } else add(' >>')
    add('\nendobj\n')
  }
  add('%PDF-1.4\n')
  object(1, '/Type /Catalog /Pages 2 0 R')
  object(2, '/Type /Pages /Count ' + images.length + ' /Kids [' + images.map((_,i) => (i*3+3)+' 0 R').join(' ') + ']')
  images.forEach((img, i) => {
    const p = i*3+3
    object(p, '/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im ' +
      (p+2) + ' 0 R >> >> /Contents ' + (p+1) + ' 0 R')
    object(p+1, '', new Blob(['q 595 0 0 842 0 0 cm /Im Do Q']))
    object(p+2, '/Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', img)
  })
  const start = size
  add('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n')
  offsets.slice(1).forEach(n => add(String(n).padStart(10,'0') + ' 00000 n \n'))
  add('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n')
  return new Blob(chunks, { type: 'application/pdf' })
}
