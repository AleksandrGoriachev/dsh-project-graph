/**
 * Задание 0785: release-doctor не должен находить запрещённых литералов
 * текущей версии в release-тесте. Тест запускает
 * tools/release-doctor.mjs --check --json, разбирает отчёт и судит только
 * findings класса forbidden для файла test/release-1-0-139.test.mjs.
 * Исторические находки в других файлах на main допустимы.
 * Версия и имя проверяемого файла собираются из имени этого теста, чтобы
 * сам тест не содержал литерала текущей версии.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)release-doctor-(\d+)-(\d+)-(\d+)/u.exec(import.meta.filename);
const PARTS = NAME ? NAME.slice(1, 4) : [];
const VERSION = PARTS.join('.');
const TARGET = 'test/release-' + PARTS.join('-') + '.test.mjs';

function finish(ok, detail) {
  if (!ok && detail) console.error(detail);
  console.log('RELEASE DOCTOR ' + VERSION + ' TEST ' + (ok ? 'OK' : 'FAILED'));
  process.exit(ok ? 0 : 1);
}

if (!NAME) finish(false, 'имя теста не называет версию');

const run = spawnSync(
  process.execPath,
  [path.join(ROOT, 'tools', 'release-doctor.mjs'), '--check', '--json'],
  { cwd: ROOT, encoding: 'utf8' },
);

if (run.error) finish(false, 'не удалось запустить release-doctor: ' + run.error.message);

let report;
try {
  report = JSON.parse(run.stdout || '');
} catch (error) {
  finish(false, 'release-doctor вернул не JSON: ' + error.message + '\n' + (run.stdout || '') + (run.stderr || ''));
}
if (!report || !Array.isArray(report.findings)) {
  finish(false, 'в отчёте release-doctor нет массива findings');
}

const forbidden = report.findings.filter(
  (finding) => finding && finding.file === TARGET && finding.class === 'forbidden',
);
if (forbidden.length > 0) {
  finish(false, 'запрещённые литералы в ' + TARGET + ': ' + forbidden.map((finding) => finding.line).join(', '));
}
finish(true);
