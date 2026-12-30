import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as requests from '../../shared/correction-items.ts'
import * as replies from '../../shared/correction-replies.ts'
import * as mobile from '../../miniapp/src/correction-items.ts'
import * as phoneNote from '../../miniapp/src/correction-replies.ts'

const files = [{id:22,name:'采购发票.pdf',label:'发票'},{id:24,name:'合同.pdf',label:'合同'}]
const claim = {id:3,state:'in_review',revision:2,attachments:files,records:[]}
const evidence = {page:2,line:9,field:'购买方',box:[.3,.2,.4,.3]}
const finance = {documents:[{id:22,state:'ready',lines:[],evidence:[evidence]}]}
const contracts = {documents:[{id:24,state:'ready',analysis:{findings:[{title:'质保',evidence:[evidence]}]}}]}

// Exercise the actual script setup with the same Vue reactivity as the draft editor tests.
function setup(name, exposed, props) {
  const source = readFileSync(new URL('../src/'+name+'.vue',import.meta.url),'utf8').split('<script setup lang="ts">')[1].split('</script>')[0]
  const {outputText} = ts.transpileModule(source+'\nexport { '+exposed+' }',{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  })
  const state = {props:vue.reactive(props)}
  const modules={vue,'../../shared/correction-items':requests,'../../shared/correction-replies':replies}
  runInNewContext(outputText, {exports:state,defineProps:()=>state.props,require:k=>modules[k],
    defineEmits:()=>((event,input)=>{
      if(event==='answer')state.props.note=input
      if(event==='change')state.last=input
    })})
  return state
}
function compose() {
  return setup('ReturnComposer','edit, save, choose, content, selected, points, changed, items, editing, length',
    {claim,finance,contracts,opinion:'',disabled:false})
}
function reply(opinion,note='') {
  const previous={...claim,state:'rejected',records:[{revision:2,decision:'rejected',opinion}]}
  return setup('CorrectionReplies','toggle, write, progress, split, error, editor',
    {previous,reason:opinion,note,files,disabled:false})
}

test('Web 组合意见可被手机正确还原。编辑时禁办，保存后只允许退回，删除最后一项解除限制',()=>{
  const c=compose()
  c.edit(0)
  assert.equal(c.last.editing,true)
  c.selected.value=1
  c.choose({target:{value:'0'}})
  c.content.value='核对购买方'
  c.save()
  c.props.opinion='请保留原件。'
  assert.equal(c.last.editing,false)
  assert.equal(c.last.active,true)
  const prior={...claim,state:'rejected',records:[{revision:2,decision:'rejected',opinion:c.last.text}]}
  assert.equal(mobile.correctionItems(prior)[0].attachmentId,22)
  assert.equal(mobile.correctionItems(prior)[0].line,9)
  c.edit(1)
  c.selected.value=2
  c.choose({target:{value:'0'}})
  c.content.value='补充质保期'
  c.save()
  assert.match(c.last.text,/【补正2·材料2·第2页·第9行】补充质保期/)
  c.items.value.splice(0,1)
  assert.match(c.last.text,/【补正1·材料2/)
  c.items.value.splice(0,1)
  assert.equal(c.last.active,false)
  assert.equal(c.last.text,'请保留原件。')
})

test('财务核对版本变化或超长时不保存失效定位',()=>{
  const c=compose()
  c.edit(0)
  c.selected.value=1
  c.choose({target:{value:'0'}})
  c.content.value='核对发票'
  c.props.finance={documents:[]}
  assert.equal(c.changed.value,true)
  c.save()
  assert.equal(c.last.active,false)
  c.choose({target:{value:'-1'}})
  c.props.opinion='字'.repeat(499)
  assert.ok(c.length.value>500)
  c.save()
  assert.equal(c.last.editing,true)
  c.props.opinion=''
  c.save()
  assert.equal(c.last.text,'【补正1·材料1】核对发票')
})

test('手机补正要求在 Web 逐项回复，换件后只指向上版原件，原草稿补充说明保留',async()=>{
  const opinion=mobile.returnOpinion([{file:1,position:evidence,text:'发票抬头'},{file:2,text:'质保'}],'')
  const initial=phoneNote.updateAnswer('其他说明',1,'已核实')
  const r=reply(opinion,initial)
  assert.equal(r.progress.value.answered,1)
  r.toggle(2,'')
  r.write({target:{value:'已补充'}})
  await vue.nextTick()
  assert.equal(r.progress.value.answered,2)
  assert.equal(phoneNote.correctionAnswer(r.props.note,2),'已补充')
  assert.ok(r.props.note.startsWith(initial))
  r.props.files=[files[1],{...files[0],id:88}]
  assert.equal(r.progress.value.rows[0].kept,false)
  assert.equal(r.progress.value.rows[0].original.id,22)
  r.props.note='重新载入'
  await vue.nextTick()
  assert.equal(r.editor.value,0)
})

test('旧意见按需拆分，超长回复不覆盖云草稿',()=>{
  const r=reply('补签；说明用途','手填内容')
  assert.equal(r.progress.value.rows.length,0)
  r.split.value=true
  assert.equal(r.progress.value.rows.length,2)
  r.toggle(1,'')
  r.write({target:{value:'字'.repeat(1000)}})
  assert.match(r.error.value,/1000/)
  assert.equal(r.props.note,'手填内容')
})
