import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {infer,validateEvidence} from './company-inference.mjs'

const config={baseUrl:'https://models.test/v1/',key:'fixture-transient',model:'campus/test'}
const task='INVOICE',request={task,facts:{AMOUNT:'CONFLICT'},signals:{AMOUNT:['duplicate_invoice']}}
const valid={AMOUNT:'VERIFY_AMOUNT'},content=JSON.stringify({advice:valid})
const usage={prompt_tokens:47,completion_tokens:11,total_tokens:58}
function reply(text=content,reason='stop'){
  return {choices:[{finish_reason:reason,message:{role:'assistant',content:text}}],usage}
}
const json=r=>new Response(typeof r==='string'?r:JSON.stringify(r),{headers:{'Content-Type':'application/json; charset=utf-8'}})
const one=r=>infer(config,request,{fetchImpl:()=>json(r)})

test('保留可复算的上游缓存用量，未命中、全命中与无拆分分开记录',async()=>{
  for(const hit of [0,19,47]){
    const split={prompt_cache_hit_tokens:hit,prompt_cache_miss_tokens:47-hit}
    const details={prompt_tokens_details:{cached_tokens:hit}}
    for(const metadata of [split,details,{...split,...details}]){
      const data={usage:{...usage,...metadata}}
      assert.deepEqual(await one({...reply(),...data}),{advice:valid,inputTokens:47,outputTokens:11,
        cacheHitTokens:hit,cacheMissTokens:47-hit})
      await assert.rejects(one({...reply('{}'),...data}),e=>e.code==='INVALID_ADVICE'&&
        e.cacheHitTokens===hit&&e.cacheMissTokens===47-hit)
    }
  }
})

test('缺失或矛盾的缓存拆分不冒充零命中，不改变独立核实的学校总用量',async()=>{
  const split={prompt_cache_hit_tokens:12,prompt_cache_miss_tokens:35}
  for(const metadata of [{},{prompt_cache_hit_tokens:12},{prompt_cache_miss_tokens:35},
    {...split,prompt_cache_hit_tokens:'12'},{...split,prompt_cache_miss_tokens:36},
    {...split,prompt_tokens_details:{cached_tokens:0}},{prompt_tokens_details:{cached_tokens:48}},
    {prompt_tokens_details:{cached_tokens:null}}])
    assert.deepEqual(await one({...reply(),usage:{...usage,...metadata}}),{advice:valid,inputTokens:47,outputTokens:11})
  const raw=JSON.stringify({...reply(),usage:{...usage,...split}})
  for(const v of ['12.0','12,"prompt_cache_hit_tokens":12'])
    await assert.rejects(one(raw.replace('"prompt_cache_hit_tokens":12','"prompt_cache_hit_tokens":'+v)),
      {code:'INVALID_RESPONSE'})
})

test('DeepSeek 官方端点只请求非思考 JSON，其他兼容端点仍禁用存储',async()=>{
  for(const host of ['api.deepseek.com','api.deepseek.com.example.org']){
    const body=await infer({...config,baseUrl:'https://'+host,model:'deepseek-flash'},request,{fetchImpl:(url,opts)=>{
      assert.equal(url,'https://'+host+'/chat/completions')
      const payload=JSON.parse(opts.body)
      const official=host==='api.deepseek.com'
      assert.deepEqual(payload.thinking,official?{type:'disabled'}:undefined)
      assert.equal(payload.store,official?undefined:false)
      assert.equal(payload.max_tokens,512)
      assert.equal(payload.response_format.type,'json_object')
      return json(reply())
    }})
    assert.deepEqual(body.advice,valid)
  }
})

test('公司只接收校园枚举证据，严格限定连接，不转发学校元数据、任意字段或候选动作',async()=>{
  let calls=0
  const fetchImpl=async(url,opts)=>{
    calls++
    assert.equal(url,'https://models.test/v1/chat/completions')
    assert.equal(opts.method,'POST')
    assert.equal(opts.redirect,'error')
    assert.equal(opts.headers.Authorization,'Bearer '+config.key)
    const payload=JSON.parse(opts.body)
    assert.equal(payload.model,config.model)
    assert.equal(payload.max_tokens,512)
    assert.equal(payload.store,false)
    assert.equal(payload.stream,false)
    assert.equal(payload.response_format.type,'json_object')
    assert.deepEqual(payload.messages.map(m=>m.role),['system','user'])
    assert.deepEqual(JSON.parse(payload.messages[1].content),{...request,candidates:{
      AMOUNT:['CONFIRM','COMPARE_ORIGINAL','REQUEST_SUPPLEMENT','REQUEST_REVIEW','VERIFY_AMOUNT','CHECK_DUPLICATE','CHECK_BUDGET']}})
    return json(reply())
  }
  for(const injection of [{task:'REJECT'}, {raw:'private'}, {candidates:{}}, {facts:{PAYEE:'HIGH_RISK'}},
    {facts:{AMOUNT:'unknown'}},{facts:{}},{signals:{LIABILITY:[]}}, {signals:{AMOUNT:['private_information']}},
    {signals:{AMOUNT:Array(9).fill('repair')}}, {signals:[]}, {signals:JSON.parse('{"__proto__":[]}')}])
    await assert.rejects(infer(config,{...request,...injection},{fetchImpl}),{code:'INVALID_INPUT'})
  for(const baseUrl of ['http://models.test','https://user@models.test','https://models.test?foo=x','https://models.test/#frag',
    'https://models.test:0','https://models.test:90000','https://models.test/a/../b','https://models.test/chat/completions/'])
    await assert.rejects(infer({...config,baseUrl},request,{fetchImpl}),{code:'INVALID_CONFIG'})
  assert.deepEqual(await infer(config,request,{fetchImpl}),{advice:valid,inputTokens:47,outputTokens:11})
  assert.equal(calls,1)
})

test('五项任务、证据代码、操作白名单与学校 Java 接口对齐',async()=>{
  const java=name=>readFileSync(new URL('../apps/api/src/main/java/cn/campus/office/ai/'+name+'.java',import.meta.url),'utf8')
  const source=java('CampusAiProvider')
  const names=name=>source.match(new RegExp('enum '+name+'\\s*\\{([^}]+)'))[1].trim().split(/,\s*/)
  const facts=Object.fromEntries(names('Field').map(f=>[f,'MISSING']))
  for(const task of names('Task'))for(const value of names('Fact'))
    assert.equal(validateEvidence({task,facts:{AMOUNT:value},signals:{}}).task,task)
  const codes=java('OpenAiCampusProvider').match(/CODES\s*=\s*Set\.of\("""([\s\S]+?)"""/)[1].trim().split(/\s+/)
  for(const c of codes)validateEvidence({task,facts,signals:{AMOUNT:[c]}})
  const signals={INVOICE:['duplicate_invoice','recognition_failed'],CONTRACT:['negated'],AMOUNT:['low_confidence'],DATE:['missing_evidence']}
  let options
  const fetchImpl=async(_,args)=>{
    options=JSON.parse(JSON.parse(args.body).messages[1].content).candidates
    return json(reply(JSON.stringify({advice:Object.fromEntries(Object.keys(facts).map(k=>[k,'REQUEST_REVIEW']))})))
  }
  await infer(config,{task,facts,signals},{fetchImpl})
  for(const field of ['AMOUNT','CONTRACT','DATE'])assert.deepEqual(options[field],['COMPARE_ORIGINAL','REQUEST_REVIEW'])
  assert.ok(!options.RECEIPT.includes('CHECK_DUPLICATE')&&!options.MATERIAL.includes('REPLACE_SCAN'))
  assert.ok(options.INVOICE.includes('ADD_INVOICE'))
  await infer(config,{task,facts,signals:{INVOICE:signals.INVOICE}},{fetchImpl})
  assert.deepEqual([...new Set(Object.values(options).flat())].sort(),names('Advice').sort())
})

test('存在可核实用量的无效答复只保留成本信息，不返回原文或工具调用',async()=>{
  const withTools=reply()
  withTools.choices[0].message.tool_calls=[]
  for(const item of [withTools,reply(content,'length'),reply(content,'content_filter'),
    reply('raw private words'),reply('{}'),reply('{"advice":{"AMOUNT":"VERIFY_AMOUNT"},"raw":true}'),
    reply('{"advice":{"AMOUNT":"VERIFY_AMOUNT","AM\\u004fUNT":"CONFIRM"}}'),
    reply('{"advice":{"AMOUNT":"ADD_CONTRACT"}}'),reply('{"advice":{"AMOUNT":"CONFIRM","DATE":"CONFIRM"}}')]){
    await assert.rejects(one(item),e=>e.code==='INVALID_ADVICE'&&e.inputTokens===47&&e.outputTokens===11&&
      !JSON.stringify(e).includes('private'))
  }
})
test('用量缺失、冲突、重复、非整数和多结果响应均不推算成本',async()=>{
  const malformed=[{}, {...reply(),error:{}},{...reply(),choices:[]}, {...reply(),choices:[...reply().choices,...reply().choices]},
    JSON.stringify(reply()).replace('"prompt_tokens":47','"prompt_tokens":4,"prompt_tokens":47'),
    JSON.stringify(reply()).replace('"prompt_tokens":47','"prompt_tokens":47.0'),
    '{"nested":'+'['.repeat(30)+']'.repeat(30)+'}']
  for(const bad of [null,{}, {...usage,prompt_tokens:'47'},{...usage,total_tokens:59},{...usage,completion_tokens:0},
    {prompt_tokens:16385,completion_tokens:1},{prompt_tokens:1,completion_tokens:513}])malformed.push({...reply(),usage:bad})
  for(const value of malformed)await assert.rejects(one(value),e=>e.code==='INVALID_RESPONSE'&&!Object.hasOwn(e,'inputTokens'))
})
test('HTTP 限时、限长、响应类型、重定向及上游报错均安全失败且无重试',async()=>{
  for(const [fetchImpl,code] of [[()=>new Response('',{status:429}),'THROTTLED'],
    [()=>new Response('',{status:302}),'UNAVAILABLE'],
    [()=>new Response('raw text'),'INVALID_RESPONSE'],
    [()=>new Response('x',{headers:{'content-type':'application/json','content-encoding':'gzip'}}),'INVALID_RESPONSE'],
    [()=>json(' '.repeat(65536)+JSON.stringify(reply())),'INVALID_RESPONSE'],
    [()=>{throw Error('fixture-transient private raw data')},'UNAVAILABLE'],
    [()=>new Promise(()=>{}),'TIMEOUT'],
    [()=>new Response(new ReadableStream(),{headers:{'content-type':'application/json'}}),'TIMEOUT']]){
    let n=0
    await assert.rejects(infer(config,request,{timeoutMs:25,fetchImpl:()=>{n++;return fetchImpl()}}),
      e=>e.code===code&&e.message===code&&e.cause===undefined)
    assert.equal(n,1)
  }
})
