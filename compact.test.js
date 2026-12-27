import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Context, Service } from '@deepseek-ai/cordis'
import { LlmRuntime, LlmAdapter } from '@deepseek-ai/dsh-llm'
import AttachmentStore from '@deepseek-ai/dsh-attachment'
import Tools from '@deepseek-ai/dsh-tools'
import * as plugin from './index.js'
import {classify} from './compact.js'
const llmVersion = JSON.parse(readFileSync(new URL('./node_modules/@deepseek-ai/dsh-llm/package.json', import.meta.url), 'utf8')).version
const [llmMajor, llmMinor] = llmVersion.split('-')[0].split('.').map(Number)
// 0.4 系列（含 alpha.1）的 adapterStream 会再次拟合输出上限；0.3 系列原样透传。
const fitsOutputCap = llmMajor > 0 || llmMinor >= 4
const ctx = new Context()
const sent = [], pngs = []
let rejectSave = false
class Adapter extends LlmAdapter {
  async resolveModel(provider,id) {
    const inputModalities={'deepseek-flash':['image'],vision:['image','text'],'vision-window':['image'],text:['text']}[id]
    const context=id==='vision-window'?{contextWindow:131072}:undefined
    return {provider,id,name:id,inputModalities,...(context===undefined?{}:{context})}
  }
  async *stream(options) { sent.push(options); yield {type:'finish',reason:{kind:'stop'}} }
}
class Attachments extends AttachmentStore {
  async saveImages(images) {
    if (rejectSave) throw new Error('storage full')
    return images.map(({data, mediaType}) => {
      const buf = Buffer.from(data)
      const attachmentId = 'page-' + pngs.push(buf)
      return {attachmentId,mediaType,bytes:buf.length,width:buf.readUInt32BE(16),height:buf.readUInt32BE(20)}
    })
  }
}
class SystemPrompt extends Service {
  constructor(ctx) {super(ctx,'systemPrompt')}
  tools() {return () => {}}
}
ctx.plugin(SystemPrompt)
ctx.plugin(Tools)
ctx.plugin(Attachments)
ctx.plugin(LlmRuntime)
const fork=ctx.plugin(plugin)
await new Promise(setImmediate)
const llm=ctx.get('llm')
assert(llm instanceof LlmRuntime)
llm.registerAdapter(['local'],new Adapter())
let url='https://api.deepseek.com/anthropic'
const adapter=new Adapter()
adapter.dependencies={options:()=>({baseURL:url})}
llm.registerAdapter(['deepseek-official'],adapter)
const account=new Adapter()
account.dependencies={options:()=>({baseURL:url})}
llm.registerAdapter(['deepseek-account'],account)
const text = text => ({type:'text',text})
const user = {role:'user',content:[text('official instruction')]}
const checkpoint = body => ({role:'user',source:{kind:'compact-checkpoint'},content:[text('open'),text(body),text('close')]})
async function send(model, messages, summary=false, provider='local', expectCap) {
  const config={provider,model,maxTokens:2048}
  const call=summary ? llm : await llm.prepareCall(config)
  const options={...config, messages, purpose:summary?'compaction':'agent', sessionId:'matrix'}
  const before=sent.length
  const output=await Array.fromAsync(call.stream(options))
  assert.equal(sent.length,before+1,JSON.stringify(output).slice(0,400))
  if(expectCap!==false) assert.equal(sent.at(-1).maxTokens, expectCap ?? (summary && (model==='vision'||model==='vision-window') && forkActive ? 9216 : 2048))
  assert.equal(options.maxTokens,2048)
  return sent.at(-1).messages
}
let forkActive=true
const prompt=await send('vision',[user],true)
assert.match(prompt[0].content[0].text,/中文/)
const message=checkpoint('文'.repeat(2851))
const page=await send('vision',[message])
assert.equal(page[0].content[1].type,'image')
const img=page[0].content[1].attachment
assert.equal(img.width,840)
assert.equal(img.height,840)
assert.equal(img.mediaType,'image/png')
assert.equal(pngs[0].subarray(0,8).toString('hex'),'89504e470d0a1a0a')
assert.equal(page[0].content[2].text,'文'.repeat(299))
assert.equal(message.content[1].text.length,2851)
for (const model of ['text','unknown']) {
  assert.deepEqual(await send(model,[message]),[message])
  assert.deepEqual(await send(model,[user],true),[user])
}
const short=checkpoint('文'.repeat(299))
assert.deepEqual(await send('vision',[short]),[short])
const plain={role:'user',content:message.content}
assert.deepEqual(await send('vision',[plain]),[plain])
const multi=checkpoint('中'.repeat(2852))
assert.deepEqual((await send('vision',[multi]))[0].content.map(b=>b.type),['text','image','image','text'])
const shared=checkpoint('文'.repeat(5383))
const ds = 'deepseek-flash'
const official = (await send(ds,[shared],false,'deepseek-official'))[0].content
assert.equal(official[1].attachment.width,1176)
assert.equal(official[1].attachment.height,1176)
assert.equal(official[2].text.length,299)
// 0.4 的官方账号路由同样按实际 baseURL 识别为官方规格。
const accountPage=(await send(ds,[shared],false,'deepseek-account'))[0].content
assert.equal(accountPage[1].attachment.width,1176)
assert.equal(accountPage[2].text.length,299)
// 0.4 起 LlmRuntime 会把输出上限再按上下文窗口余量收紧，不能越过其拟合结果。
const big={role:'user',content:[text('x'.repeat(490000))]}
await send('vision-window',[big,user],true,'local',false)
const fitted=sent.at(-1).maxTokens
if(fitsOutputCap) assert.ok(fitted>=1024 && fitted<9216,`expected fitted cap below 9216, got ${fitted}`)
else assert.equal(fitted,9216)
url='https://api.deepseek.com.proxy.example/v1'
const relay=(await send(ds,[shared],false,'deepseek-official'))[0].content
assert.equal(relay[1].attachment.width,840)
assert.equal(relay[2].attachment.height,840)
assert.equal(relay[3].text.length,279)
assert.equal(classify('vendor/DeepSeek-V4',undefined),'relay')
assert.equal(classify('vision','https://api.deepseek.com'),'other')
assert.equal(classify(ds,'http://api.deepseek.com'),'relay')
for (const id of ['deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'DS-v4.1-flash', 'ds4.1flash', 'DeepSeekV4Flash', 'deepseek-ai/DeepSeek-V4.1-Flash:free', 'vendor:deepseek_flash', '深度求索 V4.1']) {
  assert.equal(classify(id,'https://api.deepseek.com/v1'),'official',id)
  assert.equal(classify(id,'https://relay.example'),'relay',id)
}
for (const id of ['deepseeker','notdeepseek','deepseek-ai/qwen','ds','flash','v4.1-flash']) {
  assert.equal(classify(id,'https://api.deepseek.com'),'other',id)
}
const count=pngs.length
const clone=checkpoint('文'.repeat(5383))
const fresh={...clone,content:[{type:'text',text:'new head'}, ...clone.content.slice(1)]}
const reused=(await send(ds,[fresh],false,'deepseek-official'))[0]
assert.equal(reused.content[0].text,'new head')
assert.equal(reused.content[1].attachment.width,840)
assert.equal(pngs.length,count)
rejectSave=true
const failure=checkpoint('中'.repeat(315))
assert.deepEqual(await send('vision',[failure]),[failure])
rejectSave=false
await fork.dispose()
forkActive=false
assert.deepEqual(await send('vision',[message]),[message])
assert.deepEqual(await send('vision',[user],true),[user])
console.log(process.argv[2] ?? 'local', 'PASS', sent.length, 'streams;', pngs.length, 'PNGs; first', img.bytes, 'bytes')
