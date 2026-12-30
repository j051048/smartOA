import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, lstatSync, rmSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { makePDFs, verifyPDFs, staffFixture } from './customer-demo-docs.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
export const kit = join(root,'output','标准化交付与客户演示','客户演示数据')
const book = '01-教职工导入与部门编码-全员停用.xlsx'
const docs = ['02-打印纸发票-113元.pdf','03-档案盒发票-56.50元.pdf','04-正常签收-169.50元.pdf',
  '05-少收一件-158.20元.pdf','06-采购合同.pdf','07-采购审批单.pdf','08-校务会议纪要.pdf']
const guide = '00-演示说明.md', index = 'SHA256SUMS.txt'
const manual = join(root,'contracts/customer-demo.md')
const scriptText = () => readFileSync(manual,'utf8').replaceAll('\r\n','\n')
const files = [guide,book,...docs]
const inventory = dir => files.map(name=>{
  const path = join(dir,name), stat = lstatSync(path)
  assert(stat.isFile() && stat.size>0 && stat.size<=5242880,name)
  const content = readFileSync(path)
  if (name===guide) assert.equal(content.toString().replaceAll('\r\n','\n'),scriptText(),'演示说明与源文件不一致')
  if (name===book) assert(content.subarray(0,2).toString()==='PK')
  if (docs.includes(name)) assert(content.subarray(0,5).toString()==='%PDF-')
  return createHash('sha256').update(name===guide?scriptText():content).digest('hex')+'  '+name+'\n'
}).join('')

export function checkContents(dir=kit) {
  assert(lstatSync(dir).isDirectory() && lstatSync(join(dir,index)).isFile())
  assert.deepEqual(readdirSync(dir).sort(),[...files,index].sort(),'演示目录仅允许发布清单内的文件')
  assert.equal(readFileSync(join(dir,index),'utf8').replaceAll('\r\n','\n'),inventory(dir),'演示文件摘要不符')
}

function run(bin,args) {
  execFileSync(bin,args,{cwd:root,stdio:'inherit',windowsHide:true,timeout:90000,
    env:{...process.env,PYTHONUTF8:'1',PYTHONOPTIMIZE:'0'}})
}
const win = process.platform==='win32'
const python = process.env.DEMO_PYTHON || (win?'python':'python3')
const localOCR = join(root,'.local/ocr-venv',win?'Scripts/python.exe':'bin/python')
const ocr = process.env.DEMO_OCR_PYTHON || (existsSync(localOCR)?localOCR:python)

function workbook(tmp,dir,mode) {
  const candidates = ['apps/api/target','.local/verification/school/target'].map(d=>join(root,d))
  const target = candidates.find(d=>existsSync(join(d,'campus-api.jar')) && existsSync(join(d,'classes/cn/campus/office/platform/StaffWorkbook.class')))
  assert(target,'请先在 apps/api 构建 campus-api.jar')
  const src = join(tmp,'DemoWorkbook.java')
  writeFileSync(src,staffFixture)
  const local = join(root,'.local/jdk-25.0.5.1+2/bin')
  const java = cmd => existsSync(join(local,cmd+'.exe'))?join(local,cmd+'.exe'):cmd
  const cp = [tmp,join(target,'classes'),join(tmp,'*')].join(delimiter)
  run(python,['-B','-c',`from zipfile import ZipFile
from pathlib import Path
import sys
with ZipFile(sys.argv[1]) as z:
    for name in z.namelist():
        if name.startswith('BOOT-INF/lib/') and name.endswith('.jar'):
            (Path(sys.argv[2])/Path(name).name).write_bytes(z.read(name))`,join(target,'campus-api.jar'),tmp])
  run(java('javac'),['-proc:none','-encoding','UTF-8','-cp',cp,'-d',tmp,src])
  run(java('java'),['-cp',cp,'cn.campus.office.platform.DemoWorkbook',join(dir,book),mode])
}

function main(mode) {
  assert(['--verify','--build'].includes(mode)&&process.argv.length===3,'node scripts/customer-demo.mjs --build | --verify')
  const build = mode==='--build'
  if (!build) checkContents()
  const local = join(root,'.local/verification')
  mkdirSync(local,{recursive:true})
  const tmp = mkdtempSync(join(local,'demo-kit-'))
  try {
    const dir = build?join(tmp,'kit'):kit
    if (build) {
      mkdirSync(dir)
      writeFileSync(join(dir,guide),scriptText())
      run(python,['-B','-c',makePDFs,dir,...docs])
    }
    run(ocr,['-B','-c',verifyPDFs,dir,...docs])
    workbook(tmp,dir,mode)
    if (build) {
      writeFileSync(join(dir,index),inventory(dir))
      checkContents(dir)
      mkdirSync(kit,{recursive:true})
      assert(lstatSync(kit).isDirectory())
      for (const entry of readdirSync(kit,{withFileTypes:true}))
        assert(entry.isFile() && [...files,index].includes(entry.name),'请将演示目录中的额外文件移出后再生成')
      for (const name of [...files,index]) writeFileSync(join(kit,name),readFileSync(join(dir,name)))
      checkContents()
    }
    console.log('PASS  6 名停用人员、4 个部门、重号与缺部门拦截、7 份材料原文定位与字段核验，合计 169.50 元，少收 11.30 元。')
  } finally {
    // Only the fresh private compiler directory created above is removed.
    rmSync(tmp,{force:true,recursive:true,maxRetries:3})
  }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) main(process.argv[2])
