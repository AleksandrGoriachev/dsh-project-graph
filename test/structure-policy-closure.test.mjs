/**
 * Задание 0448: closure.json закрывает задание.
 *
 * Доказательства:
 *   1) закрытое через closure.json задание не активно и покрытие не расширяет;
 *   2) в отказе path-not-covered перечислены только активные задания;
 *   3) статус из closure.json (closed|superseded) назван в closedReason;
 *   4) acceptance.json работает как раньше, оба файла — принято;
 *   5) битый closure.json — closure-invalid с причиной, задание не активно;
 *   6) задание без обоих файлов остаётся активным и покрывает путь.
 *
 * Замок protectedPaths — движок (task-guard), а не эта политика; здесь он не
 * проверяется. Политика отдаёт для closure.json active=false — тот же сигнал,
 * что и у acceptance.json (доказано через readActiveTasks, единственную
 * поверхность активности задания), поэтому для замка закрытое через
 * closure.json задание не отличается от принятого.
 *
 * Ни один тест не пишет в реальный ~/.dsh: журналы не используются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readActiveTasks, writeDecision } from '../lib/structure-policy.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

/** Проект во временном каталоге с гейтом записи fail. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0448-closure-'));
  fs.mkdirSync(path.join(root, 'docs', 'subagent-workflow'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
    JSON.stringify({ version: 1, enforcement: { writePolicy: 'fail' } }, null, 2));
  return root;
}

/** Запись закрытия в формате task-close.mjs: version, task, status, reason, by, at. */
function closureOf(status, reason, extra = {}) {
  return { version: 1, task: '0002', status, reason, by: ['заказчик'], at: '2026-11-30T00:00:00.000Z', ...extra };
}

/** Задание: task.md с TASK-META и (по флагу) acceptance.json / closure.json. */
function withTask(root, task) {
  const dir = path.join(root, 'docs', 'tasks', task.id);
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    id: task.id, version: 1, title: 'fixture', executor: 'subagent:worker',
    acceptor: 'subagent:judge', allowedPaths: task.allowedPaths || [],
  };
  fs.writeFileSync(path.join(dir, 'task.md'),
    ['# fixture', '', '<!-- TASK-META', JSON.stringify(meta, null, 2), '-->', ''].join('\n'));
  if (task.acceptance === true) fs.writeFileSync(path.join(dir, 'acceptance.json'), '{"ok":true}\n');
  if (task.closure !== undefined) {
    const body = typeof task.closure === 'string' ? task.closure : JSON.stringify(task.closure, null, 2) + '\n';
    fs.writeFileSync(path.join(dir, 'closure.json'), body);
  }
}

/** Проект с заданиями. */
function rootOf(tasks) {
  const root = project();
  for (const task of tasks) withTask(root, task);
  return root;
}

/** Шапка причины path-not-covered: перечень активных заданий и их allowedPaths. */
function activeHead(reason) {
  return reason.split(' (allowedPaths')[0];
}

await test('closed: задание не активно, путь не покрывает, в перечне активных нет', async () => {
  const root = rootOf([
    { id: '0001', allowedPaths: ['lib/a.js'] },
    { id: '0002', allowedPaths: ['lib/**'], closure: closureOf('closed', 'брошено: заменено заданием 0005') },
  ]);
  assert.deepEqual(readActiveTasks(root).map((task) => task.id), ['0001'], 'closure.json (closed) остался активным');
  const denied = writeDecision({ root, path: 'lib/deep/x.js' });
  assert.equal(denied.allow, false, 'закрытое задание расширило покрытие');
  assert.match(denied.reason, /^path-not-covered:/u);
  const head = activeHead(denied.reason);
  assert.ok(head.includes('0001'), 'активное задание не названо: ' + head);
  assert.equal(head.includes('0002'), false, 'закрытое closure.json перечислено среди активных: ' + head);
  /* Путь, покрытый только закрытым заданием, остаётся непокрытым. */
  const own = writeDecision({ root, path: 'lib/b.js' });
  assert.equal(own.allow, false, 'путь закрытого задания разрешён');
  assert.equal(own.task, '0001', 'названо не активное задание: ' + own.task);
});

await test('closed: closedReason называет источник, статус и причину из файла', async () => {
  const root = rootOf([
    { id: '0001', allowedPaths: ['lib/a.js'] },
    { id: '0002', allowedPaths: ['lib/**'], closure: closureOf('closed', 'брошено: заменено заданием 0005') },
  ]);
  const decision = writeDecision({ root, path: 'lib/deep/x.js' });
  assert.match(decision.reason, /ближайшее известное задание 0002/u);
  assert.match(decision.reason, /не активно/u);
  assert.match(decision.reason, /задание закрыто: closure\.json \(closed\) — брошено: заменено заданием 0005/u);
});

await test('superseded: не активно, статус назван', async () => {
  const root = rootOf([
    { id: '0001', allowedPaths: ['lib/a.js'] },
    { id: '0002', allowedPaths: ['lib/**'], closure: closureOf('superseded', 'заменено заданием 0005', { successor: '0005' }) },
  ]);
  assert.deepEqual(readActiveTasks(root).map((task) => task.id), ['0001'], 'superseded остался активным');
  const denied = writeDecision({ root, path: 'lib/deep/x.js' });
  assert.equal(denied.allow, false);
  assert.match(denied.reason, /closure\.json \(superseded\)/u);
  assert.match(denied.reason, /заменено заданием 0005/u);
});

await test('acceptance.json — как раньше; оба файла — принято', async () => {
  const accepted = rootOf([
    { id: '0001', allowedPaths: ['lib/a.js'] },
    { id: '0002', allowedPaths: ['lib/**'], acceptance: true },
  ]);
  assert.deepEqual(readActiveTasks(accepted).map((task) => task.id), ['0001'], 'acceptance.json перестал закрывать');
  const denied = writeDecision({ root: accepted, path: 'lib/deep/x.js' });
  assert.equal(denied.allow, false);
  assert.match(denied.reason, /задание принято: acceptance\.json/u);
  assert.equal(denied.reason.includes('closure.json'), false, 'принятое задание названо closure.json');

  const both = rootOf([
    { id: '0001', allowedPaths: ['lib/a.js'] },
    { id: '0002', allowedPaths: ['lib/**'], acceptance: true, closure: closureOf('closed', 'брошено') },
  ]);
  assert.deepEqual(readActiveTasks(both).map((task) => task.id), ['0001'], 'задание с двумя файлами осталось активным');
  const twoFiles = writeDecision({ root: both, path: 'lib/deep/x.js' });
  assert.match(twoFiles.reason, /задание принято: acceptance\.json/u, 'оба файла: причина не называет приёмку');
  assert.equal(twoFiles.reason.includes('closure.json'), false, 'оба файла: назван closure.json');
});

await test('битый closure.json — closure-invalid с причиной, не активно и не тихо закрыто', async () => {
  const cases = [
    { id: '0002', allowedPaths: ['lib/**'], closure: '{"status": "closed", "reason": ' },
    { id: '0002', allowedPaths: ['lib/**'], closure: { version: 1, task: '0002', status: 'abandoned', reason: 'x' } },
    { id: '0002', allowedPaths: ['lib/**'], closure: '[]' },
  ];
  const markers = [/JSON не читается/u, /status abandoned/u, /status не объявлен/u];
  for (let index = 0; index < cases.length; index += 1) {
    const root = rootOf([{ id: '0001', allowedPaths: ['lib/a.js'] }, cases[index]]);
    assert.deepEqual(readActiveTasks(root).map((task) => task.id), ['0001'], 'битый closure.json молча активен: ' + index);
    const decision = writeDecision({ root, path: 'lib/deep/x.js' });
    assert.equal(decision.allow, false, 'битый closure.json расширил покрытие: ' + index);
    assert.match(decision.reason, /closure-invalid/u, 'нет closure-invalid: ' + decision.reason);
    assert.match(decision.reason, markers[index], 'причина не названа: ' + decision.reason);
    assert.equal(/closure\.json \((closed|superseded)\)/u.test(decision.reason), false,
      'битый файл выдан за чистое закрытие: ' + decision.reason);
  }
});

await test('без acceptance.json и closure.json — активно и покрывает путь', async () => {
  const root = rootOf([{ id: '0001', allowedPaths: ['lib/**'] }]);
  assert.deepEqual(readActiveTasks(root).map((task) => task.id), ['0001'], 'задание без файлов не активно');
  const decision = writeDecision({ root, path: 'lib/deep/x.js' });
  assert.equal(decision.allow, true, 'активное задание не покрывает путь: ' + decision.reason);
  assert.equal(decision.task, '0001');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const detail = failure.error && failure.error.message ? failure.error.message : String(failure.error);
  console.error('  ' + detail.split('\n').join('\n  '));
}
console.log('POLICY CLOSURE TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
