/**
 * 0668: настройки уборщика сессий в окне узла.
 *
 * Проверяется исходник lib/client.js (шесть атрибутов, подписи, показ блока
 * только у janitor, janitor в том же POST /api/node рядом с monitor) и чистые
 * помощники черновика/тела — исполнением, без jsdom: модуль грузится тем же
 * загрузчиком DSH с заглушкой React, что и test/client.test.mjs.
 *
 * Главное правило: пустой срок удаления не становится нулём (значит «только
 * отчёт»), а пустой путь к скрипту берёт сохранённый; нет обоих — тела нет (0684).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = fs.readFileSync(path.join(HERE, '..', 'lib', 'client.js'), 'utf8');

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

function loadClient() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const requireStub = (id) => {
    if (id === 'react') {
      return {
        createElement: () => null,
        Component: class Component { constructor(props) { this.props = props; this.state = {}; } setState() {} },
      };
    }
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', CLIENT)(window);
  assert.ok(registered, 'модуль не зарегистрировался в загрузчике');
  return registered.factory(requireStub);
}

const module = loadClient();

const ATTRS = [
  'data-janitor-script',
  'data-janitor-subagent-days',
  'data-janitor-archive-days',
  'data-janitor-quarantine-days',
  'data-janitor-delete-days',
  'data-janitor-dry-run',
];

/* Тело секции «Уборка сессий»: от объявления функции до следующей секции. */
function janitorSection() {
  const start = CLIENT.indexOf('function renderNodeJanitorSection(node)');
  assert.ok(start !== -1, 'в клиенте нет renderNodeJanitorSection(node)');
  const end = CLIENT.indexOf('function renderNodeTimekeeperLogSection()', start);
  assert.ok(end > start, 'не найден конец секции «Уборка сессий»');
  return CLIENT.slice(start, end);
}

test('C1.1 шесть атрибутов полей стоят в блоке «Уборка сессий»', () => {
  const section = janitorSection();
  for (const attr of ATTRS) {
    assert.ok(section.includes('"' + attr + '"'), 'в блоке нет атрибута ' + attr);
  }
  assert.ok(section.includes('Уборка сессий'), 'у блока нет заголовка');
});

test('C1.2 блок показывается только у janitor-узла', () => {
  assert.ok(CLIENT.includes('!exchange && isJanitorNode(nodeEditor) ? renderNodeJanitorSection(node) : null'),
    'блок не привязан к isJanitorNode');
  assert.equal(module.__isJanitorNode({ type: 'janitor' }), true, 'janitor по type');
  assert.equal(module.__isJanitorNode({ kind: 'janitor' }), true, 'janitor по kind');
  assert.equal(module.__isJanitorNode({ role: 'уборщик сессий' }), true, 'janitor по роли');
  assert.equal(module.__isJanitorNode({ type: 'worker', role: 'исполнитель' }), false, 'исполнитель не janitor');
});

test('C1.3 подписи: пусто = только отчёт, время запуска — «Расписание»', () => {
  const section = janitorSection();
  assert.ok(section.includes('пусто — ничего не удаляет, приходит отчёт'),
    'нет подписи пустого срока удаления');
  assert.ok(section.includes('время запуска — поле «Расписание» выше'),
    'нет справки «время запуска — поле «Расписание» выше»');
  assert.ok(section.includes('без --apply'), 'нет правила «с пустым сроком удаления — без --apply»');
});

test('C1.4 черновик: пустой срок удаления остаётся пустым, не 0', () => {
  const draft = module.__nodeJanitorDraft({
    id: 'janitor-1', type: 'janitor', janitor: { script: '/opt/dsh/session-gc.mjs', subagentDays: 5 },
  });
  assert.equal(draft.deleteDays, '', 'пустой deleteDays не должен становиться 0');
  assert.equal(draft.subagentDays, '5', 'объявленный срок субагентских сохранён');
  assert.equal(draft.archiveDays, '14', 'умолчание архивных');
  assert.equal(draft.quarantineDays, '7', 'умолчание карантина');
  assert.equal(draft.dryRun, true, 'пробный прогон по умолчанию включён');
  assert.deepEqual(module.__nodeJanitorDraft({ id: 'janitor-2', type: 'janitor' }), {
    script: '', subagentDays: '7', archiveDays: '14', quarantineDays: '7', deleteDays: '', dryRun: true,
  }, 'узел без конфига показывает умолчания и пустой срок удаления');
});

test('C1.5 тело: пустой deleteDays не уходит, пустой скрипт тела не собирает', () => {
  const body = module.__nodeJanitorBody({
    script: '/opt/dsh/session-gc.mjs', subagentDays: '7', archiveDays: '14',
    quarantineDays: '7', deleteDays: '', dryRun: true,
  }, '');
  assert.equal(Object.hasOwn(body, 'deleteDays'), false, 'пустой срок удаления ушёл в тело (0 или "")');
  assert.equal(body.subagentDays, 7, 'срок субагентских — целое число');
  assert.equal(body.archiveDays, 14, 'срок архивных — целое число');
  assert.equal(body.quarantineDays, 7, 'карантин — целое число');
  assert.equal(body.dryRun, true);
  assert.equal(body.script, '/opt/dsh/session-gc.mjs');
  const explicit = module.__nodeJanitorBody({ ...body, deleteDays: '30', dryRun: false }, '');
  assert.equal(explicit.deleteDays, 30, 'явный срок удаления уходит числом');
  assert.equal(explicit.dryRun, false, 'выключенный пробный прогон уходит false');
  const nothing = { script: '  ', subagentDays: '7', archiveDays: '14', quarantineDays: '7', deleteDays: '', dryRun: true };
  assert.equal(module.__nodeJanitorBody(nothing, ''), null,
    'пустой путь без сохранённого скрипта: тело не собирается');
  assert.equal(module.__nodeJanitorBody(nothing, '/opt/dsh/saved-gc.mjs').script, '/opt/dsh/saved-gc.mjs',
    'пустой путь теряет сохранённый скрипт — узел не сохранится');
});

test('C1.6 сохранение: janitor рядом с monitor и только при изменении', () => {
  const monitor = CLIENT.indexOf('monitor: nodeMonitorBody(draft.monitor)');
  const janitor = CLIENT.indexOf('janitor: nodeJanitorBody(draft.janitor, nodeJanitorDraft(node).script)');
  assert.ok(monitor !== -1, 'в теле сохранения нет monitor');
  assert.ok(janitor !== -1, 'в теле сохранения нет janitor');
  assert.ok(janitor > monitor, 'janitor должен идти после monitor в том же теле POST /api/node');
  assert.ok(CLIENT.includes('JSON.stringify(nodeJanitorDraft(node)) !== JSON.stringify(draft.janitor)'),
    'janitor уходит без сравнения с сохранёнными значениями');
  assert.ok(CLIENT.includes('janitor: nodeJanitorDraft(node)'), 'черновик окна не получает janitor');
});

test('C1.7 «изменено» учитывает правку уборщика', () => {
  const base = { janitor: { script: '/opt/dsh/session-gc.mjs', deleteDays: '' } };
  assert.equal(module.__editorDraftChanged(base, {
    janitor: { script: '/opt/dsh/session-gc.mjs', deleteDays: '30' },
  }), true, 'смена срока удаления не считается изменением');
  assert.equal(module.__editorDraftChanged(base, {
    janitor: { script: '/opt/dsh/session-gc.mjs', deleteDays: '' },
  }), false, 'прежние значения — не изменение');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR PANEL FIELDS ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
