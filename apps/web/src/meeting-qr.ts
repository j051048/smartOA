import qrcode from 'qrcode-generator'

// Render locally with a four-module quiet zone. Never forward an attendance code to a QR service.
export function qrImage(code: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(code, 'Byte')
  qr.make()
  return qr.createDataURL(10, 40)
}
