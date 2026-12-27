const sharp = require('sharp');
const assert = require('node:assert/strict');
const { tasks, tools } = require('./tasks.cjs');
const { check } = require('./run.cjs');
const base='http://127.0.0.1:18082';
async function request(path,body) {
  const r=await fetch(base+path,{redirect:'error',signal:AbortSignal.timeout(25000),
    ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  assert.ok(r.ok,'HTTP '+r.status);
  return r.json();
}
async function probe(content,extra={}) {
  const slots=await request('/slots?fail_on_no_slot=1');
  assert.ok(slots.some(s=>s.is_processing===false),'busy');
  const result=await request('/v1/chat/completions',{model:'workbench-research',
    messages:[{role:'user',content}],temperature:0,seed:42,max_tokens:96,
    chat_template_kwargs:{enable_thinking:false},...extra});
  return result.choices[0].message;
}
async function main() {
  const p=await request('/props');
  assert.equal(p.model_alias,'workbench-research');
  assert.ok(p.modalities.vision);
  console.log('Context',p.default_generation_settings.n_ctx);
  const task=tasks.find(t=>t.id==='tool-1');
  const msg=await probe(task.prompt,{tools,tool_choice:'auto'});
  const result=check(task,msg.content,(msg.tool_calls||[]).map(c=>c.function));
  assert.ok(result.pass,'tool mismatch');
  console.log('Tool passed');
  for (const [left,right] of [['red','blue'],['green','yellow']]) {
    const png=await sharp(Buffer.from('<svg width="384" height="256" xmlns="http://www.w3.org/2000/svg">'+
      '<rect width="192" height="256" fill="'+left+'"/><rect x="192" width="192" height="256" fill="'+right+'"/></svg>')).png().toBuffer();
    const answer=await probe([{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64')}},
      {type:'text',text:'Name the two colors from left to right. Return only two English color words separated by a comma.'}]);
    assert.ok(answer.content?.trim().toLowerCase().replace(/\s+/g,'')===left+','+right,'image mismatch');
    console.log('Image passed',left,right);
  }
}
main().catch(e=>{console.error(e.name,e.code||'probe stopped',e.name==='AssertionError'?e.message:'');process.exitCode=1});
