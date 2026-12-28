import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
registerHooks({load(url,ctx,next) {
 if(!url.endsWith('/scripts/lib/inference/infer.mjs'))return next(url,ctx);
 let source=readFileSync(new URL(url),'utf8');
 source=source.replace('const { item, pool } = groups.shift();', "const { item, pool } = groups.shift(), startOfGroup = readingEvents();")
 .replace('if (read.empty && !pool) continue;',`console.log('VISIT',pid,item||pool.length,groups.length,read.empty,read.focusKn&&spreadsLeft(read.focusKn),before,readingEvents()-startOfGroup,beforeTurn,read.reason||'');$&`)
 .replace('if (open.length && withinGroups()) {',`console.log('OPEN',open.map(({s,i})=>[s,i,bestSets[s][i].species]),finalHidden && Object.entries(finalHidden).map(([id,f])=>[id,f.items?.length,f.abilities]),refBase.wantTurns.length);$&`)
 .replace('const started = groups.length;',`console.log('ORDER',pid,best.hitPartners?.get(pid),groups.length,until-readingEvents());$&`);
 return {shortCircuit:true,format:'module',source};
}});

const {gradeReplay}=await import('./lib/replay-grade.mjs');
for(const input of process.argv.slice(2)){
  const spec=JSON.parse(Buffer.from(input,'base64url'));
  console.log('START',spec.id);
  const row=await gradeReplay({...spec,audit:0},false,({inf})=>{
    console.log("DETAIL",JSON.stringify(inf.census?.counts));
    console.log("CHECKS",JSON.stringify(inf.checks).slice(0,1255));
  });
  console.log('RESULT',spec.id,row.result,JSON.stringify(row.stats),row.error?.slice(0,325));
}
