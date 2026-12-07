import path from 'node:path';

/**
 * The text a woken session receives: where the files are, whose they are, what to do.
 *
 * Several messages for the same addressee in one pass become ONE wake: five separate
 * wake-ups for five files is noise, not attention.
 */
export function wakeText(input, boxDir) {
  const items = Array.isArray(input) ? input : [{ message: input, boxDir }];
  if (items.length === 0) return '';
  if (items.length === 1) {
    const { message } = items[0];
    const relative = path.relative(items[0].boxDir, message.file).split(path.sep).join('/');
    const subject = message.subject ? '\nТема: ' + message.subject : '';
    /*
     * Приглашение — не письмо переписки, а приглашение подключиться (задание 0020).
     * Пока папка не принята, единственный правильный ответ — join или decline, и
     * сделать это можно только по Box из шапки: путь ящика не выводится из метки.
     */
    if (String(message.status || '').toLowerCase() === 'invitation') {
      return [
        'Приглашение в папку обмена: ' + relative,
        'From: ' + message.from + ' → To: ' + message.to + ', статус invitation',
        'Date: ' + message.date + subject,
        'Файл: ' + message.file.split(path.sep).join('/'),
        'Откройте файл и возьмите из шапки Box: абсолютный путь ящика. Принять папку — action=join',
        '(id папки, box — путь из письма, participants и orchestrator из структуры), отказаться — action=decline.',
        'Квитанция принятия ссылается на контракт (Ref) и несёт Session: <id своей сессии>.',
      ].join('\n');
    }
    return [
      'Новое сообщение в обмене: ' + relative,
      'From: ' + message.from + ' → To: ' + message.to + (message.status ? ', статус ' + message.status : ''),
      'Date: ' + message.date + subject,
      'Файл: ' + message.file.split(path.sep).join('/'),
      'Откройте файл. Если Status: request или question — ответьте ОДНИМ письмом Status: answer в ту же',
      'ветку по Reply-To. Если Status: answer или ack — прочитайте и ничего не пишите:',
      'ответ новых писем не порождает, а подтверждение только закрывает договорённость.',
      'В шапке ответа обязательно указывайте Session: <id своей сессии>; сторону определяют по Session,',
      'а не по подписи From. Не выдавайте себя за другую сторону: подписывайтесь тем воркспейсом,',
      'в чьей папке работаете.',
    ].join('\n');
  }
  const lines = ['Новые сообщения в обмене: ' + items.length];
  for (const item of items) {
    const relative = path.relative(item.boxDir, item.message.file).split(path.sep).join('/');
    lines.push('- ' + relative + ' — From: ' + item.message.from + ' → To: ' + item.message.to
      + (item.message.status ? ', статус ' + item.message.status : '') + ', ' + item.message.date
      + (item.backlog ? ', backlog' : '')
      + (item.message.subject ? ' — ' + item.message.subject : ''));
  }
  for (const item of items) lines.push('Файл: ' + item.message.file.split(path.sep).join('/'));
  lines.push('Откройте файлы. На request/question — по одному письму Status: answer в ту же ветку; '
    + 'на answer и ack — только прочитать, новых писем не писать.');
  lines.push('В каждом ответе указывайте Session: <id своей сессии> — сторону определяют по нему, а не по From.');
  return lines.join('\n');
}

/**
 * Решение о пробуждении спящего адресата — одна функция с источником (задание 0150).
 *
 * Порядок сильнее удобства: конфиг плагина (boolean) → переменная окружения →
 * текст профиля → дефолт. Дефолт — ВКЛЮЧЕНО: пробуждение объявлено возможностью
 * структуры (0111), а не экспериментом; молчаливое false делало узлы глухими, и
 * письмо ждало ручного вмешательства (решение D1).
 *
 * Источник возвращается всегда (config|env|profile|default): тишина без причины
 * неотличима от потери (0048), поэтому наблюдатель пишет его в журнал старта.
 *
 * @param {object} input
 * @param {object} [input.config] — конфиг плагина; wakeSpawn boolean главнее всего.
 * @param {object} [input.env] — окружение; по умолчанию process.env.
 * @param {string} [input.profileText] — текст профиля (cordis.patch.yml).
 * @returns {{ enabled: boolean, source: 'config'|'env'|'profile'|'default' }}
 */
export function resolveWakeSpawn(input = {}) {
  const options = input && typeof input === 'object' ? input : {};
  const config = options.config && typeof options.config === 'object' ? options.config : {};
  if (typeof config.wakeSpawn === 'boolean') {
    return { enabled: config.wakeSpawn, source: 'config' };
  }
  const env = options.env && typeof options.env === 'object'
    ? options.env
    : (typeof process !== 'undefined' && process.env ? process.env : {});
  const fromEnv = wakeFlagFromEnv(env);
  if (fromEnv !== null) return { enabled: fromEnv, source: 'env' };
  const fromProfile = wakeFlagFromProfile(options.profileText);
  if (fromProfile !== null) return { enabled: fromProfile, source: 'profile' };
  return { enabled: true, source: 'default' };
}

/** Имя переменной окружения, которой заказчик выключает пробуждение (задание 0150). */
export const WAKE_SPAWN_ENV = 'PG_PROJECT_GRAPH_WAKE_SPAWN';

/** Прежнее имя того же аварийного стопа: привычка до 0150 не должна ослепнуть. */
const WAKE_SPAWN_ENV_LEGACY = 'PG_WAKE_SPAWN';

/** 0/false/off — выключено, 1/true/on — включено; иное значение ничего не решает. */
function wakeFlagOf(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  if (text === '0' || text === 'false' || text === 'off') return false;
  if (text === '1' || text === 'true' || text === 'on') return true;
  return null;
}

/** Значение env-переключателя; регистр имени не важен (Windows-окружение). */
function wakeFlagFromEnv(env) {
  const source = env && typeof env === 'object' ? env : {};
  const keys = Object.keys(source);
  for (const name of [WAKE_SPAWN_ENV, WAKE_SPAWN_ENV_LEGACY]) {
    const key = keys.find((item) => String(item).toLowerCase() === name.toLowerCase());
    if (key === undefined) continue;
    const flag = wakeFlagOf(source[key]);
    if (flag !== null) return flag;
  }
  return null;
}

/** Строка wakeSpawn: true|false внутри блока нашего плагина; чужие блоки не решают. */
function wakeFlagFromProfile(profileText) {
  const text = typeof profileText === 'string' ? profileText : '';
  if (!text.trim()) return null;
  const lines = text.split(/\r?\n/u);
  const blockStart = lines.findIndex((line) => /^\s*(?:(?:-\s*)?(?:id|name)\s*:\s*['"]?dsh-project-graph['"]?|dsh-project-graph\s*:)\s*(?:#.*)?$/iu.test(line));
  if (blockStart === -1) return null;
  const indent = (lines[blockStart].match(/^\s*/u) || [''])[0].length;
  for (let index = blockStart + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const lineIndent = (line.match(/^\s*/u) || [''])[0].length;
    /* Блок кончается на следующем элементе списка или строке верхнего уровня. */
    if (lineIndent <= indent) break;
    const match = /^\s*wakeSpawn\s*:\s*(true|false)\s*(?:#.*)?$/iu.exec(line);
    if (match) return match[1].toLowerCase() === 'true';
  }
  return null;
}
