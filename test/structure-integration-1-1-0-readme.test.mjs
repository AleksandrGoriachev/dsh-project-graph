/**
 * 0781: README-эрратум structure-integration 1.1.0.
 *
 * Проверяет, что README больше не приписывает generic install/library,
 * consent/notice/automation, guards, generic UI и release/acceptance gate
 * задачам 0772–0775, а фиксирует фактическое разделение 0772–0775 и
 * 0777–0780. Также проверяет версию 1.1.0, счётчики 12/12/23/93,
 * manifest.sha256, запись об эрратуме 0781 в CHANGELOG и неизменность
 * схем, примеров, фикстур и архива 1.0.0. Тест только читает файлы
 * репозитория; временных каталогов не создаёт.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  packageContentSha256,
} from '../tools/contract-gate.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGE = path.join(ROOT, 'contracts', 'structure-integration');
const ARCHIVE = path.join(ROOT, 'contracts', 'archive', 'structure-integration-1.0.0');
const CONTRACT_RELEASE = ['1', '1', '0'].join('.');

/** SHA-256 содержимого подкаталогов пакета и архива на момент дополнения 0777. */
const SNAPSHOT = {
  schemas: 'a72b07b5426d6e192892a5234e6b17476c08a4780ecaca31ae183eebc686f21a',
  examples: '10d1e9cf656fc741dd3585f6277b03bb4b4cb15e2f9a02fda1147f52b4496d44',
  fixtures: '535b8497e1ab7569e00bfbbcc3a11da1ae60d5ea13f80dc1066375d66c16d93a',
  archive: 'a3597585dbf0a18a65958a9cfd6a40dd555de2f14dbbd53a5a7aa08bb410c52d',
};

const passed = [];
const failures = [];

function test(name, body) {
  try {
    body();
    passed.push(name);
  } catch (error) {
    failures.push({ name, error });
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function sorted(value) {
  return [...value].sort();
}

function relativeFiles(directory) {
  const files = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) {
        files.push(path.relative(directory, full).split(path.sep).join('/'));
      }
    }
  };
  visit(directory);
  return sorted(files);
}

function readmeSection(text, title) {
  const marker = '## ' + title;
  const start = text.indexOf(marker);
  assert.ok(start >= 0, 'README: нет раздела «' + title + '»');
  const rest = text.slice(start + marker.length);
  const next = rest.search(/\n## /);
  return next >= 0 ? rest.slice(0, next) : rest;
}

function taskItems(section) {
  const items = new Map();
  let current = null;
  for (const line of section.split('\n')) {
    const match = /^- \*\*(\d{4})\*\* — (.*)$/.exec(line);
    if (match) {
      current = match[1];
      items.set(current, match[2]);
      continue;
    }
    if (current && /^\s+\S/.test(line)) {
      items.set(current, items.get(current) + ' ' + line.trim());
      continue;
    }
    current = null;
  }
  for (const [id, body] of items) {
    items.set(id, body.replace(/\s+/gu, ' ').trim());
  }
  return items;
}

test('manifest 1.1.0: версия, счётчики 12/12/23/93, списки файлов и sha256', () => {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  assert.equal(manifest.contract, 'structure-integration');
  assert.equal(manifest.version, CONTRACT_RELEASE);
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.compatibility.minReader, CONTRACT_RELEASE);

  assert.equal(manifest.schemas.length, 12, 'должно быть 12 схем');
  assert.equal(manifest.examples.length, 12, 'должно быть 12 примеров');
  assert.equal(manifest.fixtures.mustPass.length, 23, 'должно быть 23 mustPass');
  assert.equal(manifest.fixtures.mustFail.length, 93, 'должно быть 93 mustFail');

  assert.deepEqual(
    sorted(manifest.schemas),
    sorted(relativeFiles(path.join(PACKAGE, 'schemas')).map((file) => 'schemas/' + file)),
    'manifest.schemas не совпадает с файлами schemas/',
  );
  assert.deepEqual(
    sorted(manifest.examples),
    sorted(relativeFiles(path.join(PACKAGE, 'examples')).map((file) => 'examples/' + file)),
    'manifest.examples не совпадает с файлами examples/',
  );
  assert.deepEqual(
    sorted([...manifest.fixtures.mustPass, ...manifest.fixtures.mustFail]),
    sorted(relativeFiles(path.join(PACKAGE, 'fixtures')).map((file) => 'fixtures/' + file)),
    'manifest.fixtures не совпадает с файлами fixtures/',
  );

  assert.equal(
    manifest.sha256,
    packageContentSha256(PACKAGE),
    'manifest.sha256 не совпадает с содержимым пакета',
  );
});

test('README 1.1.0: старая привязка generic-частей к 0772–0775 удалена', () => {
  const readme = readText(path.join(PACKAGE, 'README.md'));
  assert.ok(
    readme.startsWith('# structure-integration contract 1.1.0'),
    'README должен начинаться с версии 1.1.0',
  );
  assert.ok(readme.includes('12 JSON-схем'), 'README должен указывать 12 JSON-схем');
  assert.equal(
    readme.includes('ведутся задачами 0772–0775'),
    false,
    'README всё ещё относит product-код к 0772–0775',
  );
  assert.equal(
    readme.includes('подтверждается задачами 0772–0775'),
    false,
    'README всё ещё подтверждает исполнение только задачами 0772–0775',
  );
  assert.equal(
    /Product-код 1\.1\.0\s*\(inventory API/u.test(readme),
    false,
    'README всё ещё перечисляет product-код как входящий в 0772–0775',
  );
});

test('README 1.1.0: фактическое разделение product-задач 0772–0780', () => {
  const readme = readText(path.join(PACKAGE, 'README.md'));
  const section = readmeSection(readme, 'Продуктовые задачи 1.1.0');
  assert.match(
    section,
    /план задач, а не утверждение о готовности/u,
    'README должен оговаривать, что это план, а не готовность product-кода',
  );

  const items = taskItems(section);
  const expected = {
    '0772': ['inventory', 'structure.inventory.v1', 'effective model/provider', 'analyst'],
    '0773': ['consent/actorContext', 'per-node targets', 'TTL', 'node-scoped'],
    '0774': ['proposal', 'owner approval', 'apply/audit'],
    '0775': ['UI-слот', 'фазы 2', 'инвентарь', 'статус оценки'],
    '0777': ['generic install standard', 'library/installed-record lifecycle', 'folder/uid'],
    '0778': ['consent/notice/automation', 'guards', 'department scope'],
    '0779': ['generic minimal UI'],
    '0780': ['release/acceptance gate', 'release-rule/owner approval', 'rollback'],
  };
  for (const [id, tokens] of Object.entries(expected)) {
    assert.ok(items.has(id), 'README: нет пункта задачи ' + id);
    const body = items.get(id);
    for (const token of tokens) {
      assert.ok(
        body.includes(token),
        'README: пункт ' + id + ' не содержит «' + token + '»: ' + body,
      );
    }
  }

  for (const id of ['0772', '0773', '0774', '0775']) {
    const body = items.get(id);
    for (const forbidden of [
      'generic install',
      'consent/notice/automation',
      'release/acceptance gate',
      'generic minimal UI',
    ]) {
      assert.equal(
        body.includes(forbidden),
        false,
        'пункт ' + id + ' не должен приписывать себе «' + forbidden + '»',
      );
    }
  }

  for (const id of ['0771', '0776', '0781']) {
    assert.ok(section.includes(id), 'README: раздел не упоминает контрактную задачу ' + id);
  }
  assert.match(section, /контрактн[а-я]+ задачи/u, 'README: контрактные задачи не названы');
});

test('CHANGELOG 1.1.0: зафиксирован эрратум 0781', () => {
  const changelog = readText(path.join(PACKAGE, 'CHANGELOG.md'));
  assert.ok(changelog.startsWith('# CHANGELOG\n\n## ' + CONTRACT_RELEASE), 'CHANGELOG должен начинаться с ' + CONTRACT_RELEASE);
  assert.match(changelog, /эрратум 0781/iu, 'CHANGELOG не содержит запись об эрратуме 0781');
  assert.ok(changelog.includes('0777'), 'CHANGELOG не фиксирует разделение на 0777');
  assert.ok(changelog.includes('0780'), 'CHANGELOG не фиксирует разделение на 0780');
});

test('схемы, примеры, фикстуры и архив 1.0.0 не изменены; версия осталась 1.1.0', () => {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  assert.equal(manifest.version, CONTRACT_RELEASE);
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.compatibility.minReader, CONTRACT_RELEASE);

  assert.equal(
    packageContentSha256(path.join(PACKAGE, 'schemas')),
    SNAPSHOT.schemas,
    'схемы изменились относительно дополнения 0777',
  );
  assert.equal(
    packageContentSha256(path.join(PACKAGE, 'examples')),
    SNAPSHOT.examples,
    'примеры изменились относительно эрратума 0781',
  );
  assert.equal(
    packageContentSha256(path.join(PACKAGE, 'fixtures')),
    SNAPSHOT.fixtures,
    'фикстуры изменились относительно дополнения 0777',
  );

  const archive = readJson(path.join(ARCHIVE, 'manifest.json'));
  assert.equal(archive.version, '1.0.0');
  assert.equal(archive.apiVersion, 'v1');
  assert.equal(archive.structureContract, 1);
  assert.equal(archive.sha256, SNAPSHOT.archive, 'manifest.sha256 архива 1.0.0 изменился');
  assert.equal(
    packageContentSha256(ARCHIVE),
    SNAPSHOT.archive,
    'содержимое архива 1.0.0 изменилось',
  );
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('STRUCTURE-INTEGRATION 1.1.0 README TEST FAILED: '
    + passed.length + '/' + (passed.length + failures.length));
  process.exitCode = 1;
} else {
  console.log('STRUCTURE-INTEGRATION 1.1.0 README TEST OK');
}
