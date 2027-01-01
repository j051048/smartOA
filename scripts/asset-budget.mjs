// Run after the Web production build. Measures decoded file sizes, not network traffic.
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const root=fileURLToPath(new URL('../apps/web/dist/',import.meta.url))
const content=file=>readFileSync(root+file,'utf8')
const shell=JSON.parse(content('sw.js').match(/const PRECACHE = (\[[\s\S]*?\]);/)[1])
const initial=[...content('index.html').matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(m=>m[1])
const sum=items=>items.reduce((n,url)=>n+statSync(root+url).size,0)
assert.ok(initial.some(url=>url.endsWith('.js')))
for(const url of [...initial,'/index.html','/manifest.webmanifest'])assert.ok(shell.includes(url),'Offline shell missing '+url)
assert.ok(shell.every(url=>!url.startsWith('/api')&&!url.includes('?')&&!url.includes('..')))
const metrics={entry:sum(initial),installed:sum(shell),files:shell.length}
console.log(JSON.stringify(metrics))
assert.ok(metrics.entry<=360000 && metrics.installed<=600000 && metrics.files<=22,'Web entry / PWA cache over project budget')
