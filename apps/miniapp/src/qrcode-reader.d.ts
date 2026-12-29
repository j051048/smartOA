declare module 'qrcode-reader' {
  export default class QrCode {
    callback: (error: unknown, value?: { result: string }) => void
    decode(data: ImageData): void
  }
}
