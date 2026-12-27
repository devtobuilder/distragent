// Offline Windows CLI comparison. No listening port, tool execution or production endpoints.
const {spawn}=require('node:child_process');
const os=require('node:os');
const fs=require('node:fs');
const {tasks}=require('./tasks.cjs');
const {check}=require('./run.cjs');
const [exe,blob,out]=process.argv.slice(2);
if (!exe || !blob || !out || os.freemem()<10*2**30) throw Error('need CLI, model, output and 10 GiB free');
fs.writeFileSync(out,'',{flag:'wx'});
const suite=tasks.filter(t=>!t.tool);
const proc=spawn(exe,['--offline','--device','none','--n-gpu-layers','0','--no-op-offload',
  '--fit','off','--threads','4','--threads-batch','4','--ctx-size','2048','--no-warmup',
  '--no-repack','--batch-size','64','--ubatch-size','32','--cache-ram','0',
  '--model',blob,'--temp','0.25','--seed','42','--simple-io','--color','off',
  '--reasoning','off','--no-display-prompt','--show-timings','--log-disable','--n-predict','96',
  '--system-prompt','Return only the requested JSON value without markdown or explanations, or use tools if requested.'],
  {windowsHide:true,env:{...process.env,CUDA_VISIBLE_DEVICES:'-1'},timeout:300000});
os.setPriority(proc.pid,os.constants.priority.PRIORITY_BELOW_NORMAL);
let buffer='', index=0, started=Date.now(), sent=false;
proc.stderr.resume();
proc.stdout.setEncoding('utf8');
proc.stdout.on('data',chunk=>{
  buffer+=chunk;
  if(!buffer.endsWith('> ')) return;
  const time=Date.now();
  if(sent) {
    const task=suite[index++];
    const match=buffer.match(/^([\s\S]*?)\[ Prompt: .*?Generation: ([\d.]+) t\/s \]/);
    if(!match) {proc.stdin.end('/exit\n'); return}
    const {pass}=check({...task,answer:{answer:task.answer}},match[1].trim(),[]);
    const row={id:task.id,node:'cpu9b',model:'Qwen3.5 9B Q4_K_M',ctx:2048,first:{pass,ms:time-started,tps:Number(match[2])}};
    fs.appendFileSync(out,JSON.stringify(row)+'\n');
    console.log(task.id,pass,row.first.ms);
    sent=false;
    buffer='';
    if(index===suite.length || os.freemem()<3.5*2**30) {
      if(index<suite.length) console.log('Stopped at memory floor');
      proc.stdin.end('/exit\n');
    }
    else proc.stdin.write('/clear\n');
  } else {
    if(index && !buffer.includes('Chat history cleared.')) {proc.stdin.end('/exit\n');return}
    buffer='';
    started=time;
    sent=true;
    proc.stdin.write(suite[index].prompt+' Wrap the requested value in a JSON object with exactly one key "answer".\n');
  }
});
proc.on('close',code=>{if(code!==0 || index!==suite.length) process.exitCode=1});
