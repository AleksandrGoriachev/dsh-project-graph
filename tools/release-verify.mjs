#!/usr/bin/env node
/**
 * 0507: проверка профильных наборов на коммите релиза.
 *
 * Собирает worktree указанного ref и запускает в нём тесты обмена и публикации.
 * Версия тега vX.Y.Z сверяется с package.json ДО тестов. В сеть не ходит.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SUITES = [
  'test/exchange-watch.test.mjs',
  'test/exchange-watch-escalation.test.mjs',
  'test/exchange-watch-escalation-retry.test.mjs',
  'test/exchange-delivery-target.test.mjs',
  'test/exchange-state.test.mjs',
  'test/publish-clean-repo.test.mjs',
];
const KNOWN_EXPECTED = [
  {
    suite: 'test/exchange-watch.test.mjs',
    /*
     * Только точная итоговая строка: слабые упоминания box.path/«разных дисках»
     * может дать и настоящий дефект. Когда 0500 войдёт в релиз, падений не будет,
     * запись просто не используется; тогда её удаляют вместе с reason.
     */
    pattern: /EXCHANGE-WATCH TEST FAILED: 2 из 100/u,
    reason: 'Windows-ожидания путей, на POSIX недостижимы; закрыто 0500 в 1.0.94',
  },
];
const USAGE = [
  'Использование: node tools/release-verify.mjs --ref <commit|tag> [--repo DIR] [--keep] [--strict]',
  '',
  '  --ref    обязателен: коммит или тег релиза',
  '  --repo   репозиторий (по умолчанию текущий каталог)',
  '  --keep   оставить временный worktree для разбора',
  '  --strict известные платформенные расхождения не принимаются',
  '  --help   показать эту справку',
].join('\n');

function fail(message, code = 2) {
  const error = new Error(message);
  error.exitCode = code;
  return error;
}

function parseArgs(argv) {
  const options = { ref: '', repo: process.cwd(), keep: false, strict: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--keep') { options.keep = true; continue; }
    if (arg === '--strict') { options.strict = true; continue; }
    if (arg === '--ref' || arg === '--repo') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw fail(arg + ' требует значение');
      if (arg === '--ref') options.ref = value; else options.repo = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('--ref=')) { options.ref = arg.slice(6); continue; }
    if (arg.startsWith('--repo=')) { options.repo = arg.slice(7); continue; }
    throw fail('неизвестный аргумент: ' + arg);
  }
  return options;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    timeout: options.timeout || 300000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const stdout = String(result.stdout || '');
  const stderr = String(result.stderr || '');
  return { code: result.status === null ? 1 : result.status, stdout, stderr, out: stdout + stderr };
}

function versionOf(dir) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return value && typeof value.version === 'string' ? value.version.trim() : '';
  } catch {
    return '';
  }
}

function cleanup(repo, worktree, base, keep) {
  if (keep) {
    console.log('worktree оставлен: ' + worktree);
    return;
  }
  run('git', ['worktree', 'remove', '--force', worktree], { cwd: repo });
  try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* временный каталог */ }
}

function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) {
    console.error('ОТКАЗ: ' + error.message);
    console.error(USAGE);
    return error.exitCode || 2;
  }
  if (options.help) { console.log(USAGE); return 0; }
  if (!options.ref) {
    console.error('ОТКАЗ: --ref обязателен');
    console.error(USAGE);
    return 2;
  }
  const repo = path.resolve(options.repo);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'release-verify-'));
  const worktree = path.join(base, 'wt');
  try {
    const added = run('git', ['worktree', 'add', '--detach', worktree, options.ref], { cwd: repo });
    if (added.code !== 0) {
      throw fail('ref не найден или worktree не создан: ' + options.ref + ' — '
        + (added.stderr || added.stdout).trim());
    }
    console.log('ref: ' + options.ref);
    console.log('worktree: ' + worktree);
    const version = versionOf(worktree);
    console.log('Версия: ' + (version || '<нет package.json>'));
    const tag = /^v?(\d+\.\d+\.\d+)$/u.exec(options.ref);
    if (tag && version !== tag[1]) {
      throw fail('версия пакета в ref не совпадает с тегом: тег ' + tag[1] + ', package.json ' + version);
    }
    const failed = [];
    let knownCount = 0;
    for (const suite of SUITES) {
      const name = path.basename(suite);
      if (!fs.existsSync(path.join(worktree, suite))) {
        console.log('SKIP ' + name + ' — в релизе нет ' + suite);
        continue;
      }
      const started = Date.now();
      const result = run(process.execPath, [suite], { cwd: worktree });
      const spent = Date.now() - started;
      let status = 'PASS';
      let known = null;
      if (result.code !== 0) {
        known = options.strict ? null
          : KNOWN_EXPECTED.find((item) => item.suite === suite && item.pattern.test(result.out)) || null;
        if (known) { status = 'KNOWN-RED'; knownCount += 1; } else { status = 'FAIL'; failed.push(name); }
      }
      console.log(status + ' ' + name + ' exit ' + result.code + ' ' + spent + ' мс');
      if (known) console.log('  причина: ' + known.reason);
      if (result.code !== 0) {
        const tail = result.out.trimEnd().split(/\r?\n/u).slice(-20);
        if (tail.length > 0) console.log(tail.join('\n'));
      }
    }
    if (failed.length > 0) {
      console.log('КРАСНЫЕ: ' + failed.join(', '));
      return 1;
    }
    if (knownCount > 0) {
      console.log('ИТОГ: наборы зелёные, известных платформенных расхождений: ' + knownCount + ' (см. выше)');
      return 0;
    }
    console.log('ИТОГ: ВСЕ НАБОРЫ ЗЕЛЁНЫЕ');
    return 0;
  } catch (error) {
    console.error('ОТКАЗ: ' + error.message);
    return error.exitCode || 2;
  } finally {
    cleanup(repo, worktree, base, options.keep);
  }
}

process.exitCode = main();
