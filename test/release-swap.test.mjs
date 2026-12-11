/**
 * 0649: обновление link-на-копию из релиза и замена пакета с откатом.
 *
 * Сеть, tar и служба pluginManager подменяются: настоящий `~/.dsh`, профиль и
 * пакеты не трогаются, все каталоги — временные. Проверяется поведение, а не
 * текст: каталог новой версии, переключённый симлинк, сверка версии и откат.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as releaseInstall from '../lib/release-install.js';

const { installFromRelease, updateCopiedInstall } = releaseInstall;

const NAME = 'dsh-project-graph';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-release-swap-'));
let caseNo = 0;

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

/** Свой каталог на случай: исходники и профиль соседствуют, но не смешиваются. */
function workspace() {
  caseNo += 1;
  const dir = path.join(TMP, 'case-' + caseNo);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeManifest(dir, name, version) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }, null, 2) + '\n');
  return dir;
}

/** Профиль со ссылкой node_modules/<name> → source. */
function makeProfile(root, source) {
  const profileDir = path.join(root, 'profile');
  fs.mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true });
  fs.symlinkSync(source, path.join(profileDir, 'node_modules', NAME), process.platform === 'win32' ? 'junction' : 'dir');
  return profileDir;
}

/** Подставная распаковка: раскладывает package/package.json с нужной версией. */
function extractor(version, name = NAME) {
  return async ({ dir }) => writeManifest(path.join(dir, 'package'), name, version);
}

/** Куда сейчас ведёт ссылка профиля (без следования по относительному пути). */
function linkTarget(profileDir) {
  const link = path.join(profileDir, 'node_modules', NAME);
  return path.resolve(path.dirname(link), fs.readlinkSync(link));
}

await test('release-install: ровно два экспорта — обновление копии и замена пакета', () => {
  assert.deepEqual(Object.keys(releaseInstall).sort(),
    ['installFromRelease', 'updateCopiedInstall'], 'модуль не обещает лишнего');
});

await test('updateCopiedInstall: копия обновляется из релиза — каталог, симлинк, версия', async () => {
  const root = workspace();
  const plugins = path.join(root, 'plugins');
  const oldCopy = writeManifest(path.join(plugins, NAME + '-1.0.9'), NAME, '1.0.9');
  const profileDir = makeProfile(root, oldCopy);
  let extracted = null;
  const result = await updateCopiedInstall({
    name: NAME,
    linkPath: oldCopy,
    profileDir,
    latest: '1.0.10',
    assetUrl: 'https://example.test/dsh-project-graph-1.0.10.tgz',
    fetchAsset: async (url) => {
      assert.equal(url, 'https://example.test/dsh-project-graph-1.0.10.tgz');
      return Buffer.from('подставной tgz');
    },
    extract: async (input) => {
      extracted = input;
      await extractor('1.0.10')(input);
    },
  });
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.updated, true);
  assert.equal(result.version, '1.0.10');
  assert.match(result.reason, /перезапустите DSH/u);
  const target = path.join(plugins, NAME + '-1.0.10');
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).version, '1.0.10',
    'новая копия разложена рядом со старой');
  assert.equal(linkTarget(profileDir), target, 'ссылка профиля переключена на новую копию');
  assert.ok(extracted && path.isAbsolute(extracted.file), 'распаковывается скачанный файл');
});

await test('updateCopiedInstall: готовая версия — только переключить ссылку, без скачивания', async () => {
  const root = workspace();
  const plugins = path.join(root, 'plugins');
  const oldCopy = writeManifest(path.join(plugins, NAME + '-1.0.9'), NAME, '1.0.9');
  const profileDir = makeProfile(root, oldCopy);
  const target = writeManifest(path.join(plugins, NAME + '-1.0.10'), NAME, '1.0.10');
  const result = await updateCopiedInstall({
    name: NAME,
    linkPath: oldCopy,
    profileDir,
    latest: '1.0.10',
    assetUrl: 'https://example.test/x.tgz',
    fetchAsset: async () => { throw new Error('скачивание не нужно'); },
    extract: async () => { throw new Error('распаковка не нужна'); },
  });
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.updated, true);
  assert.equal(result.version, '1.0.10');
  assert.equal(linkTarget(profileDir), target);
});

await test('updateCopiedInstall: несовпадение версии — отказ, профиль не тронут', async () => {
  const root = workspace();
  const plugins = path.join(root, 'plugins');
  const oldCopy = writeManifest(path.join(plugins, NAME + '-1.0.9'), NAME, '1.0.9');
  const profileDir = makeProfile(root, oldCopy);
  const result = await updateCopiedInstall({
    name: NAME,
    linkPath: oldCopy,
    profileDir,
    latest: '1.0.10',
    assetUrl: 'https://example.test/x.tgz',
    fetchAsset: async () => Buffer.from('tgz'),
    extract: extractor('1.0.9'),
  });
  assert.equal(result.status, 409, JSON.stringify(result));
  assert.equal(result.updated, false);
  assert.match(result.reason, /версия/u);
  assert.equal(linkTarget(profileDir), oldCopy, 'ссылка осталась прежней');
  assert.equal(fs.existsSync(path.join(plugins, NAME + '-1.0.10')), false, 'целевой каталог не создан');
});

await test('updateCopiedInstall: сбой скачивания — 502 с причиной, профиль не тронут', async () => {
  const root = workspace();
  const plugins = path.join(root, 'plugins');
  const oldCopy = writeManifest(path.join(plugins, NAME + '-1.0.9'), NAME, '1.0.9');
  const profileDir = makeProfile(root, oldCopy);
  const result = await updateCopiedInstall({
    name: NAME,
    linkPath: oldCopy,
    profileDir,
    latest: '1.0.10',
    assetUrl: 'https://example.test/x.tgz',
    fetchAsset: async () => { throw new Error('нет сети'); },
    extract: extractor('1.0.10'),
  });
  assert.equal(result.status, 502, JSON.stringify(result));
  assert.equal(result.updated, false);
  assert.match(result.reason, /нет сети/u);
  assert.equal(linkTarget(profileDir), oldCopy);
});

await test('updateCopiedInstall: настоящий каталог в профиле — отказ до скачивания', async () => {
  const root = workspace();
  const plugins = path.join(root, 'plugins');
  const oldCopy = writeManifest(path.join(plugins, NAME + '-1.0.9'), NAME, '1.0.9');
  const profileDir = path.join(root, 'profile');
  fs.mkdirSync(path.join(profileDir, 'node_modules', NAME), { recursive: true });
  let fetched = 0;
  const result = await updateCopiedInstall({
    name: NAME,
    linkPath: oldCopy,
    profileDir,
    latest: '1.0.10',
    assetUrl: 'https://example.test/x.tgz',
    fetchAsset: async () => { fetched += 1; return Buffer.from('tgz'); },
    extract: extractor('1.0.10'),
  });
  assert.equal(result.status, 409, JSON.stringify(result));
  assert.equal(result.updated, false);
  assert.equal(result.code, 'link-occupied');
  assert.match(result.reason, /настоящий каталог/u);
  assert.match(result.fix, /Удалите/u, 'рецепт говорит, что делать');
  assert.equal(fetched, 0, 'настоящий каталог не стирается и ассет не качается');
});

await test('installFromRelease: прежний бандл удаляется, затем ставится релиз', async () => {
  const calls = [];
  const manager = {
    async listBundles() { calls.push('list'); return [{ name: NAME, source: 'old.tgz', removable: true }]; },
    async removeBundle(name) { calls.push('remove:' + name); },
    async installBundle(spec) { calls.push('install:' + spec); return { application: 'applied', version: '1.0.10' }; },
  };
  const result = await installFromRelease({ name: NAME, spec: 'https://example.test/x-1.0.10.tgz', manager });
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.updated, true);
  assert.equal(result.version, '1.0.10');
  assert.match(result.reason, /перезапустите DSH/u);
  assert.deepEqual(calls, ['list', 'remove:' + NAME, 'install:https://example.test/x-1.0.10.tgz'],
    'remove стоит перед install: иначе DSH 0.2.1+ ответит already-installed');
});

await test('installFromRelease: removable=false — отказ, бандл не трогается', async () => {
  const calls = [];
  const manager = {
    async listBundles() { return [{ name: NAME, source: 'old.tgz', removable: false }]; },
    async removeBundle() { calls.push('remove'); },
    async installBundle() { calls.push('install'); },
  };
  const result = await installFromRelease({ name: NAME, spec: 'https://example.test/x.tgz', manager });
  assert.equal(result.status, 409, JSON.stringify(result));
  assert.equal(result.updated, false);
  assert.match(result.reason, /нельзя удалить/u);
  assert.deepEqual(calls, [], 'неудаляемый плагин не удаляется и не переустанавливается');
});

await test('installFromRelease: сбой установки — прежняя установка восстановлена', async () => {
  const calls = [];
  let attempts = 0;
  const manager = {
    async listBundles() { return [{ name: NAME, source: 'old.tgz', removable: true }]; },
    async removeBundle() { calls.push('remove'); },
    async installBundle(spec) {
      if (spec.startsWith('old')) { calls.push('restore:' + spec); return { application: 'applied' }; }
      attempts += 1;
      throw new Error('нет сети');
    },
  };
  const result = await installFromRelease({ name: NAME, spec: 'https://example.test/x-1.0.10.tgz', manager });
  assert.equal(result.status, 409, JSON.stringify(result));
  assert.equal(result.updated, false);
  assert.match(result.reason, /прежняя установка восстановлена/u);
  assert.match(result.fix, /old\.tgz/u);
  assert.equal(attempts, 1, 'новая установка попробована один раз');
  assert.deepEqual(calls, ['remove', 'restore:old.tgz'], 'откат ставит тот же источник');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* временный каталог не судьба */ }
console.log('RELEASE SWAP ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
