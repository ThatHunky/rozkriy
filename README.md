# Rozkriy («Розкрій»)

Free sheet-cutting optimiser for furniture and joinery workshops. Give it the parts and the sheets of plywood, MDF,
chipboard or blockboard you have; it lays the parts out so that as little as possible is wasted, and prints a cutting
map the saw operator can follow.

- **Guillotine layouts**: every cut runs from edge to edge, as a panel saw makes it. Kerf, edge trim, minimum strip and
  grain direction are respected, and every result is checked by an independent validator before it is shown.
- **Edit by hand**: drag, turn or take off a part; the program refuses a move that could not be cut.
- **Paste from Excel**, print or save to PDF, export to Excel.
- **35 languages**, including right-to-left Arabic. Works offline.
- **Windows, macOS and Linux.**

**Download:** [the latest release](https://github.com/woodway-expert/woodway-cutting-releases/releases/latest). The
releases up to 0.1.1 are in Ukrainian only and do not yet have all that is in this code; the languages come with the
next one.

> Check the sizes, quantities, grain direction, kerf and trim on the map before you cut. The program comes with no
> warranty.

## Українською

Безкоштовна програма для розкрою листових матеріалів: фанери, МДФ, ДСП, столярної плити. Розкладає деталі на листах
так, щоб відходів було якнайменше, і друкує карту, за якою зручно різати. Враховує пропил, обрізку, мінімальну смугу та
напрям волокна; усі різи наскрізні, від краю до краю. Деталі можна вставити з Excel і пересунути на карті вручну.
Завантажити: [остання версія](https://github.com/woodway-expert/woodway-cutting-releases/releases/latest). Випуски до
0.1.1 включно лише українською і ще не мають усього, що є в цьому коді; інші мови з’являться в наступному.

## Build it yourself

You need [Rust](https://rustup.rs) with the `wasm32-unknown-unknown` target, `wasm-bindgen-cli` 0.2.130, Node.js 24 and
[Tauri's system libraries](https://v2.tauri.app/start/prerequisites/).

```bash
cd app
npm ci
npm run wasm       # the engine, compiled to WebAssembly: first, and after any engine change
npm run dev        # the program in a browser, at http://127.0.0.1:1420
npx tauri build --config src-tauri/tauri.ci.conf.json   # installers without the update signature
```

Checks: `cargo test --workspace` in the root folder; `npm run check`, `npm test` and `npm run test:wasm` in `app`.

| Path | What it is |
|---|---|
| `crates/cut-engine` | The layout engine: pure Rust, whole numbers of 0.1 mm, the same job always gives the same layout |
| `crates/cut-wasm` | Its WebAssembly bindings |
| `crates/cut-bench` | Benchmarks on real jobs |
| `app/src` | The interface: Svelte 5 and TypeScript |
| `app/src-tauri` | The desktop shell: Tauri 2 |
| `docs/SPEC.md` | How the engine and the program work, and why |

Interface texts are written in Ukrainian; their translations are in `app/src/i18n`. They were made with language models,
so corrections from people of the trade are very welcome.

## Licence

© 2026 [Vsevolod Dobrovolskyi](https://dobrovolskyi.com.ua). [GNU General Public License, version 3](LICENSE).

The WoodWay name and logo, and the photos of materials in `app/src/assets/materials`, belong to WoodWay
([wood-way.expert](https://wood-way.expert)). An additional term under section 7(e) of the licence: it grants no rights
under trademark law to use the WoodWay name and logo.
The open-source parts the program contains are listed in `app/src/assets/notices.txt`.

If the program helps you, you can [support its development](https://send.monobank.ua/jar/3KMKUPJ4TP).
