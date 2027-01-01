import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as previews from '../src/material-previews.ts'
import { appendLine, editCell, toggleLine } from '../../shared/voucher-lines.ts'
import * as poll from '../../shared/preview-poll.ts'
import * as guidance from '../../shared/preview-advice.ts'
import * as scan from '../../shared/scan-fill.ts'
import { pageMarks } from '../src/contracts.ts'

const evidence = { field: '价税合计', value: '11.10', page: 2, line: 12, confidence: .9, box: [.1,.2,.3,.4], text: '价税合计 11.10' }
const voucher = { kind: 'invoice', totalCents: 1110, evidence: [evidence],
  lines: [{ ...evidence, name: '教学用品', quantity: '3', unitPrice: '3.70', amountCents: 1110, line: 11, evidence: '教学用品 3 x 3.70' }] }
const item = { id: 5, taskId: 31, name: 'invoice.pdf', code: 'invoice', state: 'ready', pages: 2,
  history: [], version: 0, voucher, contract: null }

test('原件定位使用原文页行与坐标，申报值修正不改变证据', () => {
  const doc = previews.original({ ...item, voucher: { ...voucher, totalCents: 1210 } })
  assert.deepEqual(pageMarks(doc,1), [])
  const rows = pageMarks(doc,2)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].evidence.text, '价税合计 11.10')
  assert.equal(rows[1].evidence.line, 11)
  assert.equal(rows[0].style.left, '10%')
  const contract = { findings: [] }
  assert.equal(previews.original({ ...item, contract, voucher:null }).analysis,contract)
})

test('预审原文按所选列和等号标红，不用数量倒推缺失单价', () => {
  const row=thresholdBasis=>previews.original(item,{thresholdCents:1110,thresholdBasis}).analysis.findings[1]
  assert.equal(row('unit_price').level,'low')
  assert.equal(row('line_amount').level,'high')
  assert.match(row('line_amount').title,/行合计预警/)
})

test('金额按元输入、按分保存，只提交有变化的字段，区分头部和明细', () => {
  const fields = previews.editFields(voucher)
  const row = name => fields.find(r => r.id === name)
  assert.equal(row('totalCents').text, '11.10')
  assert.deepEqual(previews.correction(2, '仅核对说明', fields).changes, [])
  row('totalCents').text = '1.15'
  row('name-0').text = '纸张'
  row('unitPrice-0').text = '0.3821'
  row('amountCents-0').text = '0'
  assert.deepEqual(previews.correction(2, ' 更正误识别 ', fields), { version: 2, reason: '更正误识别', changes: [
    {field:'totalCents',lineIndex:null,value:'115'}, {field:'name',lineIndex:0,value:'纸张'},
    {field:'unitPrice',lineIndex:0,value:'0.3821'}, {field:'amountCents',lineIndex:0,value:'0'}] })
  assert.equal(voucher.totalCents, 1110)
  row('totalCents').text = '0.115'
  assert.throws(() => previews.correction(2, '核对', fields), /两位/)
  assert.throws(() => previews.correction(2, ' ', fields), /填写/)
  assert.deepEqual(previews.editFields(null), [])
  const receipt = previews.editFields({ ...voucher, kind:'receipt' })
  assert.ok(receipt.every(r => !['invoiceCode','taxCents','taxRate','buyer','seller','netCents'].includes(r.field)))
})

function panel(api){
  const props = vue.reactive({ files: [{ id: 5, code:'invoice' }], amountCents:0, active:true,
    scanForm: { title:'原题', amount:'', description:'已有手填事由' } })
  const script=readFileSync(new URL('../src/components/MaterialPreviews.vue',import.meta.url),'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(script + '\nexport { report, refresh, cancel, toggle, selected, view, stale, failure, edit, save, cancelEdit, fields, reason, applyScan, pick, picks, confirmed, plan, conflict, scanHint, scanView, locate, shown, digital, modified, choices, summaries, openAdvice, advice }', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  const app = { props, patches:[] }
  const modules = { vue:{...vue,onUnmounted(f){app.cleanup=f}},'@/material-previews': previews,
    '../../../shared/scan-fill':scan, '../../../shared/preview-poll':poll, '../../../shared/preview-advice':guidance,
    '@/api':{ ...api, errorText:e=>e.message } }
  runInNewContext(outputText, {
    defineExpose(methods) { Object.assign(app, methods) },
    exports:app, require:name=>modules[name], defineProps:()=>props, defineEmits:()=>(event,payload)=>{
      if(event==='scan') app.patches.push(payload)
    },
    setTimeout(fn,ms){app.timer=fn;app.delay=ms},clearTimeout(){app.timer=undefined},
  })
  return app
}
const report = i => ({ items:[i], issues:[] })

test('补正定位仅匹配同件同页同一行，找不到行则打开指定页，换件后禁用旧标注', async () => {
  const app = panel({previewMaterials: () => report(item)})
  await app.timer()
  assert.equal(app.locateCorrection(5,2,12), true)
  assert.equal(app.scanView.value.initial.line, 12)
  assert.equal(app.scanView.value.initial.page, 2)
  assert.ok(app.scanView.value.initial.code)
  assert.equal(app.locateCorrection(5,1,12), true)
  assert.deepEqual(app.scanView.value.initial, {page:1})
  assert.equal(app.locateCorrection(5,3,12), false)
  assert.equal(app.locateCorrection(7,2,12), false)
  app.props.files = [{id:7, code:'invoice'}]
  assert.equal(app.locateCorrection(5,2,12), false)
  app.cleanup()
})

test('预审删除、补行和重算复用财务协议，改动需依据，补录行不能定位',async()=>{
  const records=[]
  const app=panel({previewMaterials:()=>report(item), correctMaterial:(_,body)=>records.push(body)})
  await app.timer()
  app.edit(item)
  app.fields.value=toggleLine(app.fields.value,0)
  assert.equal(app.modified.value,true)
  app.fields.value=appendLine(app.fields.value,true)
  for(const [key,text] of Object.entries({name:'办公耗材',quantity:'3',unitPrice:'0.335',taxRate:'5'})){
    const f=app.fields.value.find(f=>f.id===key+'-1')
    app.fields.value=editCell(app.fields.value,f,text)
  }
  await app.save()
  assert.equal(records.length,0)
  app.reason.value='对照原件补录'
  await app.save()
  assert.deepEqual(records[0].changes,[
    {field:'deleteLine',lineIndex:0,value:null}, {field:'addLine',lineIndex:1,value:'办公耗材'},
    {field:'quantity',lineIndex:1,value:'3'}, {field:'unitPrice',lineIndex:1,value:'0.335'},
    {field:'amountCents',lineIndex:1,value:'101'}, {field:'taxRate',lineIndex:1,value:'5'},
    {field:'taxCents',lineIndex:1,value:'5'},
  ])
  const manual={...voucher.lines[0],page:0,line:0,box:[],confidence:0,evidence:'人工补录（无原文定位）'}
  const original=previews.original({...item,voucher:{...voucher,lines:[manual,...voucher.lines]}})
  assert.deepEqual(original.analysis.findings.map(m=>m.code),['0','2'])
  assert.equal(pageMarks(original,0).length,0)
  app.cleanup()
})

test('数电票只显示号码，核对无误可直接留痕，改动仍须填写依据，传统票保留代码', async () => {
  const number = '12345678123456789012'
  const invoice = { ...item, voucher: { ...voucher, number, invoiceCode: number } }
  const records = []
  const app = panel({ previewMaterials: () => report(invoice), correctMaterial: (_, body) => records.push(body) })
  await app.timer()
  app.edit(invoice)
  assert.equal(app.digital.value, true)
  assert.ok(!app.shown.value.some(f => f.field === 'invoiceCode'))
  assert.equal(app.shown.value.find(f => f.field === 'number').label, '发票号码')
  await app.save()
  assert.equal(records[0].changes.length, 0)
  assert.match(records[0].reason, /无误/)
  app.edit({ ...item, voucher: { ...voucher, number: '12345678', invoiceCode: '123456789012' } })
  assert.equal(app.digital.value, false)
  assert.ok(app.shown.value.some(f => f.field === 'invoiceCode'))
  app.shown.value.find(f => f.id === 'unitPrice-0').text = '1.1234567890123456'
  assert.equal(app.modified.value, true)
  await app.save()
  assert.equal(records.length, 1)
  app.reason.value = '按原件修正单价'
  await app.save()
  assert.equal(records[1].changes[0].value, '1.1234567890123456')
  app.cleanup()
})

const scanned = { ...item, scan: [
  { field:'amountCents', value:'1110', page:2, text:evidence.text },
  { field:'title', value:'发票标题', page:2, text:'教学用品 3 x 3.70' },
  { field:'description', value:'教学用品采购', page:2, text:'教学用品 3 x 3.70' },
] }

test('合并前跨端校验版本，金额相同也需重新核对，已有事由不被替换', async () => {
  const first = { ...scanned, voucher:{...voucher,number:'26880000000012345678'} }
  const second = { ...scanned, id:7, taskId:32, voucher:{...voucher,number:'26880000000112345678'} }
  let version = 0
  const app = panel({previewMaterials:()=>({items:[first,{...second,version}],invoiceTotalCents:2220,issues:[]})})
  app.props.files.push({id:7, code:'invoice'})
  await app.timer()
  assert.notEqual(app.plan.value.batch.tickets[0].caption.slice(4),app.plan.value.batch.tickets[1].caption.slice(4))
  version++
  await app.applyScan(true)
  assert.equal(app.patches.length,0)
  assert.match(app.scanHint.value,/重新核对/)
  await app.applyScan(true)
  assert.deepEqual(app.patches,[{amount:'22.20'}])
  app.cleanup()
})

test('相同字段不重复展示，低置信度在原文详情保留，金额预警直接可见', async () => {
  const issues = ['low_confidence', 'incomplete_row', 'missing_rows', 'high_price'].map(code => ({
    attachmentId: 5, code, message: code, level: code === 'high_price' ? 'warning' : 'manual_review',
  }))
  const app = panel({ previewMaterials: () => ({ items: [scanned], issues }) })
  app.props.scanForm = { title: '发票标题', amount: '11.1', description: '教学用品采购' }
  await app.timer()
  assert.equal(app.choices.value.length, 0)
  assert.equal(app.summaries.value[0].brief.length, 1)
  assert.equal(app.summaries.value[0].brief[0].code, 'high_price')
  assert.equal(app.summaries.value[0].issues.length, 4)
  app.cleanup()
})
const contract = { ...item, id:6, name:'合同.pdf', taskId:41, code:'contract', voucher:null,
  contract:{ findings:[], partyA:'示范学校', partyB:'教学用品中心' }, scan:[
    { field:'project', value:'校园采购', page:1, text:'项目名称 校园采购' },
    { field:'partyA', value:'示范学校', page:1, text:'甲方 示范学校' },
    { field:'partyB', value:'教学用品中心', page:2, text:'乙方 教学用品中心' },
  ] }

test('核对原件后仅带入选中项，定位使用原页与原行，改变选择撤销确认', async () => {
  let queries=0
  const app=panel({previewMaterials:()=>{queries++;return {items:[scanned,contract],issues:[]}}})
  app.props.files.push({id:6,code:'contract'})
  await app.timer()
  const source = field => app.plan.value.rows.find(row=>row.field===field).sources[0]
  app.locate(source('amountCents'))
  assert.equal(app.scanView.value.initial.line,12)
  app.locate(source('partyB'))
  assert.equal(app.scanView.value.initial.page,2)
  assert.equal(app.scanView.value.taskId,41)
  app.pick('5-amountCents')
  await app.applyScan()
  assert.equal(queries,1)
  app.confirmed.value=true
  app.pick('6-partyB')
  assert.equal(app.confirmed.value,false)
  app.pick('6-project')
  app.pick('5-title')
  assert.ok(app.conflict.value)
  app.confirmed.value=true
  await app.applyScan()
  assert.equal(app.patches.length,0)
  app.pick('5-title')
  app.confirmed.value=true
  await app.applyScan()
  assert.equal(queries,2)
  assert.deepEqual(app.patches,[{amount:'11.10',title:'校园采购',description:'已有手填事由\n乙方：教学用品中心'}])
  assert.equal(app.picks.value.length,0)
  app.cleanup()
})

test('确认时发现跨端核对更新、手填内容变化或换件，旧建议不能带入', async () => {
  let next=()=>report(scanned)
  const app=panel({previewMaterials:()=>next()})
  await app.timer()
  const select=()=>{app.pick('5-title');app.confirmed.value=true}
  select()
  const newer=report({...scanned,version:1})
  next=()=>newer
  await app.applyScan()
  assert.equal(app.picks.value.length,0)
  assert.match(app.scanHint.value,/重新勾选/)
  let finish
  next=()=>new Promise(resolve=>{finish=resolve})
  select()
  const editing=app.applyScan()
  app.props.scanForm.title='刚刚手填'
  finish(newer)
  await editing
  assert.equal(app.confirmed.value,false)
  select()
  const replacing=app.applyScan()
  app.props.files=[{id:7,code:'invoice'}]
  finish(newer)
  await replacing
  assert.equal(app.patches.length,0)
  assert.equal(app.plan.value.rows.length,0)
  app.cleanup()
})

test('维修锁定金额仍能采纳其他建议，页面隐藏或刷新失败清除勾选', async () => {
  let online=true
  const app=panel({previewMaterials:()=>{if(!online)throw Error('离线');return report(scanned)}})
  app.props.scanForm.repairId=35
  await app.timer()
  app.pick('5-amountCents')
  assert.equal(app.picks.value.length,0)
  app.pick('5-title')
  app.confirmed.value=true
  await app.applyScan()
  assert.deepEqual(app.patches,[{title:'发票标题'}])
  app.pick('5-title')
  app.props.active=false
  assert.equal(app.picks.value.length,0)
  app.props.active=true
  await app.refresh()
  app.pick('5-title')
  app.confirmed.value=true
  online=false
  await app.applyScan()
  assert.match(app.failure.value,/离线/)
  assert.equal(app.patches.length,1)
  assert.equal(app.picks.value.length,0)
  app.cleanup()
})

test('页面自动发起预审、轮询，换件后清空定位，拒绝迟到旧响应和错分类响应', async () => {
  let finish
  const calls=[]
  const app=panel({request(path){
    assert.equal(path, '/material-previews?ids=31')
    return report(item)
  },previewMaterials(input){
    calls.push(input)
    if(calls.length===1)return report({...item,state:'running'})
    if(calls.length===2)return report(item)
    if(calls.length===3)return new Promise(r=>{finish=r})
    if(calls.length===4)return report({...item,id:6, taskId:32})
    return report({...item,id:6, taskId:33, code:'receipt'})
  }})
  await app.timer()
  assert.equal(app.delay,2000)
  await app.timer()
  assert.equal(app.timer,undefined)
  app.toggle(5)
  app.view.value={page:2}
  const late=app.refresh()
  app.props.files=[{id:6,code:'receipt'}]
  assert.equal(app.report.value,undefined)
  assert.equal(app.view.value,undefined)
  await app.timer()
  assert.match(app.failure.value,/不一致/)
  app.props.amountCents=5010
  await app.timer()
  assert.equal(calls.at(-1).amountCents,5010)
  finish(report(item))
  await late
  assert.equal(app.report.value.items[0].taskId,33)
  app.props.active=false
  await vue.nextTick()
  app.props.files=[{id:8}]
  assert.equal(app.timer,undefined)
  app.cleanup()
})

test('跨端修正冲突不丢输入，取消编辑后刷新到最新版本', async () => {
  let version=0
  const app=panel({previewMaterials:()=>report({...item, version}),
    correctMaterial(task,payload){assert.equal(task,31);assert.equal(payload.version,0);throw {status:409}}})
  await app.timer()
  app.toggle(5)
  app.edit(app.selected.value)
  app.reason.value='按票面核对'
  app.fields.value[0].text='3.17'
  version++
  await app.save()
  assert.equal(app.stale.value,true)
  assert.equal(app.fields.value[0].text,'3.17')
  app.cancelEdit()
  await vue.nextTick()
  assert.equal(app.selected.value.version,1)
  app.cleanup()
})

test('小程序等待期间轮询不重发整单，隐藏页面中止请求，忽略迟到结果',async () => {
  let posts=0, reads=0, finish, aborted=false
  const pending = report({...item,state:'running'})
  const app=panel({
    previewMaterials(){ posts++; return pending },
    request(path, body, auth, landing, register) {
      assert.equal(path, '/material-previews?ids=31')
      assert.equal(body, undefined)
      if (++reads===1) return pending
      register(()=>{aborted=true})
      return new Promise(resolve=>{finish=resolve})
    }
  })
  await app.timer()
  await app.timer()
  assert.equal(posts,1)
  assert.equal(app.delay,4000)
  const late=app.timer()
  app.props.active=false
  await vue.nextTick()
  assert.equal(aborted,true)
  finish(report(item))
  await late
  assert.equal(posts,1)
  assert.equal(app.timer,undefined)
  app.cleanup()
})

test('优先核对打开当前原件的合计行，换件后撤销旧入口及原文，不自动写表', async () => {
  const app=panel({previewMaterials:()=>({items:[item],issues:[
    {code:'low_confidence',attachmentId:5,page:1},
    {code:'tax_sum_mismatch',attachmentId:5,page:null},
  ]})})
  app.props.scanForm=undefined
  await app.timer()
  assert.equal(app.advice.value.code,'tax_sum_mismatch')
  app.openAdvice(6)
  assert.equal(app.scanView.value,undefined)
  app.openAdvice(5)
  assert.equal(app.scanView.value.taskId,31)
  assert.equal(app.scanView.value.initial.page,2)
  assert.equal(app.scanView.value.initial.line,12)
  app.props.files=[{ id:6, code:'invoice' }]
  app.openAdvice(5)
  assert.equal(app.advice.value,undefined)
  assert.equal(app.scanView.value,undefined)
  assert.deepEqual(app.patches,[])
  app.cleanup()
})
