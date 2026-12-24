# Rozkriy («Розкрій»): how it works and why

The sections keep their numbers from the full specification, which the comments in the code cite. The sections that
concern one office only are not published, nor are the decisions (D1, D2…) some lines mention.

## 5. Engine

### 5.1 Shape

One Rust library, `cut-engine`, with no I/O and no UI. It is compiled to WebAssembly (`wasm-bindgen`) for the UI,
on the desktop and on any web page alike (6.1), and natively for tests and benchmarks. All lengths are integers in **0.1 mm** (no float noise in fits and
splits; the UI shows mm with one decimal at most).

Input: materials (name, thickness, kerf, grain yes/no), stock rows (material, length, width, quantity or
unlimited, trim per side, priority, origin sheet/offcut, id), parts (material, length, width, quantity, rotation
locked/free/group, group id, edges per side, label fields), options (first cut direction, minimum strip, effort,
search budget). Output: patterns (a layout plus how many stock items it is cut from), each with placements, the
guillotine tree, the cut sequence, leftover rectangles; unplaced parts with a reason; totals.

### 5.2 Method: guillotine only

- Every layout is a **guillotine tree**: each node splits its rectangle by one straight line across it, kerf
  removed. No depth limit at first (a manual panel saw can make any number of stages); an optional stage limit
  can be added later if a beam saw arrives.
- **Quick**: a port of `cutting-core.js` extended to mixed finite stock: open stock in priority order (offcuts
  first), best-area-fit, same parts kept together.
- **Normal**: the multi-start search over sort orders × split rules × stock order, as the site does today, with
  the area lower bound as an early stop. The site turns a freely turning part only where it does not fit as typed;
  when a job has such parts the search is repeated for the other ways of laying them (turned first, the long side
  along the sheet or across it, the tighter fit in each free rectangle), after the site's own passes.
- **Thorough**: on top of normal, a bounded search (beam search over first-level strips and ruin-and-recreate
  restarts) with a **fixed seed and a node budget**, not wall-clock time, so a result is reproducible. A hard time
  cap remains only as a safety stop, flagged as "stopped early". When normal already meets the area lower bound
  no sheet can be saved, and thorough looks for a larger leftover instead (5.3, points 3 and 4).
- **A costlier level is never worse** on the objective of 5.3: each starts from the result of the level below and
  replaces it only on a strict improvement. With one sheet size in unlimited supply that means never more sheets.
- First cut direction restricts the root split; the minimum strip rejects any split that leaves a piece thinner
  than N (but above zero); group orientation decides each group's turn once, both ways tried.
- **No promise of parity with another program's best level**; the benchmark (5.4) is against our own jobs.

### 5.3 What "best" means (compared in this order)

1. Fewer unplaced parts (then less unplaced area).
2. Less stock consumed, priority-weighted: higher-priority rows (offcuts by default) are used first; among equal
   priority, less area cut into (or less money, when stock carries a price).
3. Larger largest leftover, so the remnant worth keeping is as big as possible.
4. Fewer distinct patterns (more copies, easier to cut), then fewer cuts.

### 5.4 Acceptance

- **An independent validator**, separate from the packer, checks every result: no overlaps; every part inside the
  trimmed area; every cut runs edge to edge within its parent rectangle; kerf respected between neighbours;
  locked parts not turned; group orientation consistent; no strip under the minimum; quantities add up. It runs in
  every test, and in the released app on every calculation and every move by hand (`cut-wasm`).
- **The site's suite is a no-regression gate, not proof of accuracy**: its cases are ported to Rust
  (`crates/cut-engine/tests/fixtures/site-cases.json`) and must give at least as few sheets on every case, with the
  same determinism guarantee. Accuracy is judged on a workshop's own jobs and against the definitions in `model.rs`.
- Property tests (`proptest`) on random jobs: the validator never fails, and the result never uses more stock
  than the quick level.
- Benchmark set: a workshop's real jobs (`bench/jobs`), the site's cases, and generated jobs. Report sheets used,
  waste, largest remnant and time, against the JS core and the open-source engines below.

### 5.5 Open source first

| Project | Licence | Fit |
|---|---|---|
| `packingsolver` (C++, fontanf) | MIT | Strongest algorithmically: guillotine problem with several stock types and copies, blade thickness. C++ with a Python package; no desktop UI. Benchmark reference; as a dependency it is a native C++ build, WASM build not evaluated. |
| `bin-packing` crate (Rust) | MIT | Guillotine option, kerf, several sheet types with quantity caps, rotation lock. Closest drop-in for our engine; `cut-bench` compares the two. |
| `cut-optimizer-2d` crate (Rust) | MIT OR Apache-2.0 | Genetic algorithm + heuristics; last release March 2022; guillotine support and kerf not documented, to confirm. |
| `freecut` (Rust desktop, on `cut-optimizer-2d`) | Apache-2.0 | Small hobby app, PDF output; no storehouse, labels, several materials or Ukrainian UI. |
| `opcut` (Python/C/JS, web UI) | GPL-3.0-or-later | Guillotine, kerf, rotation lock. Left aside when the engine was chosen, before the app itself came under the GPL (6.6). |
| CutStock (Python) | PolyForm Noncommercial; source not published | Excluded. |

None of them covers the workflow (several materials, storehouse and offcut marking, labels, priority, Ukrainian
UI, printing). The algorithm is the only part worth adopting: an engine that proves materially better (fewer sheets
on real jobs) would go under our validator instead of, or beside, our own.

## 6. Application

### 6.1 Recommended shape: a web UI, shipped as a Tauri 2 desktop app

- The UI is written once as a web app (TypeScript + Svelte, SVG drawings, print CSS). It calls the engine through
  one small interface, and in the MVP that interface is **always the WASM build**, on the desktop too, so the
  desktop and any web page give identical layouts from the same input. A native call is an optimisation for
  later, only if the thorough level turns out too slow in WASM.
- On a PC it runs inside **Tauri 2**: a small Windows app (single installer, a few MB) that uses
  the **WebView2 runtime** Windows already has. Tauri adds what a browser page
  cannot do well: real files (projects), save/open dialogs, the clipboard, offline work, a
  shortcut on the desktop.
- **Every desktop system from the same code** (owner, 2026-12-18): Windows, macOS and Linux, each with Tauri's
  own webview (WebView2, WKWebView, WebKitGTK). Nothing in the UI or the shell is Windows-only: file paths come
  from Tauri's path API, shortcuts say ⌘ on a Mac, and the PDF is made by the app itself (6.3), not by a
  webview's print engine. The same UI is also built as a **plain web page** (Vite + the WASM worker; projects
  open by upload and save by download; no updater), kept as a CI artifact.
- **Touch-ready**: pointer events only, nothing that needs hover or a right click. A part is dragged with a finger
  as with a mouse, and everything a drag does can also be done with taps (6.2, «Розкрій»).
- **No phone or tablet apps (owner, 2026-12-18).** No iOS or Android build; the touch-ready UI is for touch
  screens on desktop systems.
- **Why not egui or Slint.** Both draw their own widgets: fine for a tool, weak at what this job is mostly about,
  i.e. spreadsheet-like tables with Excel paste, Ukrainian text input, and paginated printing of drawings and
  labels. In a webview those are HTML, SVG and print CSS, which the site already does well, and the same UI can
  be served as a web page later with no second implementation.
- **The zero-install alternative** is the same build as a web page. Nothing to install and update, but it stops
  working when the network does. Not chosen.

### 6.2 Screens (our own design)

1. **Завдання** (job): stock table on one side, parts table on the other, a materials strip above; live totals
   line (parts area vs stock area, "not enough stock" warning). Paste from Excel into either table. F9 or the
   button calculates; Esc stops.
   Nothing has to be guessed: every row of every table ends with a bin that deletes it, and a parts row starts with a
   box that marks it for a change, a copy or a deletion with others. Deleting parts asks nothing and says how to undo
   it; clearing the table, or taking a material out together with its parts, asks first. An empty size or quantity is
   drawn as a box to type in.
2. **Розкрій** (layouts): one card per pattern with "×N", dimensions, part numbers, cut lines toggle, hover info,
   cut sequence and leftovers under each card; unplaced parts panel; summary tiles; "unique / all" switch.
   Moving parts by hand:
   - A click picks a part. Its buttons («Повернути», «Зняти з листа») stand beside it on the drawing; a part that
     cannot be turned says why there. The free places it fits into turn green on every sheet of its material, and a
     click on one, or on «Новий лист», puts it there. The part stays picked after a move or a turn.
   - A drag shows where the part would land before it is let go: a green outline, or an amber one where the place is
     taken and the engine will look for the nearest. Near an edge of the sheet, a neighbour (one blade away) or an
     existing cut the part is drawn to it, so no thin strip is left by an unsteady hand. The drawing only suggests:
     the engine still decides whether the sheet can be cut (`lib/sheet-view.ts`, `lib/moves.ts`).
   - An unplaced part is turned in its list before it goes on a sheet. Keys: R turns, Delete takes off, Esc lets go.
3. **Склад залишків** (storehouse; not built, not needed so far): per material, sheets and offcuts with sizes, quantity, note, date added,
   source job. "Take into job", "Remove", proposed offcuts from the last layout to confirm.
4. **Налаштування** (settings): materials (name, thickness, kerf, grain), band types, defaults (kerf, trim per
   side, minimum strip, first cut direction, effort), label fields, company name on printouts.

Every header, button and figure gets a plain tooltip.

### 6.3 Printing and export

- Print and PDF: layouts (1 or 2 per page), summary, parts allocation table, cut sequence; page range.
- PDF of the map to send the client (the same pages as the print), from one button.
- **The app makes the PDF itself** from the layout data (TypeScript, `pdf-lib`, MIT; the Noto Sans font, OFL,
  embedded for Cyrillic), so the pages are the same on every system and need no printer driver or webview print
  engine. «Друк» opens those same pages in the system's PDF viewer, which prints them; the web build opens them
  in the browser's viewer.
- Labels (not built, not needed so far): one per part (number, size, material, edges marked, order no., customer, note), on A4 label sheets
  first; a label printer later if they have one.
- XLSX export of the parts, stock, allocation and summary tables (`rust_xlsxwriter`, MIT/Apache).

### 6.4 Our formats

- **Project**: `.wwcut`, JSON with a `format_version`, holding materials used, stock, parts, options, the last
  calculation and its title. "Open" replaces, "Add" appends rows.
- **CSV / clipboard**: columns are matched **by header name only, in any order**; there is no fixed column
  order. Headers are Ukrainian, with English synonyms accepted; tab or semicolon separated, comma or dot decimals.
  Sizes are millimetres unless the header names centimetres or metres («Довжина, см»): then they are converted, and
  the message after the paste says so.
  Parts know the headers `Довжина`, `Ширина`, `Кількість`, `Матеріал`, `Волокно` (words: «вздовж», «байдуже»,
  «група»), `Кромка` (band name), `Кромки` (sides as letters, e.g. «Д Д К К» for the two long and two short
  sides), `Замовлення`, `Клієнт`, `Примітка`; stock rows `Довжина`, `Ширина`, `Кількість`, `Матеріал`,
  `Обрізка` (one value or four), `Пріоритет`, `Примітка`. Missing columns take defaults.
  A paste **without a header row** is accepted only as the three or four columns `/rozkriy/` already takes
  (length, width, quantity, grain); anything wider asks the person to add headers or map the columns in a dialog.
- **DXF** (not built, only if wanted): lines and arcs read with the `dxf` crate, packed as the bounding box plus the
  allowance, the outline drawn on the layout.

### 6.5 Languages and the logo (decided 2026-12-22)

- **35 languages**: Ukrainian, English and the main ones of the countries where furniture and panels are cut: German,
  Polish, Italian, Spanish, Portuguese (Brazil), French, Dutch, Danish, Swedish, Norwegian, Finnish, Estonian,
  Latvian, Lithuanian, Czech, Slovak, Hungarian, Romanian, Bulgarian, Serbian (Latin), Croatian, Slovenian, Greek,
  Turkish, Chinese (simplified and traditional), Japanese, Korean, Vietnamese, Thai, Indonesian, Hindi and Arabic
  (right to left). **No Russian**, by the owner's decision.
- The language covers the whole program: screens, messages, the shipped catalogue's names, the printed maps, the
  Excel file and the Windows installer. What a person typed (their own materials, orders, notes) is never changed.
- It is chosen in «Налаштування → Мова · Language» and takes effect at once. A copy that already has settings stays
  Ukrainian. A new one goes by the computer: Ukrainian where the clock is set to Ukraine's time or the system speaks
  Russian, else the first of the system's languages the app has, else English.
- **Numbers cannot be misread**: thousands stand apart by a no-break space in every language, never by a comma or a
  dot; only the decimal mark follows the language. A size stays «length × width» in Arabic too.
- **Pasted tables**: headings are understood in every language whichever is chosen. The language they are written in
  also decides what the table's words and side letters mean («L» is a long side in German, a short one in Finnish).
  What the app copies in one language, it reads back in any other (`tests/paste-languages.test.ts`).
- **Shipped materials and bands** are one catalogue in every language: a job or a table that names them in another
  language means the same ones, and an opened job shows them in the chosen one.
- **Printing** Chinese, Japanese, Korean, Thai, Hindi and Arabic: the embedded font has no such letters (fonts for
  all of them would add some 60 MB), so those texts are drawn by the computer's own fonts, the same as on the screen
  (`--font` in `app.css`), and put on the page as sharp pictures. They cannot be searched for in the PDF. The page
  itself is laid out left to right in every language, as the sheet is.
- The translations were made and cross-checked by language models, not by people of the trade. Before the program is
  offered in a country, a woodworker who speaks its language should read the map and the parts table.
- **The logo**: the WoodWay mark stands beside the program's name, the whole logo in Settings. In Ukrainian the
  program is called «Розкрій», in every other language «Rozkriy».

### 6.6 The developer, donations and licences (decided 2026-12-22)

- **The rights holder** is the developer, Vsevolod Dobrovolskyi, personally (`copyright` in `tauri.conf.json`). `publisher`
  stays WoodWay: the installer's folder and registry keys are made from it, and installed copies are found by them.
- **Licence: GNU GPL, version 3** (`LICENSE`), decided 2026-12-22 for the public repository
  [`ThatHunky/rozkriy`](https://github.com/ThatHunky/rozkriy). An additional term under its section 7(e): it
  grants no rights under trademark law to the WoodWay name and logo. Settings shows a summary (`app/src/assets/licence.uk.txt`, `licence.en.txt`),
  the licence itself and the link to the code. A new dependency's licence must fit the GPL.
- **The donation notice** names the developer, with their site, the link of their monobank jar and its card number. It
  opens once on each Windows, macOS or Linux account, on the first start (a copy already installed shows it once after
  the update), and never again; the same lines stay in Settings. Nothing in the program depends on a contribution.
- The addresses are in `support.svelte.ts` and in the shell's `open_support_page`, which opens those pages and no other.
- **Open-source notices**: `npm run notices` writes the list of the parts that ship, with their copyright notices and
  licences, from the lock files (`app/src/assets/notices.txt`). Settings shows it, CI checks that it is up to date.
