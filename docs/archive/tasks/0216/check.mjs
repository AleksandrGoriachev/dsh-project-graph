#!/usr/bin/env node
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const arg=String(process.argv[2]||'').toLowerCase();
const read=(p)=>{try{return fs.readFileSync(p,'utf8')}catch{return ''}};
function ok(m){console.log('OK '+arg+': '+m);process.exit(0);}
function bad(m){console.log('FAIL '+arg+': '+m);process.exit(1);}
if(arg==='c1'){
  const acc=read('docs/subagent-workflow/scripts/task-accept.mjs');
  if(!/task-regress|runRegress|regress\(/u.test(acc)) bad('task-accept не вызывает регресс');
  ok('task-accept вызывает регресс');
}
if(arg==='c2'){
  const acc=read('docs/subagent-workflow/scripts/task-accept.mjs');
  if(!/regress[\s\S]{0,400}?(fail|exit\(1\)|process\.exit\(1\)|rejected|блок)/iu.test(acc)) bad('нет блокирующей ветки регресса');
  ok('провал регресса блокирует');
}
if(arg==='c3'){
  const t=read('tools/test.mjs');
  if(!/task-regress|regress\.mjs/iu.test(t)) bad('tools/test.mjs не зовёт регресс');
  ok('ночной запуск зовёт регресс');
}
if(arg==='c4'){
  if(!fs.existsSync('test/regress-gate.test.mjs')) bad('нет test/regress-gate.test.mjs');
  const r=spawnSync(process.execPath,['test/regress-gate.test.mjs'],{stdio:'inherit'});
  if(r.status!==0) bad('поведенческая проверка exit='+r.status);
  ok('сломанная старая проверка валит приёмку');
}
if(arg==='c5'){
  const reg=read('docs/subagent-workflow/scripts/task-regress.mjs');
  if(!reg) bad('нет task-regress.mjs');
  if(!/evidence|verdict|exit|status/iu.test(reg)) bad('task-regress.mjs не пишет свидетельство');
  const test=read('test/regress-gate.test.mjs');
  if(!/task-regress|regress/iu.test(test)) bad('изменённый task-regress.mjs не покрыт тестом');
  ok('task-regress.mjs существует и покрыт');
}
console.log('usage c1..c5');process.exit(2);
