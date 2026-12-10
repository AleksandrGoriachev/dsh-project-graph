import fs from 'node:fs';
import path from 'node:path';


/**
 * Контракт ящика: сначала объявленное имя, потом штатные, потом сам факт (задание 0450).
 *
 * Папка с живым контрактом `contract-folder-1.md` получала `draft`, потому что искались
 * только три имени. Теперь, если они не нашлись, контрактом считается первый файл в
 * КОРНЕ ящика, чьё имя начинается с `contract` (без учёта регистра) и оканчивается `.md`.
 * Источник виден в ответе: `declared` — имя из exchange.contract, `default` — штатное
 * имя, `legacy` — найденное по маске; legacy никогда не выдаёт себя за объявленный.
 *
 * @returns {{ name: string, source: 'declared'|'default'|'legacy', text: string } | null}
 */
export function findBoxContract(boxDir, declaredName) {
  const candidates = [];
  const declared = typeof declaredName === 'string' ? declaredName.trim() : '';
  if (declared) candidates.push({ name: declared, source: 'declared' });
  for (const name of ['contract.md', 'exchange.contract']) {
    if (!candidates.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
      candidates.push({ name, source: 'default' });
    }
  }
  for (const item of candidates) {
    const file = path.join(boxDir, item.name);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    try {
      return { name: item.name, source: item.source, text: fs.readFileSync(file, 'utf8') };
    } catch {
      /* имя занято, но не читается — ищем дальше */
    }
  }
  let entries = [];
  try {
    entries = fs.readdirSync(boxDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const legacy = entries
    .filter((entry) => entry.isFile())
    .map((entry) => String(entry.name || ''))
    .filter((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith('contract') && lower.endsWith('.md');
    })
    .sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()));
  for (const name of legacy) {
    try {
      return { name, source: 'legacy', text: fs.readFileSync(path.join(boxDir, name), 'utf8') };
    } catch {
      /* файл исчез между readdir и чтением — следующий кандидат */
    }
  }
  return null;
}

/**
 * Ветки ящика: объявленные `exchange.threads` ∪ каталоги `<box>/threads/*` (задание 0450).
 *
 * Письмо из ветки, созданной на диске, но не объявленной, сканер уже видел
 * (`messageFiles` читает всё дерево), а перечень веток и счётчики — нет. Теперь
 * источник каждой ветки назван: `declared`, `disk` или `both`.
 *
 * @returns {{ name: string, source: 'declared'|'disk'|'both' }[]}
 */
export function boxThreadUnion(folder, boxDir) {
  const exchange = folder && folder.exchange && typeof folder.exchange === 'object' ? folder.exchange : null;
  const declared = [];
  if (exchange && Array.isArray(exchange.threads)) {
    for (const item of exchange.threads) {
      if (typeof item !== 'string') continue;
      const name = item.trim();
      if (name && !declared.some((other) => other.toLowerCase() === name.toLowerCase())) declared.push(name);
    }
  }
  const onDisk = [];
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(boxDir, 'threads'), { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = String(entry.name || '').trim();
    if (name && !onDisk.some((other) => other.toLowerCase() === name.toLowerCase())) onDisk.push(name);
  }
  /* Объединение: объявленные в порядке объявления, затем только те, что есть на диске. */
  const result = [];
  for (const name of declared) {
    const exists = onDisk.some((other) => other.toLowerCase() === name.toLowerCase());
    result.push({ name, source: exists ? 'both' : 'declared' });
  }
  const declaredKeys = new Set(declared.map((name) => name.toLowerCase()));
  for (const name of onDisk) {
    if (declaredKeys.has(name.toLowerCase())) continue;
    result.push({ name, source: 'disk' });
  }
  return result;
}

/** Ветка письма: первый каталог под `<box>/threads`; письмо в threads/ или корне — без ветки. */
export function letterThreadOf(file, boxDir) {
  const rel = path.relative(path.join(boxDir, 'threads'), file);
  if (!rel || path.isAbsolute(rel) || rel.startsWith('..')) return '';
  const parts = rel.split(/[\\/]+/u).filter(Boolean);
  return parts.length >= 2 ? parts[0] : '';
}

