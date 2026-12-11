/**
 * Задание 0452. Форма и сроки allowlist регресса.
 *
 * Набор доказывает, что список известных провалов
 * docs/subagent-workflow/regress.allowlist.json пригоден для проверки
 * детерминированно, без запуска чужих критериев, без живого графа и без
 * настоящего ~/.dsh:
 *
 * 1. файл разбирается как массив объектов; у каждой записи ровно поля
 *    task, criteria, reason, owner, reviewBy;
 * 2. задача записи существует в docs/tasks и имеет запись приёмки
 *    со status accepted;
 * 3. каждый названный критерий существует в criteria.json этой задачи;
 * 4. reason и owner непустые; criteria — непустой массив строк без повторов;
 * 5. reviewBy — дата не в прошлом и не дальше 30 дней вперёд;
 * 6. повторов пары «задача + критерий» нет.
 *
 * Негативные кейсы строятся на синтетическом каталоге во временном месте:
 * настоящий список не правится. Формат — как у прочих test/*.test.mjs:
 * свои assert-хелперы, строки ok/FAIL, итог OK/FAILED и exit-код.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function moduleDirUrl(url) {
  let p = decodeURIComponent(url.pathname);
  if (process.platform === 'win32' && /^\/[A-Za-z]:/u.test(p)) p = p.slice(1);
  return p;
}

const TEST_DIR = path.dirname(moduleDirUrl(new URL(import.meta.url)));
const ROOT = path.resolve(TEST_DIR, '..');
const ALLOWLIST_REL = path.join('docs', 'subagent-workflow', 'regress.allowlist.json');
const ENTRY_FIELDS = ['criteria', 'owner', 'reason', 'reviewBy', 'task'];
const TASK_ID = /^\d{4}$/u;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const DAY_MS = 86400000;
const MAX_AHEAD_DAYS = 30;

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
    console.log('ok ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.error('FAIL ' + name);
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error) {
  return error && error.message ? error.message : String(error);
}

/** Полночь текущего локального дня в UTC-штампе: сроки сравниваются по дням, не по часам. */
function todayStart(now) {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Разобрать YYYY-MM-DD в UTC-штамп полуночи; null — не дата или неверный календарь. */
function parseDay(value) {
  if (typeof value !== 'string') return null;
  const match = DATE_ONLY.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const stamp = Date.UTC(year, month - 1, day);
  const date = new Date(stamp);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return stamp;
}

function isoDay(stamp) {
  return new Date(stamp).toISOString().slice(0, 10);
}

/**
 * Прочитать задачу из каталога заданий. Только чтение; ничего не запускает.
 * criteria пуст, если criteria.json не читается — это отдельная ошибка.
 */
function loadTask(tasksRoot, task) {
  const loaded = {
    exists: false,
    criteria: null,
    criteriaError: '',
    status: '',
    acceptanceError: '',
  };
  const dir = path.join(tasksRoot, task);
  try {
    loaded.exists = fs.statSync(dir).isDirectory();
  } catch {
    loaded.exists = false;
  }
  if (!loaded.exists) return loaded;

  try {
    const criteria = JSON.parse(fs.readFileSync(path.join(dir, 'criteria.json'), 'utf8'));
    const list = Array.isArray(criteria) ? criteria : (criteria && Array.isArray(criteria.criteria) ? criteria.criteria : null);
    if (!list) throw new Error('нет массива criteria');
    loaded.criteria = new Set(
      list.map((item) => (isPlainObject(item) && typeof item.id === 'string' ? item.id.trim() : '')).filter(Boolean),
    );
  } catch (error) {
    loaded.criteriaError = messageOf(error);
  }

  try {
    const acceptance = JSON.parse(fs.readFileSync(path.join(dir, 'acceptance.json'), 'utf8'));
    loaded.status = isPlainObject(acceptance) && typeof acceptance.status === 'string' ? acceptance.status : '';
  } catch (error) {
    loaded.acceptanceError = messageOf(error);
  }
  return loaded;
}

/**
 * Сверить allowlist по правилам задания. Только читает переданное дерево.
 * Пустой errors — список пригоден.
 */
function inspect({ root, text, now = new Date() }) {
  const errors = [];
  const fail = (code, message) => errors.push({ code, message });
  let parsed;
  try {
    parsed = JSON.parse(String(text).replace(/^\uFEFF/u, ''));
  } catch (error) {
    fail('allowlist-json', 'allowlist не является JSON: ' + messageOf(error));
    return { errors, entries: [] };
  }
  if (!Array.isArray(parsed)) {
    fail('allowlist-shape', 'ожидался массив записей, получено ' + (isPlainObject(parsed) ? 'объект' : typeof parsed));
    return { errors, entries: [] };
  }

  const tasksRoot = path.join(root, 'docs', 'tasks');
  const today = todayStart(now);
  const seenPairs = new Set();
  const taskCache = new Map();

  parsed.forEach((entry, index) => {
    const label = 'запись #' + (index + 1);
    if (!isPlainObject(entry)) {
      fail('entry-shape', label + ': ожидался объект');
      return;
    }
    const keys = Object.keys(entry).sort();
    if (keys.length !== ENTRY_FIELDS.length || keys.some((key, at) => key !== ENTRY_FIELDS[at])) {
      fail('entry-fields', label + ': поля ' + JSON.stringify(keys) + ', ожидались ' + JSON.stringify(ENTRY_FIELDS));
    }

    const task = typeof entry.task === 'string' ? entry.task.trim() : '';
    const taskValid = TASK_ID.test(task);
    if (!taskValid) {
      fail('task-id', label + ': task обязан быть номером из 4 цифр, получено ' + JSON.stringify(entry.task));
    }

    let loaded = null;
    if (taskValid) {
      if (!taskCache.has(task)) taskCache.set(task, loadTask(tasksRoot, task));
      loaded = taskCache.get(task);
      if (!loaded.exists) {
        fail('task-unknown', label + ': задача ' + task + ' отсутствует в docs/tasks');
      } else {
        if (loaded.criteriaError) {
          fail('task-criteria', label + ': criteria.json задачи ' + task + ' не читается: ' + loaded.criteriaError);
        }
        if (loaded.status !== 'accepted') {
          const why = loaded.acceptanceError
            ? 'acceptance.json не читается: ' + loaded.acceptanceError
            : 'status=' + JSON.stringify(loaded.status || null);
          fail('task-not-accepted', label + ': у задачи ' + task + ' нет принятой записи приёмки (' + why + ')');
        }
      }
    }

    const criteria = Array.isArray(entry.criteria) ? entry.criteria : null;
    const criterionIds = [];
    if (criteria === null || criteria.length === 0) {
      fail('criteria-empty', label + ': criteria обязан быть непустым массивом ID');
    } else {
      const local = new Set();
      criteria.forEach((value) => {
        const id = typeof value === 'string' ? value.trim() : '';
        if (id === '') {
          fail('criteria-item', label + ': критерий обязан быть непустой строкой, получено ' + JSON.stringify(value));
          return;
        }
        if (local.has(id)) {
          fail('criteria-duplicate', label + ': критерий ' + id + ' повторён внутри записи');
          return;
        }
        local.add(id);
        criterionIds.push(id);
      });
    }

    if (criterionIds.length > 0 && loaded && loaded.exists && loaded.criteria) {
      for (const id of criterionIds) {
        if (!loaded.criteria.has(id)) {
          fail('criterion-unknown', label + ': критерия ' + id + ' нет в criteria.json задачи ' + task);
        }
      }
    }

    const reason = typeof entry.reason === 'string' ? entry.reason.trim() : '';
    if (reason === '') fail('reason-empty', label + ': reason пуст — молчаливое подавление запрещено');
    const owner = typeof entry.owner === 'string' ? entry.owner.trim() : '';
    if (owner === '') fail('owner-empty', label + ': owner пуст — запись осталась бы без владельца');

    const reviewBy = parseDay(entry.reviewBy);
    if (reviewBy === null) {
      fail('reviewby-format', label + ': reviewBy не дата YYYY-MM-DD: ' + JSON.stringify(entry.reviewBy));
    } else {
      const left = Math.round((reviewBy - today) / DAY_MS);
      if (left < 0) {
        fail('reviewby-past', label + ': reviewBy ' + isoDay(reviewBy) + ' уже в прошлом');
      } else if (left > MAX_AHEAD_DAYS) {
        fail('reviewby-far', label + ': reviewBy ' + isoDay(reviewBy) + ' дальше ' + MAX_AHEAD_DAYS + ' дней вперёд');
      }
    }

    if (taskValid) {
      for (const id of criterionIds) {
        const pair = task + '/' + id;
        if (seenPairs.has(pair)) {
          fail('pair-duplicate', label + ': пара «задача + критерий» ' + pair + ' повторена');
        } else {
          seenPairs.add(pair);
        }
      }
    }
  });

  return { errors, entries: parsed };
}

function codesOf(result) {
  return result.errors.map((item) => item.code);
}

function assertCode(result, code, label) {
  assert.ok(
    codesOf(result).includes(code),
    label + ': ожидался код ' + code + ', получено ' + JSON.stringify(result.errors),
  );
}

function assertClean(result, label) {
  assert.deepEqual(result.errors, [], label + ': ' + JSON.stringify(result.errors));
}

function inspectRepo() {
  const file = path.join(ROOT, ALLOWLIST_REL);
  assert.ok(fs.existsSync(file), 'нет ' + ALLOWLIST_REL);
  return inspect({ root: ROOT, text: fs.readFileSync(file, 'utf8') });
}

/* ---------------------- репозиторий: положительные ----------------------- */

test('0452: allowlist — массив объектов ровно с полями task, criteria, reason, owner, reviewBy', () => {
  const result = inspectRepo();
  const shape = result.errors.filter((item) => (
    item.code === 'allowlist-json'
      || item.code === 'allowlist-shape'
      || item.code === 'entry-shape'
      || item.code === 'entry-fields'
  ));
  assert.deepEqual(shape, [], 'форма записей расходится с заданием: ' + JSON.stringify(shape));
  assert.ok(result.entries.length > 0, 'список известных провалов пуст');
});

test('0452: задачи записей существуют в docs/tasks и имеют status accepted', () => {
  const result = inspectRepo();
  const problems = result.errors.filter((item) => (
    item.code === 'task-id' || item.code === 'task-unknown' || item.code === 'task-criteria' || item.code === 'task-not-accepted'
  ));
  assert.deepEqual(problems, [], 'записи ссылаются на непринятые или отсутствующие задачи: ' + JSON.stringify(problems));
});

test('0452: каждый названный критерий есть в criteria.json своей задачи', () => {
  const result = inspectRepo();
  const problems = result.errors.filter((item) => item.code === 'criterion-unknown');
  assert.deepEqual(problems, [], 'в записях названы несуществующие критерии: ' + JSON.stringify(problems));
});

test('0452: reason и owner непустые, criteria — непустой массив без повторов', () => {
  const result = inspectRepo();
  const problems = result.errors.filter((item) => (
    item.code === 'reason-empty'
      || item.code === 'owner-empty'
      || item.code === 'criteria-empty'
      || item.code === 'criteria-item'
      || item.code === 'criteria-duplicate'
  ));
  assert.deepEqual(problems, [], 'поля причины/владельца/критериев заполнены неверно: ' + JSON.stringify(problems));
});

test('0452: reviewBy не в прошлом и не дальше 30 дней вперёд', () => {
  const result = inspectRepo();
  const problems = result.errors.filter((item) => (
    item.code === 'reviewby-format' || item.code === 'reviewby-past' || item.code === 'reviewby-far'
  ));
  assert.deepEqual(problems, [], 'сроки пересмотра нарушены: ' + JSON.stringify(problems));
});

test('0452: повторов пары «задача + критерий» нет', () => {
  const result = inspectRepo();
  const problems = result.errors.filter((item) => item.code === 'pair-duplicate');
  assert.deepEqual(problems, [], 'пара «задача + критерий» повторена: ' + JSON.stringify(problems));
});

/* ------------------ синтетика: контроль и негативные -------------------- */

const DEFAULT_TASKS = { '0001': { criteria: ['C1', 'C2'], status: 'accepted' } };

/** Запись для синтетики: срок по умолчанию — послезавтра, чтобы не зависеть от часа прогона. */
function entry(overrides = {}) {
  return {
    task: '0001',
    criteria: ['C1'],
    reason: 'предсуществующий провал: подтверждён прогоном на c598ebc и текущем HEAD',
    owner: 'coordinator',
    reviewBy: isoDay(todayStart(new Date()) + 2 * DAY_MS),
    ...overrides,
  };
}

/**
 * Построить временный корень: docs/tasks/<id> с criteria.json и acceptance.json,
 * а также docs/subagent-workflow/regress.allowlist.json. Только файлы, без прогонов.
 */
function makeFixture({ entries, raw, tasks = DEFAULT_TASKS } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0452-allowlist-'));
  for (const [task, spec] of Object.entries(tasks)) {
    const dir = path.join(root, 'docs', 'tasks', task);
    fs.mkdirSync(dir, { recursive: true });
    if (spec.criteria !== null) {
      fs.writeFileSync(
        path.join(dir, 'criteria.json'),
        JSON.stringify({ task, criteria: spec.criteria.map((id) => ({ id, command: 'true', expect: { exitCode: 0 } })) }, null, 2) + '\n',
      );
    }
    if (spec.status !== null) {
      fs.writeFileSync(path.join(dir, 'acceptance.json'), JSON.stringify({ version: 1, task, status: spec.status }, null, 2) + '\n');
    }
  }
  const text = raw !== undefined ? raw : JSON.stringify(entries, null, 2) + '\n';
  const file = path.join(root, ALLOWLIST_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return {
    root,
    text,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function withFixture(options, body) {
  const item = makeFixture(options);
  try {
    return body(item);
  } finally {
    item.cleanup();
  }
}

test('0452: синтетика — согласованный список без ошибок', () => {
  withFixture({ entries: [entry()] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertClean(result, 'согласованный синтетический allowlist');
  });
});

test('0452: синтетика — верхний уровень не массив, ошибка', () => {
  withFixture({ raw: JSON.stringify({ entries: [entry()] }, null, 2) + '\n' }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'allowlist-shape', 'объект вместо массива');
  });
});

test('0452: синтетика — сломанный JSON, ошибка', () => {
  withFixture({ raw: '{ not json' }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'allowlist-json', 'нечитаемый файл');
  });
});

test('0452: синтетика — лишнее поле записи, ошибка', () => {
  withFixture({ entries: [{ ...entry(), note: 'лишнее' }] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'entry-fields', 'поле note не из формы');
  });
});

test('0452: синтетика — пропущено поле owner, ошибка', () => {
  const { owner, ...broken } = entry();
  withFixture({ entries: [broken] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'entry-fields', 'запись без owner');
  });
});

test('0452: синтетика — запись не объект, ошибка', () => {
  withFixture({ raw: JSON.stringify([entry(), 'запись'], null, 2) + '\n' }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'entry-shape', 'строка вместо объекта');
  });
});

test('0452: синтетика — задача записи отсутствует в docs/tasks, ошибка', () => {
  withFixture({ entries: [entry({ task: '0099' })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'task-unknown', 'задача 0099 не создана');
  });
});

test('0452: синтетика — у задачи нет принятой записи приёмки, ошибка', () => {
  withFixture({
    entries: [entry()],
    tasks: { '0001': { criteria: ['C1', 'C2'], status: 'rejected' } },
  }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'task-not-accepted', 'acceptance.json со status rejected');
  });
});

test('0452: синтетика — назван несуществующий критерий задачи, ошибка', () => {
  withFixture({ entries: [entry({ criteria: ['C7'] })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'criterion-unknown', 'критерия C7 нет в criteria.json');
  });
});

test('0452: синтетика — пустая причина, ошибка', () => {
  withFixture({ entries: [entry({ reason: '   ' })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'reason-empty', 'reason из пробелов');
  });
});

test('0452: синтетика — пустой владелец, ошибка', () => {
  withFixture({ entries: [entry({ owner: '' })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'owner-empty', 'owner пуст');
  });
});

test('0452: синтетика — пустой criteria, ошибка', () => {
  withFixture({ entries: [entry({ criteria: [] })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'criteria-empty', 'criteria=[]');
  });
});

test('0452: синтетика — нестроковый критерий, ошибка', () => {
  withFixture({ entries: [entry({ criteria: [42] })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'criteria-item', 'критерий числом');
  });
});

test('0452: синтетика — повтор критерия внутри записи, ошибка', () => {
  withFixture({ entries: [entry({ criteria: ['C1', 'C1'] })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'criteria-duplicate', 'C1 дважды в одной записи');
  });
});

test('0452: синтетика — reviewBy в прошлом, ошибка', () => {
  withFixture({ entries: [entry({ reviewBy: isoDay(todayStart(new Date()) - DAY_MS) })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'reviewby-past', 'вчерашняя дата');
  });
});

test('0452: синтетика — reviewBy дальше 30 дней, ошибка', () => {
  withFixture({ entries: [entry({ reviewBy: isoDay(todayStart(new Date()) + 31 * DAY_MS) })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'reviewby-far', 'дата +31 день');
  });
});

test('0452: синтетика — reviewBy не дата, ошибка', () => {
  withFixture({ entries: [entry({ reviewBy: '12.12.2026' })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'reviewby-format', 'дата в формате DD.MM.YYYY');
  });
});

test('0452: синтетика — повтор пары «задача + критерий», ошибка', () => {
  withFixture({ entries: [entry(), entry({ reason: 'вторая запись' })] }, (item) => {
    const result = inspect({ root: item.root, text: item.text });
    assertCode(result, 'pair-duplicate', '0001/C1 дважды');
  });
});

/* --------------------------------- итог ---------------------------------- */

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const detail = messageOf(failure.error);
  console.error('  ' + detail.split('\n').join('\n  '));
}
console.log('REGRESS ALLOWLIST TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
