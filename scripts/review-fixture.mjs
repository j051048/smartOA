// The green-light case needs fully comparable historical invoices. Keep previous OCR
// fixtures intact so their real history_incomplete warnings cannot pollute this scenario.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

export function reviewFixture(){
  const engine=createHash('sha256')
  for(const file of ['paddle_ocr/model_manifest.json','paddle_ocr/engine.py',
    process.platform==='win32'?'risk/requirements-ocr-win.lock':'paddle_ocr/requirements.lock',
    'risk/recognize.py','risk/finance_fields.py','risk/finance_worker.py']){
    engine.update(createHash('sha256').update(readFileSync(new URL('../services/'+file,import.meta.url))).digest())
  }
  return 'review/ocr-'+engine.digest('hex').slice(0,16)
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)console.log(reviewFixture())
