// The texts the app marks for translation, collected from the source: `tr` texts (with where each is
// used), counted nouns (format.ts NOUNS) and the names of the shipped catalogue (`named`).
//
// The texts and nouns are in src/i18n/<code>.json, the names of all languages in src/i18n/names.json.
//
//   node scripts/i18n.mjs            what each language file lacks, or holds without need
//   node scripts/i18n.mjs --prune    also drops from the files what the source no longer has
//   node scripts/i18n.mjs --list     every text with its uses, as JSON (for a translator)
//
// tests/i18n.test.ts runs the same check, and looks at the translations themselves.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const DIR = path.join(SRC, 'i18n');

/** The template literal that starts at `at` (its backquote): its key, and where it ends. */
function template(code, at) {
  const parts = [''];
  let i = at + 1;
  while (code[i] !== '`') {
    if (i >= code.length) throw new Error(`a text is not closed: ${code.slice(at, at + 60)}`);
    if (code[i] === '\\') {
      parts[parts.length - 1] += code.slice(i, i + 2);
      i += 2;
    } else if (code[i] === '$' && code[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (depth) {
        if (code[i] === '`') i = template(code, i).end;
        else if (code[i] === "'" || code[i] === '"') i = code.indexOf(code[i], i + 1) + 1;
        else {
          if (code[i] === '{') depth++;
          if (code[i] === '}') depth--;
          i++;
        }
      }
      parts.push('');
    } else parts[parts.length - 1] += code[i++];
  }
  const cooked = parts.map((p) => p.replace(/\\(u[0-9a-f]{4}|.)/gis, (_, e) => (e[0] === 'u' && e.length === 5 ? String.fromCharCode(parseInt(e.slice(1), 16)) : e === 'n' ? '\n' : e)));
  return { key: cooked.reduce((a, s, k) => `${a}{${k - 1}}${s}`), end: i + 1 };
}

function sources(dir = SRC) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'wasm' || e.name === 'i18n' ? [] : sources(p);
    return /\.(ts|svelte)$/.test(e.name) ? [p] : [];
  });
}

const numbered = (name) => {
  let n = 0;
  return name.replace(/\d+(?:,\d+)?/g, () => `{${n++}}`);
};

/** Everything to translate: texts with the lines that use them, counted nouns, catalogue names. */
export function collect() {
  const texts = new Map();
  const names = new Set();
  let plurals = [];
  for (const file of sources()) {
    const code = readFileSync(file, 'utf8');
    const rel = path.relative(SRC, file).replaceAll('\\', '/');
    if (rel === 'lib/i18n.svelte.ts') continue;
    for (const m of code.matchAll(/(?<![\w$.])tr`/g)) {
      const { key, end } = template(code, m.index + 2);
      const from = code.lastIndexOf('\n', m.index) + 1;
      const to = code.indexOf('\n', end);
      const line = code.slice(Math.max(from, m.index - 110), Math.min(to < 0 ? code.length : to, end + 60)).trim();
      if (!texts.has(key)) texts.set(key, []);
      texts.get(key).push(`${rel}: ${line}`);
    }
    for (const m of code.matchAll(/(?<![\w$.])named\('([^']+)'[,)]/g)) names.add(numbered(m[1]));
    if (rel === 'lib/format.ts') {
      const nouns = /export const NOUNS = \{([\s\S]*?)\n\}/.exec(code)[1];
      plurals = [...nouns.matchAll(/\[([^\]]+)\]/g)].map((x) => x[1].replace(/['\s]/g, '').split(',').join('|'));
    }
    if (rel === 'lib/site-catalogue.ts') for (const m of code.matchAll(/\b(?:group|name): "([^"]+)"/g)) names.add(numbered(m[1]));
  }
  return { texts, plurals, names: [...names] };
}

export function languageFiles() {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.json') && f !== 'paste-words.json' && f !== 'names.json')
    .map((f) => ({ lang: f.slice(0, -5), file: path.join(DIR, f), dict: JSON.parse(readFileSync(path.join(DIR, f), 'utf8')) }));
}

const NAMES = path.join(DIR, 'names.json');

/** The shipped names: `{ "ФК {0} мм": { "en": "…", … }, … }`. */
export const shippedNames = () => JSON.parse(readFileSync(NAMES, 'utf8'));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const all = collect();
  const want = { texts: [...all.texts.keys()], plurals: all.plurals, names: all.names };
  if (process.argv.includes('--list')) {
    console.log(JSON.stringify({ ...want, texts: [...all.texts].map(([text, uses]) => ({ text, uses })) }, null, 1));
  } else {
    console.log(`${want.texts.length} texts, ${want.plurals.length} counted nouns, ${want.names.length} catalogue names`);
    const names = shippedNames();
    const unnamed = Object.keys(names).filter((k) => !want.names.includes(k));
    if (unnamed.length) console.log(`names.json: without need ${unnamed.length}`, unnamed.slice(0, 5));
    if (process.argv.includes('--prune')) {
      const kept = want.names.filter((k) => k in names).map((k) => ` ${JSON.stringify(k)}: ${JSON.stringify(names[k])}`);
      writeFileSync(NAMES, `{\n${kept.join(',\n')}\n}\n`);
    }
    for (const { lang, file, dict } of languageFiles()) {
      const lacks = want.names.filter((k) => !names[k]?.[lang]);
      const extra = [];
      for (const part of ['texts', 'plurals']) {
        const have = dict[part] ?? {};
        lacks.push(...want[part].filter((k) => !(k in have)));
        extra.push(...Object.keys(have).filter((k) => !want[part].includes(k)));
        if (process.argv.includes('--prune')) dict[part] = Object.fromEntries(want[part].filter((k) => k in have).map((k) => [k, have[k]]));
      }
      if (process.argv.includes('--prune')) writeFileSync(file, `${JSON.stringify(dict, null, 1)}\n`);
      if (lacks.length || extra.length) console.log(`${lang}: lacks ${lacks.length}, without need ${extra.length}`, lacks.slice(0, 5), extra.slice(0, 5));
    }
  }
}
