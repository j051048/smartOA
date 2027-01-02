import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

test('isolated Windows fixture lifecycle, safety guards and disk thresholds', {timeout:120000}, t=>{
  const script=fileURLToPath(new URL('./test-lifecycle.test.ps1',import.meta.url))
  const r=spawnSync('pwsh',['-NoProfile','-NonInteractive','-File',script],
    {timeout:110000,encoding:'utf8',windowsHide:true})
  if(r.error?.code==='ENOENT' && process.platform!=='win32') return t.skip('PowerShell 7 unavailable')
  assert.ifError(r.error)
  assert.equal(r.status,0,r.stdout+r.stderr)
  assert.match(r.stdout,/PASS managed lifecycle/)
})
