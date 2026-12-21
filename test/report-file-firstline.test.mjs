/**
 * 0704: файл отчёта узла начинается с результата, без шапки письма.
 *
 * Шапку From/To/Date/Thread/Status/Subject строит доставка и оставляет в
 * письме обмена; писатель файла (writeNodeReport) её больше не пишет. 0687
 * держал первую строку только в ответе модели — теперь то же правило в файле.
 * Проверяем файл на диске для трёх ролей: janitor (как его зовёт runJanitor),
 * tester и critic (обёртки). Повтор в тот же день перезаписывает файл, а не
 * копит копии.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeCriticReport, writeNodeReport, writeTesterReport } from '../lib/scheduler.js';
import { writeExchangeMessage } from '../lib/exchange.js';

const AT = new Date('2026-12-13T00:30:00+03:00');
const DAY = '2026-12-13';
const HEADER = ['From', 'To', 'Date', 'Thread', 'Status', 'Subject'];
const NODE = { id: 'node-1', role: 'тестировщик', schedule: { timeZone: 'Europe/Moscow' } };

/** Первая строка текста — то, с чего обязан начинаться файл. */
function firstLine(text) {
  return String(text).trim().split(/\r?\n/u)[0];
}

/* Роль, каталог, тело и вызов — ровно так, как пишет планировщик или раннер. */
const CASES = [
  {
    name: 'janitor',
    dir: 'janitor',
    body: 'режим: отчёт (ничего не пишется)\nсессий было: 672',
    write(root, text) {
      return writeNodeReport(root, { id: 'janitor-1', role: 'уборщик сессий' }, AT,
        text, ['coordinator'], 'janitor', 'janitor-report', 'уборщик');
    },
  },
  {
    name: 'tester',
    dir: 'tester',
    body: 'Вердикт: pass 363/363\nУлики: все проверки зелёные',
    write(root, text) {
      return writeTesterReport(root, NODE, AT, text, ['coordinator']);
    },
  },
  {
    name: 'critic',
    dir: 'critic',
    body: '## Итог дня\n\nдень закрыт\n\n## Риски\n\nнет',
    write(root, text) {
      return writeCriticReport(root, NODE, AT, text, ['coordinator']);
    },
  },
];

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

for (const entry of CASES) {
  test(entry.name + ': файл начинается с результата и не несёт шапки письма', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-firstline-'));
    const rel = entry.write(root, entry.body);
    assert.equal(rel, 'docs/' + entry.dir + '/' + DAY + '.md', 'место и имя файла прежние');
    const file = path.join(root, rel);
    assert.ok(fs.existsSync(file), 'файла отчёта нет: ' + rel);
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/u);
    assert.equal(lines[0], firstLine(entry.body), 'первая строка файла — не первая строка результата');
    for (const field of HEADER) {
      assert.equal(new RegExp('^' + field + ':', 'u').test(lines[0]), false,
        'первая строка файла — шапка письма: ' + lines[0]);
      assert.equal(new RegExp('^' + field + ':', 'mu').test(content), false,
        'шапка письма попала в файл: ' + field);
    }

    const second = entry.body + '\n(повтор в тот же день)';
    const again = entry.write(root, second);
    assert.equal(again, rel, 'повтор не меняет имя файла');
    assert.deepEqual(fs.readdirSync(path.join(root, 'docs', entry.dir)), [DAY + '.md'],
      'повтор копит копии вместо перезаписи');
    const fresh = fs.readFileSync(file, 'utf8');
    assert.equal(fresh, String(second).trim() + '\n', 'в файле не последнее тело отчёта');
    assert.equal(fresh.split(/\r?\n/u)[0], firstLine(second), 'первая строка после перезаписи — результат');
  });
}

/* Письмо обмена — отдельная сущность: шапку строит доставка, файл её не несёт. */
test('письмо доставки сохраняет шапку, файл отчёта — нет', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-report-letter-'));
  const body = 'режим: отчёт (ничего не пишется)\nк переносу по сроку: 0';
  const rel = CASES[0].write(root, body);
  const letter = writeExchangeMessage(root, {
    from: 'janitor-1',
    to: 'coordinator',
    node: 'janitor-1',
    thread: 'janitor-report',
    status: 'report',
    file: rel,
    subject: 'уборщик за ' + DAY,
    body,
    at: AT,
    timeZone: 'Europe/Moscow',
  });
  const text = fs.readFileSync(letter.absolute, 'utf8');
  const head = text.split(/\r?\n/u);
  assert.equal(head[0], 'From: janitor-1', 'письмо начинается не с шапки: ' + head[0]);
  for (const line of ['To: coordinator', 'Date: 2026-12-13T00:30:00+03:00', 'Thread: janitor-report',
    'Status: report', 'Node: janitor-1', 'File: ' + rel, 'Subject: уборщик за ' + DAY]) {
    assert.ok(head.includes(line), 'в шапке письма нет строки: ' + line);
  }
  assert.ok(text.includes(body), 'письмо не несёт тело отчёта');
  assert.equal(/^From:/mu.test(fs.readFileSync(path.join(root, rel), 'utf8')), false,
    'шапка письма попала в файл отчёта');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('REPORT FILE FIRSTLINE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
