const fs = require('node:fs');
function percentile(values,p) {
  return values.sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
}
function summarize(rows,peerRows) {
  if (rows[0].node==='cpu9b') return {
    node:'cpu9b',
    first:rows.filter(r=>r.first.pass).length+'/'+rows.length,
    medianMs:percentile(rows.map(r=>r.first.ms),0.5),
    p95Ms:percentile(rows.map(r=>r.first.ms),0.95),
    medianTokensPerSecond:percentile(rows.map(r=>r.first.tps),0.5)
  };
  const tools=rows.filter(r=>r.id.startsWith('tool-'));
  const failed=rows.filter(r=>!r.first.pass);
  const retry=failed.filter(r=>r.retry);
  const matched=failed.filter(r=>peerRows.some(s=>s.id===r.id));
  const peer=matched.filter(r=>peerRows.some(s=>s.id===r.id && s.first.pass));
  return {
    node:rows[0].node,
    first:(rows.length-failed.length)+'/'+rows.length,
    schema:tools.length ? tools.filter(r=>r.first.valid).length+'/'+tools.length : 'n/a',
    exact:tools.length ? tools.filter(r=>r.first.pass).length+'/'+tools.length : 'n/a',
    repair:retry.length ? retry.filter(r=>r.retry.pass).length+'/'+retry.length : 'n/a',
    peerReplay:matched.length ? peer.length+'/'+matched.length : 'n/a',
    truncated:rows.filter(r=>r.first.finish==='length').length,
    firstDeltaMs:percentile(rows.map(r=>r.first.firstMs),0.5),
    medianMs:percentile(rows.map(r=>r.first.ms),0.5),
    p95Ms:percentile(rows.map(r=>r.first.ms),0.95)
  };
}
if (require.main===module) for (const file of process.argv.slice(2).filter(f=>f!=='--text')) {
  const rows=fs.readFileSync(file,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
    .filter(r=>!process.argv.includes('--text') || !r.id.startsWith('tool-'));
  if (!rows.length) {console.log(file,'No matching rows');continue}
  const groups=Object.groupBy(rows,r=>r.node);
  console.log(file);
  console.table(Object.entries(groups).map(([node,group])=>
    summarize(group,groups[node==='main'?'dell':'main'] || [])));
}
module.exports={summarize};
