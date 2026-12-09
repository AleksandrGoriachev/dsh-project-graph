/**
 * 0474: токенизация оболочки и редиректы — отдельный модуль, чтобы
 * lib/shell-write.js оставался в лимите 1000 строк.
 *
 * Слив в файловые дескрипторы (`2>&1`, `>&2`, `&>file`) — не запись в путь;
 * `/dev/null`, `/dev/stdout`, `/dev/stderr` — тоже не запись. Запись в реальный
 * файл остаётся операцией и классифицируется по пути. Heredoc/here-string
 * (`<<EOF`, `<<<`) — вход, а не запись.
 */

/** Токенизация: слова и операторы; кавычки снимаются, пути сохраняются. */
export function tokenizeShell(command) {
  const tokens = [];
  let word = '';
  let hasWord = false;
  let quoted = false;
  const pushWord = () => {
    if (!hasWord) return;
    tokens.push({ type: 'word', value: word, quoted });
    word = '';
    hasWord = false;
    quoted = false;
  };
  const readRedirect = (index) => {
    const char = command[index];
    if (char === '<') {
      if (command[index + 1] === '<' && command[index + 2] === '<') return { op: '<<<', length: 3 };
      return { op: '<', length: command[index + 1] === '<' ? 2 : 1 };
    }
    let offset = index + 1;
    if (command[offset] === '>') return { op: '>>', length: 2 };
    if (command[offset] === '|') return { op: '>', length: 2 };
    if (command[offset] === '&') {
      offset += 1;
      const start = offset;
      while (offset < command.length && /[0-9-]/u.test(command[offset])) offset += 1;
      /* 0474-R1: `>&1`/`>&2`/`>&-` — дублирование fd; `>& file` — цель-файл. */
      return { op: '>&', length: offset - index, dup: offset > start };
    }
    return { op: '>', length: 1 };
  };
  let index = 0;
  while (index < command.length) {
    const char = command[index];
    if (char === "'" || char === '"') {
      const quote = char;
      hasWord = true;
      quoted = true;
      index += 1;
      while (index < command.length && command[index] !== quote) {
        if (quote === '"' && command[index] === '\\' && index + 1 < command.length) {
          const next = command[index + 1];
          if (next === '"' || next === '\\' || next === '$' || next === '`' || next === '\n') {
            word += next;
            index += 2;
            continue;
          }
          word += '\\';
          index += 1;
          continue;
        }
        word += command[index];
        index += 1;
      }
      if (index < command.length) index += 1;
      continue;
    }
    if (char === '\\') {
      const next = command[index + 1];
      if (next === undefined) {
        word += '\\';
        hasWord = true;
        index += 1;
        continue;
      }
      if (/\s/u.test(next) || next === '"' || next === "'" || next === '\\') {
        word += next;
        hasWord = true;
        quoted = true;
        index += 2;
        continue;
      }
      word += '\\';
      hasWord = true;
      index += 1;
      continue;
    }
    if (char === '\n') {
      pushWord();
      tokens.push({ type: 'op', value: ';' });
      index += 1;
      continue;
    }
    if (/\s/u.test(char)) {
      pushWord();
      index += 1;
      continue;
    }
    if (char === '>' || char === '<' || (char === '&' && command[index + 1] === '>')) {
      if (/^\d+$/u.test(word) && !quoted) {
        word = '';
        hasWord = false;
      }
      if (char === '&' && command[index + 1] === '>') index += 1;
      const redirect = readRedirect(index);
      tokens.push({ type: redirect.op === '>' || redirect.op === '>>' || redirect.op === '>&' ? 'redirect' : 'input',
        value: redirect.op, dup: redirect.dup === true });
      index += redirect.length;
      continue;
    }
    if (command.startsWith('&&', index) || command.startsWith('||', index)) {
      pushWord();
      tokens.push({ type: 'op', value: command.slice(index, index + 2) });
      index += 2;
      continue;
    }
    if (char === '|' || char === ';' || char === '(' || char === ')' || char === '&') {
      pushWord();
      tokens.push({ type: 'op', value: char });
      index += 1;
      continue;
    }
    word += char;
    hasWord = true;
    index += 1;
  }
  pushWord();
  return tokens;
}

/** Дескриптор или файловое устройство: слив потоков, не запись в путь. */
export function nullRedirect(target) {
  const value = String(target || '').trim();
  return value === '&1' || value === '&2' || value === '&0' || value === '&-'
    || value === '/dev/null' || value === '/dev/stdout' || value === '/dev/stderr' || value === '/dev/tty';
}

/** 0468: простые команды и операторы в исходном порядке (для отслеживания cwd). */
export function itemsOf(tokens) {
  const items = [];
  let argv = [];
  let redirects = [];
  const flush = () => {
    if (argv.length > 0 || redirects.length > 0) items.push({ type: 'segment', argv, redirects });
    argv = [];
    redirects = [];
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === 'word') {
      argv.push(token);
      continue;
    }
    if (token.type === 'op') {
      flush();
      items.push({ type: 'op', value: token.value });
      continue;
    }
    if (token.type === 'redirect') {
      /* 0474-R1: цифры после `>&` — дублирование fd; `>&` без цифр — цель-файл. */
      if (token.value === '>&' && token.dup === true) continue;
      const next = tokens[index + 1];
      if (!next || next.type !== 'word') {
        redirects.push({ target: '', unresolved: true });
        continue;
      }
      redirects.push({ target: next.value });
      index += 1;
      continue;
    }
    if (token.type === 'input' && tokens[index + 1] && tokens[index + 1].type === 'word') index += 1;
  }
  flush();
  return items;
}

/*
 * 0480: inline `node -e` с порождением процессов или вычислением кода —
 * запись не доказуема. В чувствительном cwd также динамическая сборка имени
 * (`'child'+'_process'`, `globalThis['requ'+'ire']`) — неизвестный доступ.
 */
const INLINE_PROCESS = /\b(?:child_process|execSync|execFileSync|spawnSync|exec|spawn|fork|eval|Function)\b/u;
const INLINE_DYNAMIC = /['"`]\s*\+\s*['"`]|\b(?:globalThis|process|require)\s*\[/u;

/** Признак порождения процесса/вычисления кода в inline-коде. */
export function inlineProcessSpawn(code, sensitive = false) {
  const text = String(code || '');
  return INLINE_PROCESS.test(text) || (sensitive === true && INLINE_DYNAMIC.test(text));
}
