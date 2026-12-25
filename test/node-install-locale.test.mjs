/**
 * 0779/0789 hotfix: язык панели установки узлов Structure.
 *
 * Загружает классический бандл lib/client.js и проверяет helper
 * __nodeInstallLangOf: ru для null и строки ru, en для en-US, а также
 * NODE_INSTALL_LOCALE[lang].title (через text модели для выбранного языка).
 * Сеть, живой store и файловые записи не используются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT_SOURCE = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');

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

function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props && typeof props === 'object' ? props : {},
      children: children.flat(Infinity),
    }),
    Component: class Component {
      constructor(props) { this.props = props; this.state = {}; }
      setState() {}
    },
  };
  const sandboxRequire = (id) => {
    if (id === 'react') return React;
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', CLIENT_SOURCE)(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory(sandboxRequire);
}

const bundle = loadBundle();

/** NODE_INSTALL_LOCALE[lang].title: text модели — это запись словаря языка. */
function installTitleFor(locale) {
  const lang = bundle.__nodeInstallLangOf(locale);
  return bundle.__nodeInstallModel({ loading: true, lang }).text.title;
}

test('helper __nodeInstallLangOf экспортирован', () => {
  assert.equal(typeof bundle.__nodeInstallLangOf, 'function', 'helper не экспортирован');
});

test('ru: null и строка ru дают ru', () => {
  assert.equal(bundle.__nodeInstallLangOf(null), 'ru');
  assert.equal(bundle.__nodeInstallLangOf('ru'), 'ru');
  assert.equal(bundle.__nodeInstallLangOf({ getLocale: () => ({ id: 'ru-RU' }) }), 'ru');
});

test('en: locale.getLocale() => {id:"en-US"} даёт en', () => {
  assert.equal(bundle.__nodeInstallLangOf({ getLocale: () => ({ id: 'en-US' }) }), 'en');
});

test('NODE_INSTALL_LOCALE[lang].title для ru и en', () => {
  assert.equal(installTitleFor(null), 'Установка узлов Structure');
  assert.equal(installTitleFor('ru'), 'Установка узлов Structure');
  assert.equal(installTitleFor({ getLocale: () => ({ id: 'en-US' }) }), 'Structure node install');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NODE INSTALL LOCALE TEST FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('NODE INSTALL LOCALE TEST OK');
