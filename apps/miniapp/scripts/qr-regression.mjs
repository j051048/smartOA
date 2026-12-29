// Synthetic payloads only. Never store, log, or send an attendance QR or image.
import { strict as assert } from 'node:assert'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import jsQR from 'jsqr'
import qrcode from '../../web/node_modules/qrcode-generator/dist/qrcode.js'
const require = createRequire(import.meta.url)
const runtime = join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(existsSync(runtime) ? runtime : 'playwright')
const legacy = process.argv.includes('--compare') ? require('qrcode-reader') : null
const root = fileURLToPath(new URL('../src/', import.meta.url))
const file = readFileSync(join(root, 'scan-meeting.ts'), 'utf8').replace(/\/\/ #ifdef MP-WEIXIN[\s\S]*?\/\/ #endif/g, '')
const bundle = buildSync({ stdin:{ contents:file+'\nexport { decodeImage }', loader:'ts', resolveDir:root },
  bundle:true, globalName:'meeting', write:false, format:'iife', platform:'browser' }).outputFiles[0].text

let seed = 319
const next = () => (seed = (1664525 * seed + 1013904223) >>> 0) >>> 26
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
let oldFailures = 0
const count = 96, sizes = [410, 408, 333, 512]
const browser = await chromium.launch({ channel:'msedge', headless:true })
try {
  const page = await browser.newPage()
  await page.route('**/*', route => route.abort())
  await page.addScriptTag({ content:bundle })
  for (let i = 0; i < count; i++) {
    const shape = qrcode(0, 'M')
    const id = [1, 17, 341, 95542][i%4]
    const value = 'campus-meeting:v1:'+id+':'+Array.from({length:43}, () => alphabet[next()]).join('')
    shape.addData(value,'Byte')
    shape.make()
    const data = shape.createDataURL(10,40)
    const size = sizes[i%4]
    const width = (shape.getModuleCount()+8)*10
    const pixels = new Uint8ClampedArray(width*width*4).fill(255)
    for(let y=40; y<width-40; y++)for(let x=40; x<width-40; x++){
      if(shape.isDark(Math.floor(y/10)-4,Math.floor(x/10)-4)){
        const off=(y*width+x)*4
        pixels[off]=pixels[off+1]=pixels[off+2]=0
      }
    }
    if(legacy) {
      const old = new legacy()
      let ok = false
      old.callback = (error, result) => { ok = !error && result?.result === value }
      try { old.decode({data:pixels.slice(), width, height:width}) } catch {}
      if(!ok) oldFailures++
    }
    assert.ok(jsQR(pixels,width,width)?.data === value, 'Native image '+i+' failed')
    const matched = await page.evaluate(async ({data,size,value,index}) => {
      const img = new Image()
      img.src = data
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')
      ctx.imageSmoothingEnabled = index%3===0
      ctx.drawImage(img,0,0,size,size)
      const type = index%5===0?'image/jpeg':'image/png'
      const blob = await new Promise(resolve => canvas.toBlob(resolve,type,0.88))
      const file = new File([blob],'synthetic',{type})
      return await meeting.decodeImage(file) === value
    },{data,size,value,index:i})
    assert.ok(matched, 'H5 screenshot '+i+' failed')
  }
  console.log('PASS synthetic meeting codes',count,'original matrices +',count,'browser PNG/JPEG captures at',sizes.join(','))
  if(legacy)console.log('Previous decoder failures on same originals',oldFailures,'of',count)
} finally { await browser.close() }
