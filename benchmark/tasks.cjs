const tasks = [];
function add(group, prompt, answer, tool) {
  tasks.push({ id: group + '-' + (tasks.filter(t => t.group === group).length + 1),
    group, prompt, answer, tool });
}

for (const [code, answer] of [
  ['[1,2,3].map(x=>x*2).filter(x=>x>3)', [4,6]],
  ['[0,null,false,undefined].map(x=>x??9)', [0,9,false,9]],
  ['Array.from(new Set(["b","a","b","c"])).slice(-2)', ['a','c']],
  ['["10","2","1"].sort()', ['1','10','2']],
  ['[1,2,3,4].reduce((a,b)=>b-a,0)', 2],
  ['JSON.parse(JSON.stringify({ok:undefined,x:NaN,y:0}))', {x:null,y:0}],
]) add('trace', 'Predict this JavaScript expression as JSON: ' + code, answer);

for (const [goal, choices, answer] of [
  ['Default only null and undefined to 1', ['x || 1','x ?? 1','x && 1'], 2],
  ['Ascending numeric sort without mutating xs', ['xs.sort()','xs.sort((a,b)=>a-b)','[...xs].sort((a,b)=>a-b)'], 3],
  ['Await all writes before returning', ['await Promise.all(xs.map(write))','await xs.forEach(write)','xs.map(async x=>await write(x))'], 1],
  ['Match only a single ASCII digit', ['/^[0-9]$/','/[0-9]/','/^[0-9]+$/'], 1],
  ['Return the last element even if falsy', ['xs[xs.length]','xs.at(-1) || null','xs[xs.length-1]'], 3],
  ['Test if a JS array contains NaN', ['xs.indexOf(NaN)>=0','xs.includes(NaN)','xs.some(x=>x===NaN)'], 2],
]) add('review', goal + '. Return the 1-based index of the best fix as a JSON integer. ' + JSON.stringify(choices), answer);

for (const [prompt,answer] of [
  ['Main busy, Dell idle. Review a diff.', 'dell'],
  ['Laptop down. Identify a screenshot defect.', 'wait'],
  ['Main idle. Implement an API change.', 'main'],
  ['Main down, Dell busy. Fix a crash.', 'wait'],
  ['All idle. Inspect a screenshot.', 'laptop'],
  ['Dell down, Main idle. Review a diff.', 'main'],
]) add('routing', 'Return a JSON string. Only laptop handles images. Prefer main for coding, dell for review. These two back each other up. Use "wait" if no eligible idle node. ' + prompt, answer);

for (const [log,answer] of [
  ['a 200 12ms; b 500 5ms; c 503 1ms', ['b','c']],
  ['j 404 75ms; k 429 44ms', []],
  ['w 504 80ms; w 500 20ms; x 302 50ms', ['w']],
  ['p 503 1ms; z 501 2ms; a 599 3ms', ['p','z','a']],
  ['t 499 2ms; r 500 1ms; f 600 3ms', ['r']],
  ['y 200 500ms; k 502 2ms; y 504 4ms', ['k','y']],
]) add('extract', 'Records are id status duration. List unique ids with a 5xx status in first failure order as a JSON array. ' + log, answer);

for (const [prompt,answer] of [
  ['ui needs api, api needs schema', ['schema','api','ui']],
  ['build follows lint, test follows build', ['lint','build','test']],
  ['publish needs test and pack, pack needs test', ['test','pack','publish']],
  ['a requires b and b requires a', []],
  ['check before merge, merge before deploy, code before check', ['code','check','merge','deploy']],
  ['qa needs ui, ui needs css, css needs qa', []],
]) add('plan', 'Order every task by prerequisites as a JSON array of task names. Return [] for cycles. ' + prompt, answer);

for (const [prompt, tool, answer] of [
  ['Read src/index.js', 'read_file', {path:'src/index.js'}],
  ['Find all occurrences of runJob', 'search', {query:'runJob'}],
  ['Open the file docs/Setup Guide.md', 'read_file', {path:'docs/Setup Guide.md'}],
  ['Locate references to the literal foo.bar', 'search', {query:'foo.bar'}],
  ['Show me package.json, do not search', 'read_file', {path:'package.json'}],
  ['Search for the exact text TODO: fix', 'search', {query:'TODO: fix'}],
]) add('tool', prompt + '. Call exactly one tool.', answer, tool);

const tools = ['read_file','search'].map((name,i) => {
  const key = i ? 'query' : 'path';
  return {type:'function',function:{name,description:i?'Find exact text':'Read one file',
    parameters:{type:'object',properties:{[key]:{type:'string'}},required:[key],additionalProperties:false}}};
});
module.exports = { tasks, tools };
