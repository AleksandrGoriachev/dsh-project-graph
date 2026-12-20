/**
 * 0649: установка плагина структуры из релиза — link-на-копию и пакет.
 *
 * `updateCopiedInstall`: профиль ссылается не в git-каталог, а в установленную
 * копию (`<plugins>/<name>-<версия>`): скачать ассет, разложить
 * `<plugins>/<name>-<latest>`, переключить симлинк профиля.
 * `installFromRelease`: DSH 0.2.1+ отвечает already-installed на installBundle
 * поверх пакета, поэтому прежний бандл сначала удаляется, а при сбое установки
 * восстанавливается.
 * Исключения наружу не выходят: сбой возвращается статусом, причиной, кодом и
 * рецептом. Сеть и tar — подменяемые шаги (`fetchAsset`, `extract`).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Хвост имени каталога вида `1.0.9` или `1.0.9-beta.1`. */
const VERSION_SUFFIX = /^\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$/u;

function messageOf(error) {
  return error && error.message ? String(error.message) : String(error);
}
/** Отказ с причиной и рецептом — единственная форма провала обоих экспортов. */
function refusal(status, code, reason, fix) {
  return { status, updated: false, code, reason, fix };
}
/** Корень плагинов: родитель `<name>-<версия>`, иначе `~/.dsh/plugins`. */
function pluginRootOf(linkPath, name) {
  const base = path.basename(linkPath);
  if (base.startsWith(name + '-') && VERSION_SUFFIX.test(base.slice(name.length + 1))) return path.dirname(linkPath);
  return path.join(os.homedir(), '.dsh', 'plugins');
}

/** Манифест каталога как объект, или null: битый package.json — не манифест. */
function readManifest(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function manifestIdentity(manifest) {
  return {
    name: manifest && typeof manifest.name === 'string' ? manifest.name.trim() : '',
    version: manifest && typeof manifest.version === 'string' ? manifest.version.trim() : '',
  };
}

/** lstat-ссылка: existsSync следует за ссылкой и висячую ссылку не видит. */
function isLink(target) {
  try { return fs.lstatSync(target).isSymbolicLink(); } catch { return false; }
}

/** Настоящий каталог или файл на месте ссылки профиля — отказ, а не удаление. */
function profileSlotProblem(slot) {
  let stat = null;
  try { stat = fs.lstatSync(slot); } catch { return null; }
  if (stat.isSymbolicLink()) return null;
  return stat.isDirectory()
    ? refusal(409, 'link-occupied', 'в профиле на месте плагина настоящий каталог, а не ссылка: ' + slot,
      'Удалите ' + slot + ' вручную (Настройки → Плагины) и повторите: панель не стирает пакет.')
    : refusal(409, 'link-occupied', 'на месте плагина в профиле не ссылка: ' + slot,
      'Уберите ' + slot + ' вручную и повторите.');
}

/** Заменить ссылку профиля на target; настоящий каталог — отказ, не удаление. */
function switchProfileLink(slot, target) {
  fs.mkdirSync(path.dirname(slot), { recursive: true });
  if (fs.existsSync(slot) || isLink(slot)) {
    const problem = profileSlotProblem(slot);
    if (problem) throw Object.assign(new Error(problem.reason), { code: problem.code, fix: problem.fix });
    fs.unlinkSync(slot);
  }
  fs.symlinkSync(target, slot, process.platform === 'win32' ? 'junction' : 'dir');
}

/** Скачать ассет: байты подменяются тестом, по умолчанию — fetch. */
async function downloadAsset(assetUrl, file, fetchAsset) {
  if (typeof fetchAsset === 'function') {
    const bytes = await fetchAsset(assetUrl);
    fs.writeFileSync(file, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
    return;
  }
  const response = await fetch(assetUrl, { redirect: 'follow', headers: { Accept: 'application/gzip, application/octet-stream' } });
  if (!response || response.ok !== true) {
    throw new Error('не удалось скачать ассет: HTTP ' + (response && response.status !== undefined ? response.status : '?'));
  }
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
}

function untarArchive(file, dir) {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', file, '-C', dir], { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('tar завершился с кодом ' + code + (stderr.trim() ? ': ' + stderr.trim() : '')));
    });
  });
}

/** Манифест распакованного пакета: наш пакет и ожидаемая версия. */
function checkPackage(packageDir, name, latest) {
  const manifest = readManifest(packageDir);
  if (!manifest) return refusal(409, 'no-manifest', 'в распакованном ассете нет package.json',
    'Проверьте, что в релизе лежит .tgz с каталогом package/, и повторите.');
  const identity = manifestIdentity(manifest);
  if (identity.name !== name) return refusal(409, 'wrong-package',
    'в релизе другой пакет: ' + (identity.name || 'без имени') + ', ожидался ' + name,
    'Проверьте ассет релиза: панель ставит только ' + name + '.');
  if (identity.version !== latest) return refusal(409, 'version-mismatch',
    'в релизе версия ' + (identity.version || 'без версии') + ', ожидалась ' + latest,
    'Дождитесь сборки ' + latest + ' или проверьте тег релиза и повторите.');
  return null;
}

/**
 * Обновить link-на-копию из релиза.
 * @param options - `{ name, linkPath, profileDir, latest, assetUrl, fetchAsset?, extract? }`.
 * @returns `{ status, updated, version?, reason?, code?, fix? }`; исключения наружу не выходят.
 */
export async function updateCopiedInstall(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const rawLink = typeof input.linkPath === 'string' ? input.linkPath.trim() : '';
  const profileDir = typeof input.profileDir === 'string' ? input.profileDir.trim() : '';
  const latest = typeof input.latest === 'string' ? input.latest.trim() : '';
  const assetUrl = typeof input.assetUrl === 'string' ? input.assetUrl.trim() : '';
  if (!name || !rawLink || !profileDir || !latest || !assetUrl) {
    return refusal(409, 'no-install-data', 'для обновления копии нужны имя плагина, каталог ссылки, профиль, версия и ассет',
      'Перезапустите DSH, чтобы панель увидела профиль и релиз, и повторите.');
  }
  const linkPath = path.resolve(rawLink);
  const pluginsRoot = pluginRootOf(linkPath, name);
  const target = path.join(pluginsRoot, name + '-' + latest);
  const slot = path.join(profileDir, 'node_modules', name);
  /* Настоящий каталог в профиле — отказ до скачивания: чужой пакет не стираем. */
  const occupied = profileSlotProblem(slot);
  if (occupied) return occupied;
  let tempDir = null;
  let stage = 'download';
  try {
    const existing = readManifest(target);
    if (existing && manifestIdentity(existing).version === latest) {
      switchProfileLink(slot, target);
      return { status: 200, updated: true, version: latest,
        reason: 'версия ' + latest + ' уже разложена — ссылка профиля переключена, перезапустите DSH' };
    }
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-release-'));
    const archive = path.join(tempDir, 'release.tgz');
    const unpacked = path.join(tempDir, 'unpacked');
    fs.mkdirSync(unpacked, { recursive: true });
    await downloadAsset(assetUrl, archive, input.fetchAsset);
    stage = 'extract';
    if (typeof input.extract === 'function') await input.extract({ file: archive, dir: unpacked });
    else await untarArchive(archive, unpacked);
    stage = 'install';
    const packageDir = path.join(unpacked, 'package');
    const wrong = checkPackage(packageDir, name, latest);
    if (wrong) return wrong;
    fs.rmSync(target, { recursive: true, force: true });
    try {
      fs.renameSync(packageDir, target);
    } catch {
      fs.cpSync(packageDir, target, { recursive: true });
    }
    switchProfileLink(slot, target);
    return { status: 200, updated: true, version: latest,
      reason: 'поставлена версия ' + latest + ' из релиза — перезапустите DSH' };
  } catch (error) {
    const code = error && error.code ? String(error.code) : stage + '-failed';
    const status = code === 'download-failed' || code === 'extract-failed' ? 502 : 409;
    return refusal(status, code, messageOf(error), (error && error.fix)
      || 'Проверьте сеть и релиз ' + latest + '; установка профиля не тронута — повторите.');
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* временный каталог не судьба */ }
    }
  }
}

function versionFromSpec(spec) {
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\.tgz(?:\?.*)?$/u.exec(spec);
  return match ? match[1] : null;
}

/**
 * Заменить установленный пакет релизом: удалить прежний бандл, поставить spec и
 * при сбое вернуть прежний источник. DSH 0.2.1+ без удаления отвечает
 * already-installed, поэтому remove — часть обновления.
 * @param options - `{ name, spec, manager }`; manager — служба pluginManager.
 * @returns `{ status, updated, version?, reason?, code?, fix? }`.
 */
export async function installFromRelease(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const spec = typeof input.spec === 'string' ? input.spec.trim() : '';
  const manager = input.manager;
  if (!spec) {
    return refusal(409, 'no-spec', 'не передана ссылка на релиз — кнопке нечего ставить',
      'Проверьте, что в релизе есть файл .tgz, и нажмите «Обновить» снова.');
  }
  if (!manager || typeof manager.installBundle !== 'function') {
    return refusal(503, 'no-manager', 'служба pluginManager недоступна в этом хосте',
      'Проверьте, что в DSH загружен плагин управления плагинами, и перезапустите DSH.');
  }
  let previous = null;
  let removed = false;
  if (typeof manager.listBundles === 'function') {
    try {
      const rows = await manager.listBundles();
      const row = Array.isArray(rows) ? rows.find((item) => item && item.name === name) : null;
      if (row && row.removable === false) return refusal(409, 'not-removable',
        'плагин ' + name + ' нельзя удалить из профиля',
        'Удалите его в «Настройки → Плагины» вручную и нажмите «Обновить» снова.');
      if (row) previous = typeof row.source === 'string' && row.source.trim() ? row.source.trim() : null;
    } catch {
      /* Сбой списка не блокирует установку: путь installBundle остаётся рабочим. */
    }
  }
  try {
    if (typeof manager.removeBundle === 'function') {
      await manager.removeBundle(name);
      removed = true;
    }
  } catch (error) {
    const code = error && (error.code || error.name);
    if (code !== 'not-installed' && code !== 'unknown-plugin' && code !== 'not-removable') return refusal(
      409, String(code || 'remove-failed'), 'не удалось удалить прежнюю версию ' + name + ': ' + messageOf(error),
      'Удалите ' + name + ' в «Настройки → Плагины» и нажмите «Обновить» снова.');
  }
  try {
    const result = await manager.installBundle(spec);
    const version = result && result.version ? String(result.version) : versionFromSpec(spec);
    return { status: 200, updated: true, ...(version ? { version } : {}),
      reason: version ? 'поставлена версия ' + version + ' из релиза — перезапустите DSH'
        : 'пакет ' + name + ' заменён релизом — перезапустите DSH' };
  } catch (error) {
    const failure = refusal(409, 'install-failed', 'установка из релиза отклонена: ' + messageOf(error),
      'Проверьте сеть и ассет релиза и повторите.');
    if (removed && previous) {
      try {
        await manager.installBundle(previous);
        failure.reason += ' — прежняя установка восстановлена';
        failure.fix = 'Плагин остался в прежнем виде (' + previous + '). Проверьте сеть и повторите.';
        failure.restored = true;
      } catch (restoreError) {
        failure.reason += ' — восстановить прежнюю установку не удалось: ' + messageOf(restoreError);
        failure.fix = 'Поставьте плагин вручную: ' + previous + '.';
        failure.restored = false;
      }
    }
    return failure;
  }
}
