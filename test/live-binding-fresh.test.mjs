/**
 * Задание 0464. Устаревший пин оркестратора не перекрывает авто-привязку.
 *
 * Живой дефект: после перезапуска хоста в узле-оркестраторе остаётся вчерашняя
 * session в поле `node.session`; она есть в журнале воркспейса, но не работает
 * (`running: false`). Правило «объявление перекрывает авто» считало её привязкой,
 * поэтому свежая работающая сессия оставалась без узла, и панель показывала
 * «вне структуры: 1».
 *
 * Набор чисто вычислительный: только фикстуры nodes/folders/sessions/pins, без
 * хоста, без живого графа и без ~/.dsh. Он доказывает и сам откат, и то, что
 * приоритет объявления сохранён везде, кроме одного узкого случая.
 */
import assert from 'node:assert/strict';
import { attributeSessions, bindSessions } from '../lib/live.js';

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

const ROOT = 'C:\\Work\\Project';
const T = Date.parse('2026-12-02T10:00:00+03:00');
const HOUR = 60 * 60 * 1000;

const NODES = [
  { id: 'coordinator', role: 'координатор' },
  { id: 'worker', role: 'исполнитель' },
  { id: 'judge', role: 'приёмщик' },
];
const FOLDERS = [{ id: 'folder-1', orchestrator: 'coordinator' }];

/** bindSessions with this workspace's fixtures; each case overrides what it needs. */
function bind(overrides) {
  return bindSessions({
    root: ROOT,
    sessions: [],
    nodes: NODES,
    folders: FOLDERS,
    agents: [],
    pins: {},
    ...overrides,
  });
}

/** The stale declaration of the live defect: yesterday's session, today's work. */
const STALE_SESSIONS = [
  { id: 'session-today', at: T, running: true },
  { id: 'session-yesterday', at: T - 20 * HOUR, running: false },
];
const STALE_COORDINATOR = [
  { id: 'coordinator', role: 'координатор', session: 'session-yesterday' },
  { id: 'worker', role: 'исполнитель' },
  { id: 'judge', role: 'приёмщик' },
];

test('(а) устаревший node.session оркестратора уступает авто и называет причину', () => {
  const result = bind({ sessions: STALE_SESSIONS, nodes: STALE_COORDINATOR });
  assert.deepEqual(result.binding, {
    node: 'coordinator',
    session: 'session-today',
    at: T,
    source: 'auto',
    ambiguous: [{ id: 'session-today', at: T }],
    reason: 'stale-orchestrator-pin',
  }, 'свежая работающая сессия садится на оркестратора, причина названа');
  assert.equal(result.reason, undefined, 'поле причины аддитивно и живёт в binding, а не в отказе');
  assert.ok(STALE_SESSIONS.some((session) => session.id === result.binding.session),
    'привязана только сессия этого воркспейса');
});

test('(а) устаревший пин из файла пинов откатывается так же', () => {
  const result = bind({
    sessions: STALE_SESSIONS,
    pins: { [ROOT]: { node: 'coordinator', session: 'session-yesterday' } },
  });
  assert.deepEqual(result.binding, {
    node: 'coordinator',
    session: 'session-today',
    at: T,
    source: 'auto',
    ambiguous: [{ id: 'session-today', at: T }],
    reason: 'stale-orchestrator-pin',
  }, 'pins[root] на оркестратора не держит мёртвую сессию');
});

test('(б) после отката в «непривязанных» нет работающих сессий, а свежая получила узел', () => {
  const bound = bind({ sessions: STALE_SESSIONS, nodes: STALE_COORDINATOR });
  const view = attributeSessions({
    root: ROOT,
    now: T,
    sessions: STALE_SESSIONS,
    nodes: STALE_COORDINATOR,
    binding: bound.binding,
    agents: [],
    runs: [],
  });
  const byId = new Map(view.items.map((row) => [row.id, row]));
  assert.equal(byId.get('session-today').node, 'coordinator', 'свежая работающая сессия получила узел');
  assert.equal(byId.get('session-today').source, 'binding');
  assert.equal(byId.get('session-yesterday').node, null, 'вчерашняя сессия узла не получает');
  assert.deepEqual(view.unattributed, [], 'работающих сессий вне структуры нет');
  assert.deepEqual(view.items.filter((row) => row.running && !row.node), [],
    'ни одна работающая сессия не осталась без узла');
  assert.deepEqual(view.items.map((row) => row.id).sort(), ['session-today', 'session-yesterday'],
    'старая сессия не удалена из проекции — она просто не привязывает');
});

test('(в) пин на работающую сессию выигрывает у более свежей', () => {
  const result = bind({
    sessions: [
      { id: 'session-today', at: T, running: true },
      { id: 'session-active', at: T - 5 * 60000, running: true },
    ],
    nodes: [
      { id: 'coordinator', role: 'координатор', session: 'session-active' },
      { id: 'worker', role: 'исполнитель' },
      { id: 'judge', role: 'приёмщик' },
    ],
  });
  assert.deepEqual(result.binding, {
    node: 'coordinator',
    session: 'session-active',
    at: T - 5 * 60000,
    source: 'pin',
    ambiguous: [{ id: 'session-today', at: T }],
  }, 'объявление на работающую сессию по-прежнему сильнее авто');
});

test('(г) пин на не-оркестраторский узел выигрывает даже устаревшим', () => {
  const declared = bind({
    sessions: [
      { id: 'session-today', at: T, running: true },
      { id: 'session-old-worker', at: T - 2 * HOUR, running: false },
    ],
    nodes: [
      { id: 'coordinator', role: 'координатор' },
      { id: 'worker', role: 'исполнитель', session: 'session-old-worker' },
      { id: 'judge', role: 'приёмщик' },
    ],
  });
  assert.deepEqual(declared.binding, {
    node: 'worker',
    session: 'session-old-worker',
    at: T - 2 * HOUR,
    source: 'pin',
    ambiguous: [{ id: 'session-today', at: T }],
  }, 'явный выбор человека на узле worker не отменяется');

  const filePin = bind({
    sessions: [
      { id: 'session-today', at: T, running: true },
      { id: 'session-old-judge', at: T - 3 * HOUR, running: false },
    ],
    pins: { [ROOT]: { node: 'judge', session: 'session-old-judge' } },
  });
  assert.deepEqual(filePin.binding, {
    node: 'judge',
    session: 'session-old-judge',
    at: T - 3 * HOUR,
    source: 'pin',
    ambiguous: [{ id: 'session-today', at: T }],
  }, 'устаревший пин на judge тоже сохраняет приоритет');
});

test('(д) закрытый пин без работающих сессий остаётся', () => {
  const sessions = [{ id: 'session-closed', at: T - 24 * HOUR, running: false }];
  const declared = bind({
    sessions,
    nodes: [
      { id: 'coordinator', role: 'координатор', session: 'session-closed' },
      { id: 'worker', role: 'исполнитель' },
      { id: 'judge', role: 'приёмщик' },
    ],
  });
  const expected = {
    node: 'coordinator',
    session: 'session-closed',
    at: T - 24 * HOUR,
    source: 'pin',
    ambiguous: [{ id: 'session-closed', at: T - 24 * HOUR }],
  };
  assert.deepEqual(declared.binding, expected, 'нет работающих сессий — прежнее объявление остаётся');
  const filePin = bind({
    sessions,
    pins: { [ROOT]: { node: 'coordinator', session: 'session-closed' } },
  });
  assert.deepEqual(filePin.binding, expected, 'то же для пина из файла');
});

test('(е) running не задан — прежнее поведение', () => {
  const result = bind({
    sessions: [
      { id: 'session-today', at: T, running: true },
      { id: 'session-unknown', at: T - HOUR },
    ],
    nodes: [
      { id: 'coordinator', role: 'координатор', session: 'session-unknown' },
      { id: 'worker', role: 'исполнитель' },
      { id: 'judge', role: 'приёмщик' },
    ],
  });
  assert.deepEqual(result.binding, {
    node: 'coordinator',
    session: 'session-unknown',
    at: T - HOUR,
    source: 'pin',
    ambiguous: [{ id: 'session-today', at: T }],
  }, 'неизвестный признак работы не считается доказательством остановки');
});

test('граница: откат требует именно работающей сессии свежее устаревшей', () => {
  /* Свежее есть, но оно не работает: откатывать не on — объявление остаётся. */
  const idleFresh = bind({
    sessions: [
      { id: 'session-closed', at: T - HOUR, running: false },
      { id: 'session-idle', at: T, running: false },
    ],
    nodes: [
      { id: 'coordinator', role: 'координатор', session: 'session-closed' },
      { id: 'worker', role: 'исполнитель' },
      { id: 'judge', role: 'приёмщик' },
    ],
  });
  assert.deepEqual(idleFresh.binding, {
    node: 'coordinator',
    session: 'session-closed',
    at: T - HOUR,
    source: 'pin',
    ambiguous: [{ id: 'session-idle', at: T }],
  }, 'без работающей сессии объявление не откатывается');

  /* Работающая есть, но она старше закрытой: «свежее» — это строго больший at. */
  const olderRunning = bind({
    sessions: [
      { id: 'session-closed', at: T - HOUR, running: false },
      { id: 'session-running', at: T - 2 * HOUR, running: true },
    ],
    nodes: [
      { id: 'coordinator', role: 'координатор', session: 'session-closed' },
      { id: 'worker', role: 'исполнитель' },
      { id: 'judge', role: 'приёмщик' },
    ],
  });
  assert.deepEqual(olderRunning.binding, {
    node: 'coordinator',
    session: 'session-closed',
    at: T - HOUR,
    source: 'pin',
    ambiguous: [{ id: 'session-closed', at: T - HOUR }],
  }, 'работающая, но не свежее — не повод откатывать');
});

test('приоритет источников не тронут: метка сильнее устаревшего пина', () => {
  const result = bind({
    sessions: STALE_SESSIONS,
    nodes: STALE_COORDINATOR,
    agents: [{ id: 'session-yesterday', label: 'worker', node: 'worker' }],
  });
  assert.equal(result.binding.source, 'label', 'метка агента по-прежнему сильнее пина');
  assert.equal(result.binding.node, 'worker');
  assert.equal(result.binding.session, 'session-yesterday');
  assert.equal(result.binding.reason, undefined, 'причина отката к метке не приписывается');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('LIVE BINDING FRESH TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
