import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'

// Verify new links and original evidence together. Keep the test bundle in memory.
export async function verifySettlement({origin,sessions},id,seal,restricted=false) {
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const r=await fetch(origin+'claims/'+id+'/archive-evidence/package',{
    headers:{Authorization:'Bearer '+(restricted?sessions.cashier:sessions.finance)},redirect:'error',signal:AbortSignal.timeout(45000)
  })
  assert.equal(r.status,200)
  const check=`import io,json,runpy,sys,zipfile
data=io.BytesIO(sys.stdin.buffer.read())
runpy.run_path("scripts/verify-archive.py")["verify"](data,sys.argv[1])
with zipfile.ZipFile(data) as z:
    a=json.loads(z.read("appendix.json"))
    s=a["purchase"] or a["travel"]
    assert s["no"].encode() in z.read("index.html")
    assert s["proof"] == (sys.argv[2]=="true")
    assert any(p.startswith("linked/") for p in z.namelist()) == s["proof"]
`
  execFileSync('python',['-B','-c',check,seal,String(!restricted)],{windowsHide:true,input:Buffer.from(await r.arrayBuffer()),stdio:['pipe','inherit','inherit']})
}
