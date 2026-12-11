#!/usr/bin/env node
/**
 * 0471: проверка постановки задания ДО замка (до `task-hash --write`).
 *
 * Семь правил из docs/GUIDE-task-issue.md:
 *   1) каждый путь allowedPaths покрыт хотя бы одним критерием (covers);
 *   2) в allowedPaths/covers нет каталога чужого задания;
 *   3) mustPass красного проходит в одноразовом worktree на базовом коммите
 *      (worktree поднимается здесь и удаляется даже при ошибке);
 *   4) файл из allowedPaths у предела размера (сторож 1000 строк) — предупреждение;
 *   5) каждая команда критерия существует и синтаксически запускается;
 *   6) блок CRITERIA в task.md совпадает с criteria.json;
 *   7) защищённые файлы criteria.lock актуальны относительно дерева;
 *   8) каждый критерий классифицирован в redExpect (mustFail или mustPass).
 *
 * Инструмент только читает репозиторий; worktree — во временном каталоге.
 * Коды: 0 — ошибок нет (предупреждения не валят), 1 — есть ошибки, 2 — аргументы.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LIMIT = 1000;
const SIZE_HEADROOM = 25;
const CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const ALLOWLIST = 'docs/size-guard.allowlist.json';

class ArgError extends Error {}

function usage() {
  console.error('Использование: node tools/task-issue-check.mjs --task docs/tasks/<id> [--repo <dir>] [--json]');
  console.error('  --task   каталог задания (обязательно)');
  console.error('  --repo   корень репозитория (по умолчанию найден от задания)');
  console.error('  --json   находки в JSON');
  console.error('  --help   эта справка');
}

function parseArgs(argv) {
  const args = { task: '', repo: '', json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { args.help = true; continue; }
    if (arg === '--json') { args.json = true; continue; }
    const key = ['--task', '--repo'].find((name) => arg === name || arg.startsWith(name + '='));
    if (!key) throw new ArgError('неизвестный аргумент: ' + arg);
    const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[index + 1];
    if (!value || value.startsWith('--')) throw new ArgError(key + ' требует значение');
    if (!arg.includes('=')) index += 1;
    if (key === '--task') args.task = value;
    else args.repo = value;
  }
  if (!args.help && !args.task) throw new ArgError('--task обязателен');
  return args;
}

/* ------------------------------------------------------------------ */
/* Чтение контракта                                                    */
/* ------------------------------------------------------------------ */

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readJson(file) {
  const text = readText(file);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseTaskMeta(text) {
  const start = String(text || '').indexOf('<!-- TASK-META');
  if (start < 0) return null;
  const open = text.indexOf('{', start);
  const end = text.indexOf('-->', open);
  if (open < 0 || end < 0) return null;
  try {
    return JSON.parse(text.slice(open, end));
  } catch {
    return null;
  }
}

function extractCriteriaBlock(text) {
  const begin = String(text || '').indexOf('<!-- CRITERIA:BEGIN -->');
  const finish = String(text || '').indexOf('<!-- CRITERIA:END -->');
  if (begin < 0 || finish < begin) return null;
  return text.slice(begin + '<!-- CRITERIA:BEGIN -->'.length, finish);
}

function parseCriteriaRows(block) {
  const rows = [];
  for (const line of String(block || '').split(/\r?\n/u)) {
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.length < 4 || cells[1] === 'ID' || /^-+$/u.test(cells[1])) continue;
    const command = /`([^`]+)`/u.exec(line);
    rows.push({ id: cells[1], command: command ? command[1].trim() : cells[2].replace(/\s+/gu, ' ').trim() });
  }
  return rows;
}

function repoOf(taskDir) {
  const result = spawnSync('git', ['-C', taskDir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

function normalizePath(value) {
  return String(value || '').replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
}

function globRegex(pattern) {
  const raw = normalizePath(pattern);
  let source = '^';
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === '*' && raw[index + 1] === '*') {
      if (raw[index + 2] === '/') {
        source += '(?:.*/)?';
        index += 2;
      } else {
        source += '.*';
        index += 1;
      }
      continue;
    }
    if (char === '*') { source += '[^/]*'; continue; }
    if (char === '?') { source += '[^/]'; continue; }
    source += char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  }
  return new RegExp(source + '$', 'u');
}

function globMatch(value, pattern) {
  try {
    return globRegex(pattern).test(normalizePath(value));
  } catch {
    return false;
  }
}

/** Покрывает ли шаблон covers весь allowed (для /** — префикс, для файла — совпадение). */
function patternCovers(cover, allowed) {
  const pattern = normalizePath(cover);
  const target = normalizePath(allowed);
  if (pattern === target) return true;
  if (!target.includes('*') && !target.includes('?')) return globMatch(target, pattern);
  if (!pattern.includes('*') && !pattern.includes('?')) return false;
  if (pattern.endsWith('/**')) {
    const base = pattern.slice(0, -3);
    return target === base + '/**' || target === base || target.startsWith(base + '/');
  }
  if (pattern.endsWith('/*')) {
    const base = pattern.slice(0, -2);
    return target === base + '/*' || target.startsWith(base + '/');
  }
  return false;
}

function finding(severity, code, rule, task, message, price) {
  return { severity, code, rule: 'rule-' + rule, task, message, price };
}

/* ------------------------------------------------------------------ */
/* Правила                                                             */
/* ------------------------------------------------------------------ */

function checkCoverage(meta, criteria, task) {
  const findings = [];
  const allowed = Array.isArray(meta.allowedPaths) ? meta.allowedPaths : [];
  const covers = criteria.flatMap((item) => (Array.isArray(item.covers) ? item.covers : []));
  for (const entry of allowed) {
    if (!covers.some((cover) => patternCovers(cover, entry))) {
      findings.push(finding('error', 'uncovered-path', 1, task,
        'allowedPaths: «' + entry + '» не покрыт ни одним критерием (covers) — verify откажет «изменённый файл не покрыт»',
        'перевыпуск или правка контракта до замка; цена ≈1 цикл (≈1 час)'));
    }
  }
  return findings;
}

function checkForeignPaths(meta, criteria, task, ownId) {
  const findings = [];
  const all = [...(Array.isArray(meta.allowedPaths) ? meta.allowedPaths : []),
    ...criteria.flatMap((item) => (Array.isArray(item.covers) ? item.covers : []))];
  const seen = new Set();
  for (const entry of all) {
    const match = /(?:^|\/)docs\/tasks\/([^/]+)\//u.exec(normalizePath(entry) + '/');
    if (!match || match[1] === ownId || seen.has(entry)) continue;
    seen.add(entry);
    findings.push(finding('error', 'foreign-task-path', 2, task,
      'путь «' + entry + '» ведёт в каталог чужого задания docs/tasks/' + match[1] + '/**',
      'мёртвые артефакты чужой задачи станут «изменёнными без покрытия»; перевыпуск ≈1 час'));
  }
  return findings;
}

function resolveCommit(repo, base) {
  const ref = String(base || 'HEAD').trim() || 'HEAD';
  const result = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', ref + '^{commit}'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

function runWorktree(repo, base, mustPass, criteria) {
  const findings = [];
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'task-issue-wt-'));
  const worktree = path.join(tempRoot, 'wt');
  let added = false;
  try {
    const commit = resolveCommit(repo, base);
    if (!commit) {
      findings.push(finding('error', 'worktree-failed', 3, '', 'базовый коммит «' + base + '» не найден',
        'красный прогон не сможет поднять worktree; перевыпуск ≈1 цикл'));
      return findings;
    }
    const add = spawnSync('git', ['-C', repo, 'worktree', 'add', '--detach', worktree, commit],
      { encoding: 'utf8', timeout: 120000 });
    if (add.status !== 0) {
      findings.push(finding('error', 'worktree-failed', 3, '',
        'не удалось поднять worktree на ' + commit.slice(0, 12) + ': ' + String(add.stderr || '').trim().slice(0, 200),
        'предпроверка красного не выполнится; перевыпуск ≈1 цикл'));
      return findings;
    }
    added = true;
    const env = { ...process.env, DSH_PROJECT_GRAPH_STORE: path.join(tempRoot, 'store') };
    for (const id of mustPass) {
      const criterion = criteria.find((item) => item.id === id);
      if (!criterion) {
        findings.push(finding('error', 'red-mustpass-failed', 3, String(id || ''),
          'mustPass называет критерий ' + String(id) + ', которого нет в criteria.json',
          'красный прогон упадёт до работы исполнителя; перевыпуск ≈1 час'));
        continue;
      }
      const result = spawnSync(criterion.command, {
        shell: true, cwd: worktree, env, encoding: 'utf8', timeout: criterion.timeoutMs || 180000,
      });
      if (result.status !== 0) {
        const tail = (String(result.stdout || '') + ' ' + String(result.stderr || '')).replace(/\s+/gu, ' ').trim().slice(-240);
        findings.push(finding('error', 'red-mustpass-failed', 3, String(id),
          'mustPass ' + id + ' («' + criterion.command + '») красный в worktree на базе: ' + tail,
          'предпроверка красного не даст замок; перевыпуск/правка контракта ≈1 цикл'));
      }
    }
  } finally {
    if (added) {
      spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', worktree], { encoding: 'utf8', timeout: 120000 });
      spawnSync('git', ['-C', repo, 'worktree', 'prune'], { encoding: 'utf8', timeout: 30000 });
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* уборка не должна скрывать находки */
    }
  }
  return findings;
}

function sizeLimitOf(repo, file) {
  const allowlist = readJson(path.join(repo, ALLOWLIST));
  const map = new Map();
  if (allowlist && Array.isArray(allowlist.entries)) {
    for (const entry of allowlist.entries) {
      if (entry && typeof entry.file === 'string' && Number.isFinite(entry.lines)) {
        map.set(normalizePath(entry.file), entry.lines);
      }
    }
  }
  const key = normalizePath(file);
  return map.has(key) ? map.get(key) : LIMIT;
}

function countLines(text) {
  return String(text).split(/\r?\n/u).length;
}

function checkSizes(repo, meta, task) {
  const findings = [];
  const allowed = Array.isArray(meta.allowedPaths) ? meta.allowedPaths : [];
  for (const entry of allowed) {
    const relative = normalizePath(entry);
    if (relative.includes('*') || relative.includes('?')) continue;
    if (!CODE_EXTENSIONS.has(path.extname(relative))) continue;
    if (!(relative.startsWith('lib/') || relative.startsWith('tools/') || relative === 'client.js')) continue;
    const text = readText(path.join(repo, relative));
    if (text === null) continue;
    const limit = sizeLimitOf(repo, relative);
    const lines = countLines(text);
    const headroom = limit - lines;
    if (headroom >= SIZE_HEADROOM) continue;
    findings.push(finding('warning', 'size-headroom', 4, task,
      relative + ': ' + lines + ' строк из ' + limit + ' — остаток ' + headroom
        + '; правка неизбежно упрётся в лимит — планируй новый модуль в allowedPaths',
      'новый модуль; иначе перевыпуск ≈1 час (0451 → 0465 → 0466)'));
  }
  return findings;
}

function splitCommand(command) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|([^\s]+)/gu;
  let match = re.exec(String(command || ''));
  while (match) {
    tokens.push(match[1] !== undefined ? match[1] : (match[2] !== undefined ? match[2] : match[3]));
    match = re.exec(String(command || ''));
  }
  return tokens;
}

/** 0477: каждый критерий обязан быть в redExpect.mustFail или mustPass. */
function checkClassified(criteriaDoc, criteria, task) {
  const red = criteriaDoc && criteriaDoc.redExpect && typeof criteriaDoc.redExpect === 'object'
    ? criteriaDoc.redExpect : {};
  const classed = new Set([...(Array.isArray(red.mustFail) ? red.mustFail : []),
    ...(Array.isArray(red.mustPass) ? red.mustPass : [])].map(String));
  const missing = criteria.map((item) => String(item.id || '')).filter((id) => id && !classed.has(id));
  if (missing.length === 0) return [];
  return [finding('error', 'unclassified-criterion', 8, task,
    'критерии не классифицированы в redExpect (ни mustFail, ни mustPass): ' + missing.join(', '),
    'красный прогон откажет после red.json, а перезамок запрещён — перевыпуск ≈1 час')];
}

/** 0477: файл создаётся заданием? allowedPaths задаёт границу, а не догадка. */
function allowedFileOf(repo, file, allowedPaths) {
  const relative = path.relative(repo, file).split(path.sep).join('/');
  return (Array.isArray(allowedPaths) ? allowedPaths : []).some((entry) => globMatch(relative, entry));
}

/** 0477: красный ждёт именно Cannot find module для этого критерия. */
function expectsMissingModule(redExpect, id) {
  const red = redExpect && typeof redExpect === 'object' ? redExpect : {};
  const reasons = red.reasons && typeof red.reasons === 'object' ? red.reasons : {};
  return (Array.isArray(red.mustFail) ? red.mustFail : []).map(String).includes(String(id))
    && /Cannot find module/u.test(String(reasons[id] || ''));
}

function checkCommands(repo, criteria, task, allowedPaths, redExpect) {
  const findings = [];
  for (const criterion of criteria) {
    const cwd = criterion.cwd || '.';
    const cwdDir = path.resolve(repo, cwd);
    if (!fs.existsSync(cwdDir) || !fs.statSync(cwdDir).isDirectory()) {
      findings.push(finding('error', 'broken-command', 7, String(criterion.id || ''),
        'критерий ' + criterion.id + ': каталог cwd «' + cwd + '» не существует',
        'verify упадёт «нет каталога»; перевыпуск ≈1 цикл'));
      continue;
    }
    const tokens = splitCommand(criterion.command);
    if (tokens.length === 0) {
      findings.push(finding('error', 'broken-command', 7, String(criterion.id || ''),
        'критерий ' + criterion.id + ': пустая команда', 'verify нечего запускать; перевыпуск ≈1 цикл'));
      continue;
    }
    const program = tokens[0];
    if (program === 'node' || program === 'node.exe') {
      const script = tokens.slice(1).find((token) => !token.startsWith('-'));
      if (!script) continue;
      const file = path.resolve(cwdDir, script);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        /* 0477: новый файл из allowedPaths — не битый путь, а работа впереди. */
        if (allowedFileOf(repo, file, allowedPaths) && expectsMissingModule(redExpect, criterion.id)) {
          findings.push(finding('warning', 'broken-command', 7, String(criterion.id || ''),
            'критерий ' + criterion.id + ': файл «' + script + '» ещё не создан, но входит в allowedPaths',
            'файл появится в работе; красный прогон ожидает Cannot find module'));
          continue;
        }
        findings.push(finding('error', 'broken-command', 7, String(criterion.id || ''),
          'критерий ' + criterion.id + ': файл «' + script + '» не найден и не входит в allowedPaths',
          'verify упадёт «Cannot find module»; перевыпуск/правка ≈1 цикл'));
        continue;
      }
      const syntax = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 15000 });
      if (syntax.status !== 0) {
        findings.push(finding('error', 'broken-command', 7, String(criterion.id || ''),
          'критерий ' + criterion.id + ': «' + script + '» не разбирается node: '
            + String(syntax.stderr || '').trim().split(/\r?\n/u)[0],
          'verify упадёт на синтаксисе; перевыпуск ≈1 цикл'));
      }
      continue;
    }
    const check = program.includes('/')
      ? { status: fs.existsSync(path.resolve(cwdDir, program)) ? 0 : 1 }
      : spawnSync('sh', ['-c', 'command -v ' + JSON.stringify(program)], { encoding: 'utf8', timeout: 10000 });
    if (check.status !== 0) {
      findings.push(finding('error', 'broken-command', 7, String(criterion.id || ''),
        'критерий ' + criterion.id + ': программа «' + program + '» не найдена',
        'verify упадёт «command not found»; перевыпуск ≈1 цикл'));
    }
  }
  return findings;
}

function checkProseDrift(taskText, criteria, task) {
  const block = extractCriteriaBlock(taskText);
  if (block === null) {
    return [finding('error', 'criteria-prose-drift', 6, task,
      'в task.md нет блока <!-- CRITERIA:BEGIN -->/<!-- CRITERIA:END -->',
      'исполнитель не увидит критериев; перевыпуск/правка до замка ≈1 цикл')];
  }
  const rows = parseCriteriaRows(block);
  const expected = criteria.map((item) => ({ id: String(item.id || ''), command: String(item.command || '').trim() }));
  const actual = rows.map((row) => ({ id: row.id, command: row.command }));
  const drift = [];
  if (rows.length !== expected.length) drift.push('строк ' + rows.length + ' вместо ' + expected.length);
  for (let index = 0; index < Math.max(rows.length, expected.length); index += 1) {
    const left = actual[index];
    const right = expected[index];
    if (!left || !right) continue;
    if (left.id !== right.id) drift.push('строка ' + (index + 1) + ': id «' + left.id + '» вместо «' + right.id + '»');
    if (left.command !== right.command) {
      drift.push('строка ' + (index + 1) + ': команда «' + left.command + '» вместо «' + right.command + '»');
    }
  }
  if (drift.length === 0) return [];
  return [finding('error', 'criteria-prose-drift', 6, task,
    'блок CRITERIA в task.md не совпадает с criteria.json: ' + drift.slice(0, 3).join('; '),
    'текст после замка не правится — тихий долг задания; правка до замка ≈10 минут')];
}

function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

function checkLock(repo, taskDir, task) {
  const lock = readJson(path.join(taskDir, 'criteria.lock'));
  if (!lock) return [];
  const findings = [];
  const protectedFiles = Array.isArray(lock.protected) ? lock.protected : [];
  for (const entry of protectedFiles) {
    if (!entry || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') continue;
    const file = path.join(repo, entry.path);
    const actual = sha256File(file);
    if (actual === null) {
      findings.push(finding('error', 'stale-lock', 5, task,
        'criteria.lock: защищённый файл «' + entry.path + '» отсутствует в дереве',
        'красный прогон упадёт «защищённый файл изменён/нет»; перезамок до красного или перевыпуск'));
      continue;
    }
    if (actual !== entry.sha256) {
      findings.push(finding('error', 'stale-lock', 5, task,
        'criteria.lock: защищённый файл «' + entry.path + '» изменён (хеш ' + actual.slice(0, 12)
          + ' ≠ ' + entry.sha256.slice(0, 12) + ')',
        'красный прогон упадёт «защищённый файл изменён»; перезамок до красного/перевыпуск ≈1 цикл'));
    }
  }
  return findings;
}

/* ------------------------------------------------------------------ */
/* Запуск                                                              */
/* ------------------------------------------------------------------ */

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    usage();
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    usage();
    return;
  }
  const taskDir = path.resolve(args.task);
  if (!fs.existsSync(taskDir) || !fs.statSync(taskDir).isDirectory()) {
    console.error('task-issue-check: нет каталога задания ' + taskDir);
    process.exitCode = 2;
    return;
  }
  const repo = path.resolve(args.repo || repoOf(taskDir) || taskDir);
  const taskText = readText(path.join(taskDir, 'task.md')) || '';
  const meta = parseTaskMeta(taskText);
  const taskId = String((meta && meta.id) || path.basename(taskDir));
  const findings = [];
  if (!meta) {
    findings.push(finding('error', 'bad-meta', 6, taskId, 'в task.md нет разбираемого TASK-META',
      'task-lint/verify не прочитают контракт; правка до замка ≈10 минут'));
  } else {
    const criteriaFile = path.resolve(taskDir, typeof meta.criteria === 'string' ? meta.criteria : 'criteria.json');
    const criteriaDoc = readJson(criteriaFile);
    const criteria = criteriaDoc && Array.isArray(criteriaDoc.criteria) ? criteriaDoc.criteria : [];
    findings.push(...checkCoverage(meta, criteria, taskId));
    findings.push(...checkForeignPaths(meta, criteria, taskId, taskId));
    findings.push(...checkClassified(criteriaDoc, criteria, taskId));
    findings.push(...checkSizes(repo, meta, taskId));
    findings.push(...checkCommands(repo, criteria, taskId, meta.allowedPaths, criteriaDoc && criteriaDoc.redExpect));
    findings.push(...checkProseDrift(taskText, criteria, taskId));
    findings.push(...checkLock(repo, taskDir, taskId));
    const mustPass = criteriaDoc && criteriaDoc.redExpect && Array.isArray(criteriaDoc.redExpect.mustPass)
      ? criteriaDoc.redExpect.mustPass : [];
    if (mustPass.length > 0) {
      findings.push(...runWorktree(repo, meta.base, mustPass, criteria));
    }
  }
  const errors = findings.filter((item) => item.severity === 'error');
  const warnings = findings.filter((item) => item.severity === 'warning');
  if (args.json) {
    console.log(JSON.stringify({ task: taskId, ok: errors.length === 0, findings }, null, 2));
  } else {
    for (const item of findings) {
      console.log((item.severity === 'error' ? 'ERROR' : 'WARN') + ' ' + item.code + ' ' + item.rule
        + ' [' + (item.task || taskId) + '] ' + item.message + ' — цена: ' + item.price);
    }
    console.log('task-issue-check: ошибок ' + errors.length + ', предупреждений ' + warnings.length);
  }
  process.exitCode = errors.length > 0 ? 1 : 0;
}

main();
