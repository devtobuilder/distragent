const { tasks, tools } = require('./tasks.cjs');
const { isDeepStrictEqual: same } = require('node:util');
const fs = require('node:fs');
const { nodes } = require('../server/config.json');

function check(task, content, calls) {
  try {
    if (!task.tool) return {pass:!calls.length && same(JSON.parse(content),task.answer)};
    const call = calls[0];
    const schema = tools.find(t => t.function.name === call?.name)?.function.parameters;
    if (!schema || calls.length !== 1) throw Error();
    const args = JSON.parse(call.arguments);
    const valid = same(Object.keys(args),schema.required) && typeof args[schema.required[0]] === 'string';
    return {valid,pass:valid && call.name === task.tool && same(args,task.answer)};
  } catch { return task.tool ? {pass:false,valid:false} : {pass:false}; }
}

async function local(node,path,body) {
  const cpu=node.id==='bolt-cpu' && node.port===19089;
  if (node.host !== '127.0.0.1' || (!cpu && ![18080,18081,18082].includes(Number(node.port)))) throw Error('unsupported endpoint');
  const response = await fetch('http://127.0.0.1:' + node.port + path, {
    redirect:'error', signal:AbortSignal.timeout(body ? (cpu ? 90000 : 30000) : 3000),
    ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  });
  if (!response.ok) throw Error('HTTP ' + response.status);
  return body ? response : response.json();
}

async function attempt(node,task,thinking,repair,boxed,constrained) {
  const slots = await local(node,'/slots?fail_on_no_slot=1');
  if (!slots.some(s => s.is_processing === false)) throw Error('busy');
  const start = performance.now();
  const elapsed = () => Math.round(performance.now()-start);
  const response = await local(node,'/v1/chat/completions',{
    model:node.model,stream:true,seed:42,temperature:0.25,
    max_tokens:boxed ? 512 : 96,chat_template_kwargs:{enable_thinking:thinking},
    messages:[{role:'system',content:'Return only the requested JSON value without markdown or explanations, or use tools if requested.'},
      {role:'user',content:task.prompt + (boxed && !task.tool ? ' Wrap the requested value in a JSON object with exactly one key "answer".' : '') + (repair ? ' Previous answer failed validation. Recheck all constraints and the required format.' : '')}],
    ...(task.tool && {tools,tool_choice:'auto'}),
    ...(constrained && !task.tool && {response_format:{type:'json_schema',json_schema:{
      name:'answer',strict:true,schema:{type:'object',properties:{answer:{}},required:['answer'],additionalProperties:false}
    }}})
  });
  let buffer='', content='', firstMs, finish, tokens;
  const calls=[];
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines=(buffer+chunk).split('\n');
    buffer=lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      const event=JSON.parse(line.slice(5));
      if (event.error) throw Error('stream');
      tokens=event.timings?.predicted_n ?? tokens;
      const choice=event.choices?.[0], delta=choice?.delta || {};
      if (delta.content || delta.reasoning_content || delta.tool_calls?.length) firstMs ??= elapsed();
      content+=delta.content || '';
      for (const part of delta.tool_calls || []) {
        const call=calls[part.index ?? 0] ??= {name:'',arguments:''};
        call.name+=part.function?.name || '';
        call.arguments+=part.function?.arguments || '';
      }
      finish=choice?.finish_reason || finish;
    }
  }
  if (!finish) throw Error('incomplete');
  const expected=boxed && !task.tool ? {...task,answer:{answer:task.answer}} : task;
  return {...check(expected,content,calls),firstMs,ms:elapsed(),tokens,finish};
}

async function run(node,thinking,limit,output,boxed,constrained) {
  try {
    const props=await local(node,'/props');
    if (props.is_sleeping || props.model_alias !== node.model) throw Error('model mismatch');
    for (let i=0;i<limit;i++) {
      const task=tasks[(i%6)*6+Math.floor(i/6)];
      const first=await attempt(node,task,thinking,false,boxed,constrained);
      const row={node:node.id,model:props.model_path.split(/[\\/]/).pop(),ctx:props.default_generation_settings.n_ctx,
        build:props.build_info,thinking,boxed,constrained,id:task.id,first};
      if (!first.pass && !thinking) row.retry=await attempt(node,task,false,true,boxed,constrained);
      fs.appendFileSync(output,JSON.stringify(row)+'\n');
      console.log(node.id,task.id,first.pass,first.ms);
    }
  } catch (e) {
    console.error(node.id,'stopped',/^(HTTP \d+|busy|model mismatch|incomplete|stream)$/.test(e.message)?e.message:e.name);
    process.exitCode=1;
  }
}

if (require.main === module) {
  const [, , output, mode, count='36', target='all', format='boxed']=process.argv;
  const selected=nodes.filter(n=>target==='all'||n.id===target);
  if (!selected.length || !['on','off'].includes(mode) || !/^(?:[1-9]|[12]\d|3[0-6])$/.test(count)) throw Error('usage: node benchmark/run.cjs results.jsonl on|off [1-36] [main|dell|laptop|all]');
  if (!['boxed','raw','schema'].includes(format)) throw Error('expected boxed, schema or raw');
  fs.writeFileSync(output,'',{flag:'wx'});
  Promise.all(selected.map(n=>run(n,mode==='on',Number(count),output,format!=='raw',format==='schema')));
}
module.exports={check,attempt};
