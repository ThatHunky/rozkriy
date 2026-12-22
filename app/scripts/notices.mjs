// Writes src/assets/notices.txt: the open-source parts that ship inside the program, with their
// copyright notices and licences, as those licences ask. The program shows it in Settings.
//
//   node scripts/notices.mjs           writes the file (after any change of a dependency)
//   node scripts/notices.mjs --check   fails when the file is not what would be written (CI)
//
// What ships is read from the lock files, for every system the program is built for, so the file is
// the same wherever it is made. Needs the Rust packages (cargo fetches them) and node_modules.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(app, 'src/assets/notices.txt');
/** Licence texts kept here because the package itself comes without one (from its repository). */
const KEPT = path.join(app, 'scripts/notices');

const SYSTEMS = ['x86_64-pc-windows-msvc', 'x86_64-apple-darwin', 'aarch64-apple-darwin', 'x86_64-unknown-linux-gnu'];

/** Packages published without a licence file, and the kept text of each. */
const KEPT_FOR = [
  [/^(objc2.*|block2|dispatch2)$/, 'objc2.txt'],
  [/^webview2-com(-sys|-macros)?$/, 'webview2-rs.txt'],
  [/^dlopen2(_derive)?$/, 'dlopen2.txt'],
  [/^alloc-(no-)?stdlib$/, 'rust-alloc-no-stdlib.txt'],
  [/^libappindicator(-sys)?$/, 'libappindicator-rs.txt'],
  [/^selectors$/, 'mpl-2.0.txt'],
  [/^@pdf-lib\/fontkit$/, 'fontkit.txt'],
  [/^@tauri-apps\/plugin-/, 'tauri-plugins.txt'],
];

const read = (file) => readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();

/** Every package linked into `root`: its normal dependencies, without build tools and macros, which
 *  run while the program is built and are not in it. */
function rustPackages(manifest, root, systems) {
  const meta = JSON.parse(
    execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifest, ...systems.flatMap((s) => ['--filter-platform', s])], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'inherit'],
    }),
  );
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const isMacro = (p) => p.targets.some((t) => t.kind.includes('proc-macro'));
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id) || isMacro(packages.get(id))) return;
    seen.add(id);
    for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg);
  };
  visit(meta.packages.find((p) => p.name === root).id);
  return [...seen]
    .map((id) => packages.get(id))
    .filter((p) => p.source)
    .map((p) => ({ name: p.name, version: p.version, license: p.license, url: p.repository ?? `https://crates.io/crates/${p.name}`, dir: path.dirname(p.manifest_path) }));
}

/** The npm packages in the built page: `dependencies` with theirs, and Svelte's own runtime. */
function npmPackages() {
  const lock = JSON.parse(readFileSync(path.join(app, 'package-lock.json'), 'utf8')).packages;
  return Object.entries(lock)
    .filter(([at, p]) => at && (!p.dev || at === 'node_modules/svelte'))
    .map(([at, p]) => {
      const dir = path.join(app, at);
      const { repository } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const url = (typeof repository === 'string' ? repository : repository?.url) ?? '';
      const name = at.replace(/^.*node_modules\//, '');
      return {
        name,
        version: p.version,
        license: p.license,
        url: /^(git\+)?https:/.test(url) ? url.replace(/^git\+/, '').replace(/\.git$/, '') : `https://www.npmjs.com/package/${name}`,
        dir,
      };
    });
}

/** A package's licence files: its own at the top, and those of other people's code within it (ring's
 *  fiat, the Unicode tables of regex-syntax). Not of what is there but not built in: libdbus-sys
 *  carries D-Bus itself, and the program uses the system's. */
function licenceFiles(dir) {
  const named = (f) => /^(licen[sc]e|copying|copyright|notice|unlicense|third-?party)/i.test(f) && !/\.(spdx|rs|js|ts)$/i.test(f);
  const files = [];
  const within = [];
  const look = (at) => {
    for (const e of readdirSync(path.join(dir, at), { withFileTypes: true })) {
      const f = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!['node_modules', 'tests', 'examples', 'benches', 'vendor/dbus'].includes(f)) look(f);
      } else if (named(e.name)) (at || /^third/i.test(e.name) ? within : files).push(f);
    }
  };
  look('');
  return { files: files.sort(), within: within.sort() };
}

/** The texts to give for a package. Of licences to choose from (`OR`), MIT where it is offered;
 *  notices, copyright lists and the licences of parts within the package always. */
function texts(p) {
  const { files, within } = licenceFiles(p.dir);
  if (!files.length) {
    const kept = KEPT_FOR.find(([name]) => name.test(p.name));
    if (!kept) throw new Error(`${p.name} ${p.version} (${p.license}) has no licence file: put its text in scripts/notices and name it in KEPT_FOR`);
    return [read(path.join(KEPT, kept[1]))];
  }
  let chosen = files;
  if (!/\bAND\b/.test(p.license)) {
    const mit = files.filter((f) => /^licen[sc]e[-_.]mit(\.md|\.txt)?$/i.test(f));
    const others = /apache|zlib|cc0|mit0|0bsd|unlicense|bsd|isc|^copying$|licen[sc]e[-_.]mit/i;
    if (/\bMIT\b/.test(p.license) && mit.length) chosen = files.filter((f) => mit.includes(f) || !others.test(f));
  }
  return [...chosen, ...within].map((f) => read(path.join(p.dir, f))).filter(Boolean);
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0);

function build() {
  const all = new Map();
  const found = [
    ...rustPackages(path.join(app, 'src-tauri/Cargo.toml'), 'rozkriy', SYSTEMS),
    ...rustPackages(path.join(app, '../Cargo.toml'), 'cut-wasm', ['wasm32-unknown-unknown']),
    ...npmPackages(),
  ];
  for (const p of found) all.set(`${p.name} ${p.version}`, { ...p, texts: texts(p) });
  const packages = [
    ...all.values(),
    { name: 'Noto Sans', version: '', license: 'OFL-1.1', url: 'https://github.com/notofonts/latin-greek-cyrillic', texts: [read(path.join(app, 'src/assets/fonts/OFL.txt'))] },
    { name: 'Microsoft WebView2 SDK loader (Windows)', version: '', license: 'BSD-3-Clause', url: 'https://www.nuget.org/packages/Microsoft.Web.WebView2', texts: [read(path.join(KEPT, 'webview2-sdk.txt'))] },
    { name: 'brotli.js (in @pdf-lib/fontkit)', version: '', license: 'Apache-2.0', url: 'https://github.com/foliojs/brotli.js', texts: [read(path.join(KEPT, 'brotli.txt'))] },
    { name: 'Font metrics of the 14 PDF core fonts (in @pdf-lib/standard-fonts)', version: '', license: 'APAFML', url: 'https://github.com/Hopding/standard-fonts', texts: [read(path.join(KEPT, 'adobe-afm.txt'))] },
    { name: 'Vite (its loader in the built page)', version: '', license: 'MIT', url: 'https://github.com/vitejs/vite', texts: [read(path.join(app, 'node_modules/vite/LICENSE.md')).split(/^# Licenses of bundled/m)[0].trim()] },
    { name: 'Rust standard library', version: '', license: 'MIT OR Apache-2.0', url: 'https://github.com/rust-lang/rust', texts: [read(path.join(KEPT, 'rust.txt'))] },
  ].sort(byName);

  // One text is written once, under all the packages that carry it.
  const groups = new Map();
  for (const p of packages) {
    for (const text of p.texts) {
      const key = text.replace(/\s+/g, ' ');
      if (!groups.has(key)) groups.set(key, { text, of: [] });
      groups.get(key).of.push(p);
    }
  }
  const label = (p) => [p.name, p.version].filter(Boolean).join(' ');
  const line = '='.repeat(80);
  const parts = [
    'OPEN-SOURCE NOTICES',
    `The program contains the open-source parts listed here. Each stays under its own licence; the\ncopyright notices and licence texts follow the list. The source code of each part, including those\nunder the Mozilla Public License 2.0, is at the address beside its name.`,
    `The AppImage for Linux also carries libraries of the Linux system it was built on (GTK, WebKitGTK\nand those they need), some under the GNU Lesser General Public License, whose text is at the\nend. They are the unchanged libraries of Ubuntu 22.04; their source code is at\nhttps://packages.ubuntu.com/jammy/ (each package's page links it).`,
    packages.map((p) => `${label(p)} | ${p.license.replace(/\s*\/\s*/g, ' OR ')} | ${p.url}`).join('\n'),
    ...[...groups.values()].map((g) => `${line}\n${g.of.map(label).join(', ')}\n${line}\n\n${g.text}`),
    `${line}\nLibraries of the Linux system in the AppImage\n${line}\n\n${read(path.join(KEPT, 'lgpl-2.1.txt'))}`,
  ];
  return `${parts.join('\n\n')}\n`;
}

const text = build();
if (process.argv.includes('--check')) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') !== text) {
    console.error('src/assets/notices.txt is out of date: run «node scripts/notices.mjs»');
    process.exit(1);
  }
  console.log('src/assets/notices.txt is up to date');
} else {
  writeFileSync(OUT, text);
  console.log(`${OUT}: ${(text.length / 1024).toFixed(0)} KB`);
}
