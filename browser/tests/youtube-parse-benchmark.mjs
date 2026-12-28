// CPU microbenchmark using synthetic, unrelated, nested page data. Optional
// argument selects a prior source directory to compare on the same machine.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const script = process.argv[2] ? path.resolve(process.argv[2], 'youtube-response.js') :
  new URL('../src/youtube-response.js',import.meta.url);
const api = {parse:JSON.parse,stringify:JSON.stringify};
vm.runInNewContext(fs.readFileSync(script,'utf8'),{
  JSON:api,window:{},location:new URL('https://www.youtube.com/'),URL
});
const plain = JSON.stringify({items:Array(10000).fill({type:'comment',text:'Synthetic sample',metadata:{n:10,t:2}})});
function measure(parse){
  const rounds=[];
  for(let i=0;i<7;i++){
    const start=performance.now();
    for(let j=0;j<10;j++)assert.equal(parse(plain).items.length,10000);
    rounds.push(performance.now()-start);
  }
  return Math.round(rounds.sort((a,b)=>a-b)[3]*10)/10;
}
console.log('Median ms per 10 JSON parses of',plain.length,'bytes. Native',measure(JSON.parse),'Zap',measure(api.parse));
