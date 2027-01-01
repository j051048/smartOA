// Production Service Worker in a real browser. Only a loopback static server and a synthetic status API.
import assert from 'node:assert/strict'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { extname, join, resolve, sep } from 'node:path'
import './asset-budget.mjs'

const root=resolve(fileURLToPath(new URL('../apps/web/dist/',import.meta.url)))
const runtime=join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png'}
let update=false
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://127.0.0.1').pathname
  if(path==='/api/v1/status')return res.writeHead(200,{'content-type':'application/json'}).end('{"mode":"school"}')
  const file=resolve(root,path==='/'?'index.html':path.slice(1))
  if(!file.startsWith(root+sep)||!mime[extname(file)]||!existsSync(file)||!statSync(file).isFile())
    return res.writeHead(404).end()
  let data=readFileSync(file)
  if(path==='/sw.js' && update)data=Buffer.from(data.toString().replace('const CACHE_NAME = "','const CACHE_NAME = "campus-office-pwa-rehearsal-'))
  res.writeHead(200,{'content-type':mime[extname(file)],'cache-control':'no-cache'}).end(data)
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
let browser
try{
  const origin='http://127.0.0.1:'+server.address().port
  browser=await chromium.launch(process.platform==='win32'?{channel:'msedge',headless:true}:{headless:true})
  const ctx=await browser.newContext()
  const page=await ctx.newPage()
  page.setDefaultTimeout(10000)
  await page.goto(origin)
  await page.waitForSelector('.login-form')
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller)
  const installed=await page.evaluate(async()=>{
    await fetch('/api/v1/status')
    const names=await caches.keys()
    return (await (await caches.open(names[0])).keys()).map(r=>new URL(r.url).pathname)
  })
  assert.ok(installed.length<=22 && !installed.some(s=>s.startsWith('/api') || s.includes('Workspace-')))
  await ctx.setOffline(true)
  await page.reload()
  await page.waitForSelector('.login-form')
  assert.equal(await page.evaluate(()=>fetch('/api/v1/status').then(()=>true,()=>false)),false)
  await ctx.setOffline(false)
  update=true
  await page.evaluate(async()=>{ const r=await navigator.serviceWorker.ready; await r.update() })
  await page.waitForFunction(async()=>!!(await navigator.serviceWorker.ready).waiting)
  assert.equal(await page.evaluate(async()=>(await caches.keys()).length),2)
  await page.close()
  const next=await ctx.newPage()
  await next.goto(origin)
  await next.waitForSelector('.login-form')
  await next.waitForFunction(async()=>{const names=await caches.keys();return names.length===1&&names[0].includes('rehearsal-')},null,{timeout:10000})
  console.log('PASS first install, offline login shell, uncached API, deferred update and old cache cleanup')
} finally {
  await browser?.close()
  server.closeAllConnections()
  server.close()
}
