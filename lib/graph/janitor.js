/**
 * Чтение поля узла janitor (задание 0665) — вынесено из lib/graph.js так же,
 * как поле monitor в 0424. Модуль чистый: только значения на входе и находки
 * на выходе; ни файлов, ни DSH, ни сети.
 *
 * Поле задаёт конфиг уборщика сессий: путь к готовому скрипту уборки, сроки
 * переноса и удаления, режим сухого прогона. Форма проверяется здесь, а
 * существование файла и симлинк — при запуске (lib/janitor-run.js): скрипт
 * может появиться позже, и граф не должен запрещать объявление узла раньше.
 *
 * 0702: кроме абсолютного пути принимается ровно одна стабильная ссылка
 * "plugin:session-gc" — она разрешается в скрипт текущего каталога плагина
 * при каждом запуске и переживает обновления. Для ссылки расширение и
 * существование файла при сохранении не проверяются: файл проверяется при
 * запуске и в проверке узла (lib/node-check.js). Другие токены — ошибка с
 * рецептом: «plugin:…» не выдумывает новых значений.
 *
 * Правило удаления: deleteDays — только явное положительное целое. Отсутствие
 * поля (или null, или пустая строка) значит «узел не удаляет ничего»: ошибка
 * конфига не должна разрешать запись по ошибке.
 *
 * Ошибки называются словами и с адресом поля ({ file, node }): человек правит
 * JSON руками, и «битый janitor» без места правки — тупик. Найденная ошибка не
 * попадает в граф целиком: планировщик не должен работать по половине данных.
 */
import path from 'node:path';
import { isPlainObject, note, text } from './common.js';

/** Расширения, которые запускает node: иначе прогон — просто ошибка рантайма. */
const SCRIPT_EXTENSIONS = Object.freeze(['.mjs', '.js']);

/** Стабильная ссылка на встроенный скрипт уборки: разрешается при каждом запуске. */
export const PLUGIN_SCRIPT = 'plugin:session-gc';

/** Сроки по умолчанию — из заявки tv1 и задания 0664. */
const DAYS_DEFAULT = Object.freeze({ subagentDays: 7, archiveDays: 14, quarantineDays: 7 });

/** Рецепт правки скрипта: один текст на отказы формы скрипта. */
const SCRIPT_FIX = 'Задайте script абсолютным путём к файлу .mjs или .js — например '
  + '"/opt/dsh/session-gc.mjs" — или стабильной ссылкой "plugin:session-gc": она разрешается в скрипт '
  + 'текущего плагина при каждом запуске и переживает обновления. Относительный путь, другой токен '
  + 'и не-JS файл уборщику не годятся.';

/** Положительное целое — срок в днях; строка, дробь и ноль сроком не являются. */
function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

/** Расширение скрипта в нижнем регистре: регистр не важен (.MJS — тоже .mjs). */
function extensionOf(value) {
  return path.extname(value).toLowerCase();
}

/**
 * Сроки переноса (subagentDays, archiveDays, quarantineDays): положительные
 * целые, при отсутствии — умолчание вида. Иное значение — ошибка: «семь дней»
 * строкой не превращается в число молча, иначе опечатка меняла бы срок.
 *
 * @returns значение срока или null, если оно не принято.
 */
function readDaysField(raw, field, fallback, id, file, errors) {
  const value = raw[field];
  if (value === undefined || value === null) return fallback;
  if (!isPositiveInteger(value)) {
    errors.push(note('invalid-janitor-days',
      'у узла «' + id + '» janitor.' + field + ' должен быть положительным целым числом дней, получено '
        + JSON.stringify(value),
      {
        file,
        node: id,
        fix: 'Пишите срок числом: "' + field + '": ' + fallback + ' — сколько дней хранить до переноса по сроку.',
      }));
    return null;
  }
  return value;
}

/**
 * Поле узла janitor: script, deleteDays, subagentDays, archiveDays,
 * quarantineDays и dryRun.
 *
 * @param raw - значение поля janitor как оно пришло из JSON структуры.
 * @param id - id узла (адрес находки).
 * @param file - файл структуры (адрес находки).
 * @returns { janitor, errors }: janitor === null — поле не принято целиком;
 *   ошибки уже в форме note() с file/node.
 */
export function readNodeJanitor(raw, id, file) {
  const errors = [];
  const fail = (code, message, fix) => errors.push(note(code, message, { file, node: id, fix }));
  if (!isPlainObject(raw)) {
    fail('invalid-janitor',
      'у узла «' + id + '» janitor должен быть объектом '
        + '{ script, deleteDays?, subagentDays?, archiveDays?, quarantineDays?, dryRun? }',
      'janitor — один объект со скриптом уборки: { "script": "/абсолютный/путь/уборка.mjs" } '
        + 'или { "script": "plugin:session-gc" }.');
    return { janitor: null, errors };
  }
  const script = text(raw.script);
  if (!script) {
    fail('invalid-janitor-script',
      'у узла «' + id + '» janitor.script должен быть непустой строкой — абсолютным путём к скрипту '
        + 'уборки или ссылкой plugin:session-gc',
      SCRIPT_FIX);
    return { janitor: null, errors };
  }
  /* 0702: ссылка — не путь: существование и расширение проверяются при запуске. */
  if (script === PLUGIN_SCRIPT) {
    return acceptJanitor(raw, script, id, file, errors);
  }
  if (!path.isAbsolute(script)) {
    fail('invalid-janitor-script',
      'у узла «' + id + '» janitor.script должен быть абсолютным путём или ровно строкой '
        + '"plugin:session-gc", получено «' + script + '»',
      SCRIPT_FIX);
    return { janitor: null, errors };
  }
  if (!SCRIPT_EXTENSIONS.includes(extensionOf(script))) {
    fail('invalid-janitor-script',
      'у узла «' + id + '» janitor.script должен указывать на файл .mjs или .js, получено «' + script + '»',
      SCRIPT_FIX);
    return { janitor: null, errors };
  }
  return acceptJanitor(raw, script, id, file, errors);
}

/**
 * Остальные поля конфига после принятого script (путь или стабильная ссылка):
 * deleteDays, сроки и dryRun. Вынесено, чтобы форма скрипта и форма сроков не
 * дублировали проверки при возврате из ссылочной ветки.
 */
function acceptJanitor(raw, script, id, file, errors) {
  const fail = (code, message, fix) => errors.push(note(code, message, { file, node: id, fix }));
  /*
   * deleteDays: пусто/null/'' — поле не задано и в janitor не появляется;
   * положительное целое — задано; иное — ошибка (ноль и строка не удаляют).
   */
  const deleteDays = raw.deleteDays;
  let acceptedDeleteDays = null;
  if (deleteDays !== undefined && deleteDays !== null && deleteDays !== '') {
    if (!isPositiveInteger(deleteDays)) {
      fail('invalid-janitor-delete-days',
        'у узла «' + id + '» janitor.deleteDays должен быть положительным целым числом дней '
          + 'или не задан вовсе, получено ' + JSON.stringify(deleteDays),
        'Пусто в deleteDays — узел ничего не удаляет, только отчёт. Удаление задаётся числом: '
          + '"deleteDays": 30, и --apply появится лишь при "dryRun": false.');
      return { janitor: null, errors };
    }
    acceptedDeleteDays = deleteDays;
  }
  const subagentDays = readDaysField(raw, 'subagentDays', DAYS_DEFAULT.subagentDays, id, file, errors);
  const archiveDays = readDaysField(raw, 'archiveDays', DAYS_DEFAULT.archiveDays, id, file, errors);
  const quarantineDays = readDaysField(raw, 'quarantineDays', DAYS_DEFAULT.quarantineDays, id, file, errors);
  if (errors.length > 0) return { janitor: null, errors };
  /* dryRun: поле не задано — true (первый прогон не пишет); false — запись. */
  let dryRun = true;
  if (raw.dryRun !== undefined) {
    if (typeof raw.dryRun !== 'boolean') {
      fail('invalid-janitor-dry-run',
        'у узла «' + id + '» janitor.dryRun должен быть boolean, получено ' + JSON.stringify(raw.dryRun),
        'Пишите "dryRun": true или false. По умолчанию true — прогон без записи; --apply только при '
          + '"dryRun": false и заданном deleteDays.');
      return { janitor: null, errors };
    }
    dryRun = raw.dryRun;
  }
  return {
    janitor: {
      script,
      ...(acceptedDeleteDays === null ? {} : { deleteDays: acceptedDeleteDays }),
      subagentDays,
      archiveDays,
      quarantineDays,
      dryRun,
    },
    errors,
  };
}
