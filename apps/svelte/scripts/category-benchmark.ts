// Run locally: node --import tsx scripts/category-benchmark.ts /path/to/snapshot.json
import {readFileSync} from 'node:fs';
import {createCategorizer,merchantKey} from '../src/lib/categorize';
import {label,trainSimilarity,personalModel} from '../src/lib/category-model';
import type {Transaction,PersistedCategory} from '../src/lib/types';

const snapshot=JSON.parse(readFileSync(process.argv[2],'utf8'));
const categories:PersistedCategory[]=Object.values(snapshot.categories);
const allowed=new Set(categories.map(c=>c.category));
const txs:Transaction[]=Object.values<Transaction>(snapshot.transactions).sort((a,b)=>a.date.localeCompare(b.date));
const eligible=txs.filter(t=>label(t,allowed));
const cutoff=eligible[Math.floor(eligible.length*0.8)].date.slice(0,10);
const training=txs.filter(t=>t.date.slice(0,10)<cutoff);
const test=eligible.filter(t=>t.date.slice(0,10)>=cutoff);
const start=performance.now();
const model=trainSimilarity(training,allowed);
const fit=performance.now();
const personal=personalModel(training,categories.map(c=>c.category));
const known=new Set(training.map(t=>merchantKey(t.payee,t.memo)).filter(Boolean));
const baseline=createCategorizer(categories,training);

// Multinomial logistic regression, deterministic shuffled SGD on sparse TF-IDF vectors.
const classes=[...new Set(model.samples.map(s=>s.category))];
const weights=Array.from({length:model.size},()=>new Float32Array(classes.length));
function scores(v:[number,number][]){
  const out=new Float64Array(classes.length);
  for(const [i,x] of v){
    const w=weights[i];
    for(let j=0;j<w.length;j++)out[j]+=w[j]*x;
  }
  return out;
}
let seed=17;
const shuffle=model.samples.slice();
for(let epoch=0;epoch<8;epoch++){
  for(let i=shuffle.length-1;i>0;i--){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const j=seed%(i+1);
    [shuffle[i],shuffle[j]]=[shuffle[j],shuffle[i]];
  }
  for(const {category,vector} of shuffle){
    const s=scores(vector);
    const max=Math.max(...s);
    let sum=0;
    for(let j=0;j<s.length;j++)sum+=(s[j]=Math.exp(s[j]-max));
    for(let j=0;j<s.length;j++)s[j]=(Number(classes[j]===category)-s[j]/sum)*1.25/Math.sqrt(epoch+1);
    for(const [i,x] of vector){
      const w=weights[i];
      for(let j=0;j<w.length;j++)w[j]+=s[j]*x;
    }
  }
}
console.log({cutoff,training:model.samples.length,test:test.length,classes:classes.length,similarityMs:Math.round(fit-start),logisticMs:Math.round(performance.now()-fit)});
const stats:Record<string,{n:number;given:number;correct:number}>={};
for(const t of test){
  const merchant=merchantKey(t.payee,t.memo);
  const group=!merchant?'blank':known.has(merchant)?'known':'new';
  const truth=label(t,allowed);
  const input={payee:t.payee,memo:t.memo,accountId:t.accountId,amount:t.amount};
  const existing=baseline(input);
  const k=model.nearest(input);
  const v=model.encode(input);
  const s=scores(v);
  const logistic=v.length?classes[s.indexOf(Math.max(...s))]:null;
  const confident=personal.predict(input)?.category;
  for(const [method,result] of Object.entries({
    rules:existing?.category,nearest:k?.category,logistic,confident,
    hybrid:existing?.category??confident,extra:existing?null:confident,
    combined:existing?.category??logistic
  })){
    for(const split of ['all',group]){
      const r=stats[split+' '+method]??={n:0,given:0,correct:0};
      r.n++;if(result)r.given++;if(result===truth)r.correct++;
    }
  }
}
console.table(stats);
