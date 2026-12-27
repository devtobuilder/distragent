// Launch only the verified official text checkpoint, in a temporary CPU process.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const {tasks}=require('./tasks.cjs');
const {attempt}=require('./run.cjs');
const model='Nemotron-3.5-Bolt-E4B-Q4_K_M.gguf';
const digest='813360d24b7a366bd376f6ad479d4064d33c00568a9ca69eee514832f31f6514';
const file=path.join(os.homedir(),'.cache','distragent-models',model);
const [exe,output]=process.argv.slice(2);
async function main(){
  if (!exe || !output || fs.existsSync(output)) throw Error('need llama-server path and fresh output name');
  const hash=crypto.createHash('sha256');
  for await (const part of fs.createReadStream(file)) hash.update(part);
  if(hash.digest('hex')!==digest) throw Error('model digest mismatch');
  console.log('Verified',digest);
  if(os.freemem()<9*2**30) throw Error('insufficient free RAM');
  const node={id:'bolt-cpu',host:'127.0.0.1',port:19089,model:'bolt-'+crypto.randomUUID()};
  const server=spawn(exe,['--offline','--host',node.host,'--port',String(node.port),
    '--no-ui','--device','none','--n-gpu-layers','0','--no-op-offload','--fit','off',
    '--threads','4','--threads-batch','4','--ctx-size','2048','--parallel','1',
    '--no-repack','--batch-size','64','--ubatch-size','32','--cache-ram','0',
    '--alias',node.model,'--slots','--jinja','--model',file],
    {windowsHide:true,env:{...process.env,CUDA_VISIBLE_DEVICES:'-1'},timeout:600000});
  let diagnostic='';
  server.stdout.resume();
  server.stderr.on('data',data=>{diagnostic=(diagnostic+data).slice(-1300)});
  try{
    os.setPriority(server.pid,os.constants.priority.PRIORITY_BELOW_NORMAL);
    let props;
    for(let i=0;i<90;i++){
      if(server.exitCode!==null) throw Error('startup failed: '+diagnostic.replaceAll(file,model));
      await sleep(500);
      try {
        const r=await fetch('http://127.0.0.1:19089/props',{redirect:'error',signal:AbortSignal.timeout(1000)});
        if(r.ok){props=await r.json();break}
      }catch{}
    }
    if(props?.model_alias!==node.model) throw Error('isolated server unavailable');
    console.log(props.build_info,props.model_ftype,props.chat_template_caps?.supports_tools);
    fs.writeFileSync(output,'',{flag:'wx'});
    for(let i=0;i<36;i++){
      if(os.freemem()<3.5*2**30) throw Error('memory floor');
      const task=tasks[(i%6)*6+Math.floor(i/6)];
      const first=await attempt(node,task,false,false,true,false);
      const row={node:node.id,model,ctx:props.default_generation_settings.n_ctx,
        build:props.build_info,thinking:false,boxed:true,constrained:false,id:task.id,first};
      fs.appendFileSync(output,JSON.stringify(row)+'\n');
      console.log(task.id,first.pass,first.ms);
    }
  }finally{
    if(server.exitCode===null) server.kill();
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
