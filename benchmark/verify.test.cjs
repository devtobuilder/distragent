const test=require('node:test');
const assert=require('node:assert/strict');
const {check}=require('./run.cjs');
const {summarize}=require('./report.cjs');
const {tasks}=require('./tasks.cjs');
test('36 independent fixtures reject wrong values, extra calls and malformed output',()=>{
  assert.equal(new Set(tasks.map(t=>t.id)).size,36);
  for (const task of tasks) {
    const answer=JSON.stringify(task.answer);
    const calls=task.tool ? [{name:task.tool,arguments:answer}] : [];
    assert.equal(check(task,answer,calls).pass,true);
    assert.equal(check(task,'?',[]).pass,false);
    assert.equal(check(task,'null',[...calls,{name:'bad'}]).pass,false);
  }
});
test('valid tool shape and correct arguments are separate',()=>{
  const task=tasks.find(t=>t.tool==='search');
  assert.deepEqual(check(task,'',[{name:'search',arguments:'{"query":"wrong"}'}]),{valid:true,pass:false});
  assert.deepEqual(check(task,'',[{name:'search',arguments:'{"query":"x","extra":1}'}]),{valid:false,pass:false});
});
test('other node success is counted only on the same failed fixture',()=>{
  const row={node:'main',id:'trace-2',first:{pass:false,ms:7,firstMs:3},retry:{pass:true}};
  const summary=summarize([row],[{id:'trace-1',first:{pass:true}}]);
  assert.equal(summary.peerReplay,'n/a');
  assert.equal(summarize([row],[{id:'trace-2',first:{pass:true}}]).peerReplay,'1/1');
  assert.equal(summary.repair,'1/1');
});
test('offline CLI results omit unsupported streaming and tool metrics',()=>{
  const summary=summarize([{node:'cpu9b',first:{pass:true,ms:4000,tps:5.6}}],[]);
  assert.deepEqual(summary,{node:'cpu9b',first:'1/1',medianMs:4000,p95Ms:4000,medianTokensPerSecond:5.6});
});
