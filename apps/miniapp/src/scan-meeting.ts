// #ifdef H5
import QR from 'qrcode-reader'

function readImage(data: ImageData): string | undefined {
  let code: string | undefined
  const reader = new QR()
  reader.callback = (error, value) => { if (!error) code = value?.result }
  reader.decode(data)
  return code
}

async function decodeImage(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024) throw new Error('请选择 5 MB 以内的二维码图片。')
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) throw new Error('请选择 PNG、JPG、GIF 或 WebP 图片。')
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('浏览器无法读取图片。')
    const longest = Math.max(image.width, image.height)
    // User screenshots may have been scaled by the browser at fractional zoom.
    for (const size of new Set([450, Math.min(1280, longest), 675])) {
      const scale = size / longest
      canvas.width = Math.round(image.width * scale)
      canvas.height = Math.round(image.height * scale)
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const result = readImage(ctx.getImageData(0, 0, canvas.width, canvas.height))
      if (result) return result
    }
    throw new Error('未识别到二维码，请选择清晰、完整的图片。')
  } finally { image.close() }
}
// #endif

export function scanMeetingCode() {
  return new Promise<string>((resolve, reject) => {
    // #ifdef MP-WEIXIN
    uni.scanCode({
      onlyFromCamera: true, scanType: ['qrCode'],
      success: data => resolve(data.result),
      fail: error => {
        if (/cancel/i.test(error.errMsg)) resolve('')
        else reject(new Error('扫码失败，请允许使用相机后重新扫描。'))
      },
    })
    // #endif
    // #ifdef H5
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/webp,image/gif'
    input.oncancel = () => resolve('')
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return resolve('')
      try { resolve(await decodeImage(file)) }
      catch { reject(new Error('请重新选择清晰、完整的签到码图片，限 5 MB 以内的 PNG、JPG、GIF 或 WebP。')) }
    }
    input.click()
    // #endif
  })
}
