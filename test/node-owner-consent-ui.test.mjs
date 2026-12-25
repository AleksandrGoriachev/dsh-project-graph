/**
 * 0794 — owner consent 1.2.0 UI в панели Structure.
 *
 * Проверяется через loadBundle (без сети, React DOM и живого store): модель
 * снимка payload.ownerConsent, рендер prompt/active/declined/revoked, кнопки
 * grant/decline/revoke с подтверждением, отсутствие prompt для existing без
 * FT, локальный Inventory не гейтится, POST только { action } на
 * /api/owner-consent без scope/targets/identity/actor, отсутствие self-grant,
 * тексты nodeMetadata/nodePrompts/nodeRuns и «не активирует FT», ошибки без
 * утечек, aria/role и theme-tokens.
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
async function test(name, body) {
  try {
    await body();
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

function walk(node, visit) {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return; }
  if (typeof node !== 'object') { visit(node); return; }
  if (Object.hasOwn(node, 'type')) {
    visit(node);
    if (node.props) for (const value of Object.values(node.props)) walk(value, visit);
    if (node.children) walk(node.children, visit);
    return;
  }
  for (const value of Object.values(node)) walk(value, visit);
}

function textOf(node) {
  const parts = [];
  walk(node, (value) => {
    if (typeof value === 'string') parts.push(value);
    else if (value && typeof value === 'object' && Object.hasOwn(value, 'type')) {
      if (value.props && typeof value.props['aria-label'] === 'string') parts.push(value.props['aria-label']);
      if (value.props && typeof value.props.title === 'string') parts.push(value.props.title);
    }
  });
  return parts.join(' | ');
}

function elements(node) {
  const out = [];
  walk(node, (value) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'type') && typeof value.type === 'string') out.push(value);
  });
  return out;
}

function buttons(node) {
  return elements(node).filter((item) => item.type === 'button');
}

function buttonByAction(node, action) {
  return buttons(node).find((item) => item.props['data-owner-consent-action'] === action);
}

function click(node, action) {
  const button = buttonByAction(node, action);
  assert.ok(button, 'нет кнопки owner-consent action=' + action);
  button.props.onClick();
}

function assertButtonsAccessible(node) {
  for (const button of buttons(node)) {
    assert.equal(button.props.type, 'button', 'кнопка без type=button');
    const hasText = button.children.some((child) => typeof child === 'string' && child.length > 0);
    assert.ok(hasText || typeof button.props['aria-label'] === 'string', 'кнопка без доступного имени');
  }
}

const SECRETS = {
  scope: 'SECRET_SCOPE_VALUE',
  targets: 'SECRET_TARGETS_VALUE',
  identity: 'SECRET_IDENTITY_VALUE',
  actor: 'SECRET_ACTOR_VALUE',
  prompt: 'SECRET_PROMPT_TEXT',
  raw: 'SECRET_RAW_VALUE',
  authority: 'SECRET_AUTHORITY_VALUE',
};

function snapshot(overrides = {}) {
  return {
    version: 1,
    installMode: 'new',
    status: 'prompt',
    promptStatus: 'pending',
    needsPrompt: true,
    ftActive: false,
    isFtActive: false,
    consent: null,
    consentState: null,
    scope: { nodeMetadata: true, nodePrompts: true, nodeRuns: true, extra: SECRETS.scope },
    targets: [SECRETS.targets],
    identity: { actor: SECRETS.identity },
    actor: SECRETS.actor,
    prompt: SECRETS.prompt,
    raw: SECRETS.raw,
    authority: SECRETS.authority,
    ...overrides,
  };
}

function activeConsent(overrides = {}) {
  return {
    consentId: 'consent-1',
    mode: 'standing',
    standing: true,
    targetSet: 'host-local',
    status: 'active',
    scope: { nodeMetadata: true, nodePrompts: false, nodeRuns: false, extra: SECRETS.scope },
    revokedAt: null,
    ...overrides,
  };
}

function assertNoSecrets(value, where) {
  const serialized = JSON.stringify(value);
  for (const [name, secret] of Object.entries(SECRETS)) {
    assert.equal(serialized.includes(secret), false, where + ': утёк ' + name);
  }
}

const OWNER_START = 'const OWNER_CONSENT_LOCALE = {';
const OWNER_END = 'function edgeStroke(kind)';
function ownerBlock() {
  const start = CLIENT_SOURCE.indexOf(OWNER_START);
  const end = CLIENT_SOURCE.indexOf(OWNER_END, start);
  assert.ok(start > 0 && end > start, 'не найден owner-consent блок в lib/client.js');
  return CLIENT_SOURCE.slice(start, end);
}

/* ------------------------------------------------------------------ */
/* 1. Состояния: new / existing / FT / granted / declined / revoked    */
/* ------------------------------------------------------------------ */

await test('new install: один prompt с grant/decline, без крестика', () => {
  const bundle = loadBundle();
  const model = bundle.__ownerConsentModel({ snapshot: snapshot(), lang: 'ru' });
  assert.equal(model.state, 'prompt');
  assert.equal(model.kind, 'install');
  assert.equal(model.needsPrompt, true);
  assert.equal(model.showRevoke, false);

  const calls = [];
  const node = bundle.__ownerConsentPromptNode(model, { onAction: (action) => calls.push(action) });
  assert.deepEqual(calls, [], 'prompt не должен отправлять действие без нажатия');
  assert.equal(node.props['data-owner-consent-panel'], 'install');
  assert.equal(node.props['data-owner-consent-state'], 'prompt');
  assert.equal(node.props.role, 'region');
  assert.equal(node.props['aria-labelledby'], 'owner-consent-title');
  assert.equal(elements(node).some((item) => item.props.id === 'owner-consent-title' && item.type === 'h3'), true);
  assert.equal(elements(node).some((item) => item.props['aria-modal'] !== undefined), false, 'prompt — не модальное окно');

  const actions = buttons(node).map((item) => item.props['data-owner-consent-action']).sort();
  assert.deepEqual(actions, ['decline', 'grant'], 'должны быть только два выбора владельца');
  assert.equal(buttonByAction(node, 'revoke'), undefined);
  assert.equal(elements(node).some((item) => (item.children || []).includes('×')), false, 'у prompt нет закрытия крестиком');
  assertButtonsAccessible(node);

  click(node, 'grant');
  click(node, 'decline');
  assert.deepEqual(calls, ['grant', 'decline']);

  const text = textOf(node);
  for (const marker of ['nodeMetadata', 'nodePrompts', 'nodeRuns', 'не активирует', 'FT', 'Разрешить доступ FT', 'Не разрешать']) {
    assert.ok(text.includes(marker), 'в prompt нет текста: ' + marker);
  }
  assertNoSecrets(model, 'model');
  assertNoSecrets(node, 'node');
});

await test('existing без FT: prompt отсутствует; локальный Inventory не блокируется', () => {
  const bundle = loadBundle();
  const model = bundle.__ownerConsentModel({
    snapshot: snapshot({ installMode: 'existing', status: 'not-required', promptStatus: 'not-required', needsPrompt: false, ftActive: false }),
    lang: 'ru',
  });
  assert.equal(model.state, 'hidden');
  assert.equal(model.needsPrompt, false);
  assert.equal(bundle.__ownerConsentPromptNode(model, { onAction: () => assert.fail('prompt не должен иметь действий') }), null);
  assert.equal(buttons(bundle.__ownerConsentPromptNode(model, { onAction: () => {} })).length, 0);

  /* Нет ownerConsent (старый хост) — тоже тихо, без блокировки панели. */
  assert.equal(bundle.__ownerConsentModel({ snapshot: null, lang: 'ru' }).state, 'hidden');
  assert.equal(bundle.__ownerConsentPromptNode(null, {}), null);

  /* В разметке вида consent-блок — отдельный сосед, Inventory остаётся
   * безусловным, показ согласия его не гейтит. */
  const inv = CLIENT_SOURCE.indexOf('payload || busy ? renderInventoryPanel() : null');
  const consent = CLIENT_SOURCE.indexOf('renderOwnerConsentPanel(),');
  assert.ok(inv > 0, 'нет безусловного показа Inventory');
  assert.ok(consent > 0 && consent < inv, 'consent-блок должен быть отдельным соседом перед Inventory');
});

await test('FT prompt: existing + ftActive без consent; existing + ftActive с needsPrompt=false не спрашивает', () => {
  const bundle = loadBundle();
  const model = bundle.__ownerConsentModel({
    snapshot: snapshot({ installMode: 'existing', status: 'prompt', promptStatus: 'pending', needsPrompt: true, ftActive: true, isFtActive: true }),
    lang: 'ru',
  });
  assert.equal(model.state, 'prompt');
  assert.equal(model.kind, 'ft');
  assert.equal(model.needsPrompt, true);
  const node = bundle.__ownerConsentPromptNode(model, { onAction: () => {} });
  assert.equal(node.props['data-owner-consent-panel'], 'ft');
  assert.deepEqual(buttons(node).map((item) => item.props['data-owner-consent-action']).sort(), ['decline', 'grant']);
  assert.match(textOf(node), /Активация FT/u);
  assert.match(textOf(node), /nodeMetadata/u);
  assertButtonsAccessible(node);

  /* needsPrompt=false (например, grant/decline уже были) — ftActive не делает prompt. */
  const suppressed = bundle.__ownerConsentModel({
    snapshot: snapshot({ installMode: 'existing', status: 'not-required', needsPrompt: false, ftActive: true, isFtActive: true }),
    lang: 'ru',
  });
  assert.equal(suppressed.state, 'hidden');
  assert.equal(bundle.__ownerConsentPromptNode(suppressed, { onAction: () => {} }), null);
});

await test('granted + revoke: кнопка отзыва, подтверждение, после revoke без prompt', () => {
  const bundle = loadBundle();
  const model = bundle.__ownerConsentModel({
    snapshot: snapshot({
      installMode: 'new', status: 'granted', promptStatus: 'granted', needsPrompt: false,
      consent: activeConsent(), consentState: 'active',
    }),
    lang: 'ru',
  });
  assert.equal(model.state, 'active');
  assert.equal(model.showRevoke, true);

  const calls = [];
  const node = bundle.__ownerConsentPromptNode(model, { onAction: (action) => calls.push(action) });
  assert.deepEqual(calls, [], 'active не шлёт действие сам');
  assert.equal(node.props['data-owner-consent-panel'], 'active');
  assert.equal(node.props.role, 'region');
  assert.deepEqual(buttons(node).map((item) => item.props['data-owner-consent-action']), ['revoke']);
  assert.equal(buttonByAction(node, 'grant'), undefined, 'grant не предлагается, пока consent активен');
  assert.equal(buttonByAction(node, 'decline'), undefined);
  assert.ok(textOf(node).includes('Отозвать доступ FT'));
  click(node, 'revoke');
  assert.deepEqual(calls, ['revoke']);

  /* Подтверждение: второй шаг перед отзывом, без confirmAsk (контроль 0672). */
  const confirmCalls = [];
  const confirming = bundle.__ownerConsentPromptNode(model, {
    confirming: true, busy: false, onAction: (action) => confirmCalls.push(action),
  });
  assert.deepEqual(buttons(confirming).map((item) => item.props['data-owner-consent-action']).sort(), ['cancel', 'revoke-confirm']);
  const group = elements(confirming).find((item) => item.props.role === 'group');
  assert.ok(group, 'подтверждение отзыва должно быть группой с aria-label');
  assert.ok(typeof group.props['aria-label'] === 'string' && group.props['aria-label'].length > 0);
  assert.ok(textOf(confirming).includes('Отзыв действует сразу'));
  assert.ok(textOf(confirming).includes('nodeMetadata'));
  assertButtonsAccessible(confirming);
  click(confirming, 'revoke-confirm');
  click(confirming, 'cancel');
  assert.deepEqual(confirmCalls, ['revoke-confirm', 'cancel']);

  /* После успешного revoke host отдаёт status=revoked и needsPrompt=false. */
  const revoked = bundle.__ownerConsentModel({
    snapshot: snapshot({
      status: 'revoked', promptStatus: 'granted', needsPrompt: false,
      consent: activeConsent({ status: 'revoked', revokedAt: '2026-12-25T10:00:00.000Z' }), consentState: 'revoked',
    }),
    lang: 'ru',
  });
  assert.equal(revoked.state, 'revoked');
  assert.equal(revoked.needsPrompt, false);
  assert.equal(revoked.showRevoke, false);
  assert.equal(bundle.__ownerConsentPromptNode(revoked, { onAction: () => assert.fail('revoke не переспрашивает') }), null);
  /* Подтверждение показано человеку, но действий в нём нет. */
  const after = bundle.__ownerConsentPromptNode(revoked, {
    onAction: () => assert.fail('подсказка после revoke без действий'),
    note: { tone: 'ok', text: 'Доступ FT отозван, снимок обновлён.' },
  });
  assert.equal(buttons(after).length, 0);
  assert.equal(textOf(after).includes('Доступ FT отозван'), true);
});

await test('decline: prompt исчезает и не повторяется', () => {
  const bundle = loadBundle();
  const model = bundle.__ownerConsentModel({
    snapshot: snapshot({
      installMode: 'existing', status: 'declined', promptStatus: 'declined', needsPrompt: false,
      plannedBy: SECRETS.actor,
    }),
    lang: 'ru',
  });
  assert.equal(model.state, 'declined');
  assert.equal(model.needsPrompt, false);
  assert.equal(bundle.__ownerConsentPromptNode(model), null);
  const withNote = bundle.__ownerConsentPromptNode(model, {
    onAction: () => assert.fail('decline не переспрашивает'),
    note: { tone: 'ok', text: 'Владелец не разрешил доступ FT.' },
  });
  assert.equal(buttons(withNote).length, 0);
  assert.equal(textOf(withNote).includes('Владелец не разрешил'), true);
  assertNoSecrets(model, 'declined model');
  assertNoSecrets(withNote, 'declined note');
});

/* ------------------------------------------------------------------ */
/* 2. Host-mediated действие: только POST { action }                   */
/* ------------------------------------------------------------------ */

await test('POST /api/owner-consent: только { action }, без scope/targets/identity/actor', async () => {
  const bundle = loadBundle();
  const calls = [];
  const post = (requestPath, body) => { calls.push({ path: requestPath, body }); return Promise.resolve({ ok: true }); };
  for (const action of ['grant', 'decline', 'revoke']) {
    await bundle.__ownerConsentSubmit(action, post);
  }
  assert.equal(calls.length, 3);
  for (let index = 0; index < calls.length; index += 1) {
    const action = ['grant', 'decline', 'revoke'][index];
    assert.deepEqual(calls[index], { path: '/api/owner-consent', body: { action } });
    assert.deepEqual(Object.keys(calls[index].body), ['action'], 'в теле только action');
  }
  assert.deepEqual(bundle.__ownerConsentRequest('grant'), { path: '/api/owner-consent', body: { action: 'grant' } });
  assert.equal(bundle.__ownerConsentRequest('grant-all'), null);
  assert.equal(await bundle.__ownerConsentSubmit('grant-all', post), null);
  assert.equal(calls.length, 3, 'недопустимое действие не отправляется');
  assert.equal(await bundle.__ownerConsentSubmit('grant', null), null);
});

await test('нет self-grant: рендер и модель не шлют запрос; grant только по нажатию', () => {
  const bundle = loadBundle();
  const all = ['prompt', 'active', 'declined', 'revoked'];
  const snapshots = [
    snapshot(),
    snapshot({ status: 'granted', needsPrompt: false, consent: activeConsent(), consentState: 'active' }),
    snapshot({ status: 'declined', needsPrompt: false }),
    snapshot({ status: 'revoked', needsPrompt: false, consentState: 'revoked' }),
  ];
  for (let index = 0; index < all.length; index += 1) {
    const model = bundle.__ownerConsentModel({ snapshot: snapshots[index], lang: 'ru' });
    const calls = [];
    const node = bundle.__ownerConsentPromptNode(model, { onAction: (action) => calls.push(action) });
    assert.deepEqual(calls, [], 'состояние ' + all[index] + ' не шлёт действие при рендере');
    if (all[index] === 'prompt' || all[index] === 'active') assert.ok(buttons(node).length > 0, 'видное состояние без кнопок');
    else assert.equal(node, null, 'declined/revoked без подсказки не рисуют блок');
  }
  const block = ownerBlock();
  assert.equal(block.includes('/api/ft'), false, 'UI не вызывает FT endpoint');
  assert.equal(/activateFt|ftActivate|enableFt|ft-enable/iu.test(block), false, 'UI не активирует FT');
  assert.equal(block.split('/api/owner-consent').length - 1, 1, 'единственный owner-consent endpoint');
  assert.equal(block.includes('{ action }'), true);
  assert.equal(block.includes('scope:'), false, 'scope не собирается в браузере');
  assert.equal(block.includes('targets:'), false, 'targets не собираются в браузере');
  assert.equal(block.includes('identity:'), false, 'identity не собирается в браузере');
  assert.equal(block.includes('actor:'), false, 'actor не собирается в браузере');
  const submits = CLIENT_SOURCE.split('ownerConsentSubmit(').length - 1;
  const declarations = CLIENT_SOURCE.split('function ownerConsentSubmit(').length - 1;
  assert.equal(submits - declarations, 1, 'ownerConsentSubmit вызывается только из обработчика');
});

await test('вид: revoke идёт через подтверждение, ошибка и ответ обновляют снимок', () => {
  const start = CLIENT_SOURCE.indexOf('function runOwnerConsentAction');
  const end = CLIENT_SOURCE.indexOf('function renderSources', start);
  assert.ok(start > 0 && end > start, 'нет обработчиков owner consent в виде');
  const view = CLIENT_SOURCE.slice(start, end);
  assert.ok(view.includes('ownerConsentSubmit(action, postJson)'), 'действие идёт через host-mediated postJson');
  assert.ok(view.includes('action === "revoke-confirm" ? "revoke" : action'), 'подтверждение отзыва вызывает revoke');
  assert.ok(view.includes('action === "revoke") { setOwnerConsentUi((prev) => ({ ...prev, confirming: true'), 'первый клик только открывает подтверждение');
  assert.ok(view.includes('ownerConsent: snapshot'), 'ответ API обновляет payload.ownerConsent');
  assert.ok(view.includes('if (root) load(root);'), 'после ответа снимок перечитывается');
  assert.ok(view.includes('ownerConsentCodeText(text, code)'), 'ошибка переводится в человеческий текст по коду');
  assert.ok(view.includes('text.network'), 'сетевая ошибка — фиксированный текст, без message исключения');
  assert.equal(view.includes('failure.message'), false, 'message исключения не показывается');

  /* Смена воркспейса сбрасывает заметку/подтверждение вместе с остальным состоянием. */
  const resetStart = CLIENT_SOURCE.indexOf('function resetWorkspaceScopedState');
  const resetEnd = CLIENT_SOURCE.indexOf('React.useEffect', resetStart);
  const reset = CLIENT_SOURCE.slice(resetStart, resetEnd);
  assert.ok(reset.includes('setOwnerConsentUi({ busy: false, confirming: false, note: null })'),
    'смена воркспейса должна сбрасывать ownerConsentUi');
});

/* ------------------------------------------------------------------ */
/* 3. Ошибки, язык, aria, theme-tokens                                 */
/* ------------------------------------------------------------------ */

await test('ошибки: канонический код без утечек; сеть — fixed text', () => {
  const bundle = loadBundle();
  const language = bundle.__ownerConsentLocale.ru;
  const forbidden = bundle.__ownerConsentCodeText(language, 'actor-forbidden');
  assert.match(forbidden, /владелец/u);
  for (const code of ['request-invalid', 'owner-consent-unavailable', 'consent-not-found', 'already-granted', 'consent-persist-failed', 'consent-invalid']) {
    assert.equal(bundle.__ownerConsentCodeText(language, code), language.codes[code]);
  }
  const unknown = bundle.__ownerConsentCodeText(language, SECRETS.raw);
  assert.equal(unknown, language.failed);
  assert.equal(unknown.includes(SECRETS.raw), false, 'неизвестный код не эхом утекает');

  const model = bundle.__ownerConsentModel({
    snapshot: snapshot({ status: 'granted', needsPrompt: false, consent: activeConsent(), consentState: 'active' }),
    lang: 'ru',
  });
  const node = bundle.__ownerConsentPromptNode(model, {
    note: { tone: 'error', text: unknown }, onAction: () => {},
  });
  const alert = elements(node).find((item) => item.props.role === 'alert');
  assert.ok(alert, 'ошибка должна быть role=alert');
  assert.equal(alert.props['data-owner-consent-note'], 'error');
  assert.equal(textOf(node).includes(SECRETS.raw), false, 'DOM не показывает секретный код/сообщение');
});

await test('en: подписи и тексты; aria; theme-tokens без литеральных цветов', () => {
  const bundle = loadBundle();
  const model = bundle.__ownerConsentModel({ snapshot: snapshot(), lang: 'en' });
  assert.equal(model.lang, 'en');
  const node = bundle.__ownerConsentPromptNode(model, { onAction: () => {} });
  const text = textOf(node);
  assert.ok(text.includes('New Structure install'));
  assert.ok(text.includes('nodeMetadata') && text.includes('nodePrompts') && text.includes('nodeRuns'));
  assert.ok(text.includes('does not activate FT'));
  assert.ok(text.includes('Allow FT access') && text.includes('Do not allow'));
  assertButtonsAccessible(node);

  const block = ownerBlock();
  assert.equal(/#[0-9a-fA-F]{3,8}\b/u.test(block), false, 'в owner-consent UI есть литеральный цвет');
  for (const token of ['T.warn', 'T.border1', 'T.danger', 'T.bg1', 'S.hint', 'S.error', 'S.info']) {
    assert.ok(block.includes(token), 'нет theme-token ' + token);
  }
  assert.ok(block.includes('role: "region"') && block.includes('role: "group"') && block.includes('"alert"'));
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('OWNER CONSENT UI TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
