#!/usr/bin/env node
/**
 * 0493: консолидация хранилищ project-graph.
 *
 * По умолчанию только сухой прогон. --apply --yes сливает дубли и мёртвые
 * тестовые каталоги убирает; дубль переименовывается, а не удаляется.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyHygiene, planHygiene } from '../lib/store-hygiene.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 7;
const STORE_DIR_NAME = 'project-graph';

function usage() {
  console.log('Использование: node tools/store-consolidate.mjs [--store DIR] [--older-than N] [--apply --yes]');
  console.log('  по умолчанию — сухой прогон, код 0');
  console.log('  --apply без --yes — отказ, код 2');
  console.log('  --store по умолчанию ~/.dsh/project-graph; ~/.dsh и чужие пути внутри него защищены');
}

function fail(message, code = 2) {
  console.error(message);
  process.exitCode = code;
}

function parse(argv) {
  const args = { apply: false, yes: false, olderThan: DEFAULT_DAYS, store: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { usage(); process.exit(0); }
    if (arg === '--apply') { args.apply = true; continue; }
    if (arg === '--yes') { args.yes = true; continue; }
    if (arg === '--dry-run') continue;
    if (arg.startsWith('--store=')) { args.store = arg.slice('--store='.length); continue; }
    if (arg === '--store') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('--store требует каталог');
      args.store = value; index += 1; continue;
    }
    if (arg.startsWith('--older-than=')) { args.olderThan = Number(arg.slice('--older-than='.length)); continue; }
    if (arg === '--older-than') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('--older-than требует число');
      args.olderThan = Number(value); index += 1; continue;
    }
    throw new Error('неизвестный аргумент: ' + arg);
  }
  if (!Number.isFinite(args.olderThan) || args.olderThan < 0) throw new Error('--older-than: нужно неотрицательное число');
  return args;
}

function real(value) {
  const resolved = path.resolve(value);
  try { return fs.realpathSync(resolved); } catch { return resolved; }
}

function within(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function resolveStore(explicit) {
  if (explicit) return path.resolve(explicit);
  const env = process.env.DSH_PROJECT_GRAPH_STORE;
  return env && env.trim() ? path.resolve(env.trim()) : path.join(os.homedir(), '.dsh', 'project-graph');
}

function guardStore(store) {
  const dsh = real(path.join(os.homedir(), '.dsh'));
  const allowed = path.join(dsh, STORE_DIR_NAME);
  for (const variant of [path.resolve(store), real(store)]) {
    if (within(dsh, variant)) throw Object.assign(new Error('хранилище не чистится: ' + variant
      + ' — это ~/.dsh, его предок или домашний каталог; укажите ~/.dsh/project-graph'), { exitCode: 2 });
    if (within(variant, dsh) && !within(variant, allowed)) throw Object.assign(new Error('хранилище не чистится: '
      + variant + ' — каталог внутри ~/.dsh; укажите ~/.dsh/project-graph'), { exitCode: 2 });
  }
  return store;
}

function main() {
  let args;
  try { args = parse(process.argv.slice(2)); } catch (error) { fail(String(error.message), 2); return; }
  let store;
  try { store = guardStore(resolveStore(args.store)); } catch (error) { fail(String(error.message), error.exitCode || 2); return; }
  if (args.apply && !args.yes) { fail('--apply требует --yes: сначала посмотрите сухой прогон', 2); return; }
  const olderThanMs = args.olderThan * DAY_MS;
  if (!args.apply) {
    const plan = planHygiene({ storeRoot: store, olderThanMs });
    console.log('СУХОЙ ПРОГОН: ' + store);
    console.log('хранилищ: ' + plan.totals.stores + ', мёртвых: ' + plan.totals.deadCount
      + ', объём мёртвых: ' + plan.totals.bytes + ' Б, групп дублей: ' + plan.totals.duplicateGroups);
    for (const row of plan.dead.slice(0, 10)) console.log('мёртвый: ' + row.dir);
    for (const group of plan.duplicates.slice(0, 10)) {
      const label = group.root || (group.boxes || []).join(', ');
      console.log('дубль: ' + (label || '<без корня>') + ' → ' + group.canonical
        + ' (других: ' + group.others.length + ', отметок сольётся: ' + (group.marks || 0) + ')');
      for (const other of group.others.slice(0, 10)) console.log('  ' + other);
    }
    if (plan.dead.length === 0 && plan.duplicates.length === 0) console.log('нечего делать');
    else console.log('что сделать: повторите с --apply --yes; дубли переименовываются, мёртвые тестовые удаляются');
    return;
  }
  const result = applyHygiene({ storeRoot: store, olderThanMs });
  if (!result.ok) { fail('остановлено: ' + result.error, 1); return; }
  if (result.renamed.length === 0 && result.deleted.length === 0) { console.log('нечего делать'); return; }
  console.log('ПРИМЕНЕНО: переименовано дублей ' + result.renamed.length + ', удалено мёртвых ' + result.deleted.length);
  for (const row of result.renamed) {
    console.log('переименован: ' + row.from + ' → ' + row.to);
    if (row.suffix > 0) console.log('имя занято, взят суффикс -' + row.suffix);
  }
  for (const dir of result.deleted) console.log('удалён: ' + dir);
}

main();
