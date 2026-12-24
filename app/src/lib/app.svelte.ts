// The app's state: settings, the project with its undo history, and what the screens show. Every
// change of the project goes through `edit`, so it can be undone.

import { type Lang, isLang } from '../i18n/languages';
import { i18n, setLang, texts, tr } from './i18n.svelte';
import { SUPPORT_PAGES, type SupportPage, openSupportPage, supportNoticeDue } from './support.svelte';
import { Updates } from './updates.svelte';
import type { EEffort } from './engine-types';
import { EngineStopped, WorkerTransport, makeEngine, type Engine } from './engine';
import { type Label, canRedo, canUndo, commit, createHistory, mapAll, redo, redoLabel, seal, undo, undoLabel, type History } from './history';
import {
  ask,
  backupData,
  exportXlsx,
  inTauri,
  loadData,
  nameWindow,
  pdfFilter,
  printPdf,
  pickProjectToOpen,
  pickSavePath,
  projectFilter,
  saveData,
  savePdf,
  systemLanguage,
  writeProject,
  xlsxFilter,
} from './host';
import { withSiteCatalogue } from './catalogue';
import { inChosenLanguage, shippedName } from './shipped';
import { NOUNS, count, exportFileName, quoted } from './format';
import { SITE_BANDS, SITE_MATERIALS } from './site-catalogue';
import { buildJob, hasPartsToCut, materialLoads, partNumbers } from './job';
import { relaunch } from '@tauri-apps/plugin-process';
import { type BandType, type MaterialDef, type Project, type Settings, newProject, partIsIncomplete, readZoom, seedSettings } from './model';
import { type Landed, type MoveRequest, movePart, sameLayout } from './moves';
import { type BandAsSides, type Mapping, applyMapping, guessMapping, parsePaste, type PastedPart } from './paste';
import { newSheetRefusal } from './texts';
import { keys } from './platform';
import {
  appendProject,
  appendedStockRows,
  parseProject,
  readBand,
  readMaterial,
  readSession,
  serializeProject,
  sessionText,
  usedBands,
  FILE_EXTENSION,
} from './project';
import { addMaterial, insertPasted, patchMaterial } from './reducers';
import { buildWorkbook } from './report';

export type Screen = 'job' | 'layout' | 'settings';

export interface Toast {
  text: string;
  /** info: goes by itself; warn: done, but something asks to be checked; error: failed. warn and
   *  error stay until closed. */
  kind: 'info' | 'warn' | 'error';
}

const SESSION_FILE = 'session.json';
const SETTINGS_FILE = 'settings.json';

/** Autosave a second after the last change of the job; settings a little sooner. */
export const SESSION_DELAY_MS = 1000;
export const SETTINGS_DELAY_MS = 600;
/** A failed autosave is tried again after this long, until it works. */
export const SAVE_RETRY_MS = 10_000;

type SaveKind = 'session' | 'settings';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The settings file read over the seed; null when it is not a settings file at all (damaged). */
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseSettings(text: string): Settings | null {
  const seed = seedSettings();
  let s: Partial<Settings>;
  try {
    s = JSON.parse(text) as Partial<Settings>;
  } catch {
    return null;
  }
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  return {
    ...seed,
    ...s,
    language: isLang(s.language) ? s.language : 'uk',
    defaults: { ...seed.defaults, ...(s.defaults ?? {}) },
    print: { ...seed.print, ...(s.print ?? {}) },
    view: { ...(isObject(s.view) ? s.view : {}), zoom: readZoom(isObject(s.view) ? s.view.zoom : undefined) },
    // Each entry read as a project file's is: a damaged one (null, no id) is left out, not let in to
    // break the lists later.
    materials: Array.isArray(s.materials) ? s.materials.map(readMaterial).filter((m): m is MaterialDef => !!m) : seed.materials,
    bands: Array.isArray(s.bands) ? s.bands.map(readBand).filter((b): b is BandType => !!b) : seed.bands,
    siteOffered: Array.isArray(s.siteOffered) ? s.siteOffered.filter((x): x is string => typeof x === 'string') : undefined,
  };
}

const EFFORT_TEXT = texts<Record<EEffort, { busy: string; step: string }>>(() => ({
  Quick: { busy: tr`Швидкий розрахунок…`, step: tr`Швидкий розрахунок` },
  Normal: { busy: tr`Розрахунок…`, step: tr`Розрахунок` },
  Thorough: { busy: tr`Ретельний розрахунок…`, step: tr`Ретельний розрахунок` },
}));

export class App {
  // Raw, as the project: every change makes a new value (updateSettings), so nothing deep-copies
  // or wraps some 200 materials on each keystroke.
  settings = $state.raw<Settings>(seedSettings());
  // Raw: every edit makes a new project value (reducers.ts) and the history keeps the old ones; a
  // deep proxy would wrap every snapshot (about 14 MB per step with a calculation) for nothing.
  history = $state.raw<History<Project>>(createHistory(newProject(seedSettings())));
  screen = $state<Screen>('job');
  activeMaterial = $state<string | null>(null);
  selection = $state<string[]>([]);
  /** Band types deleted from Settings this run: an undo that brings back a row using one puts the
   *  type back too, so the row never holds a band nobody knows. */
  private retiredBands = new Map<string, BandType>();
  /** What runs now; `fixed` when «Зупинити» cannot stop it (saving a PDF is not the engine's). */
  busy = $state<{ label: string; started: number; fixed?: boolean } | null>(null);
  toast = $state<Toast | null>(null);
  refusal = $state<string | null>(null);
  filePath = $state<string | null>(null);
  /** The project as last saved to (or opened from) `filePath`; null when the job has no saved copy. */
  savedProject = $state.raw<Project | null>(null);
  /** Text of wrong entries in number cells, by `<row id>:<field>`: the model holds null, the cell
   *  keeps showing what was typed, red. Cleared on undo, redo and a new job. */
  cellDrafts = $state<Record<string, string>>({});
  /** The donation notice of the first start (support.svelte.ts), while it is shown. */
  supportOpen = $state(false);
  /** The licence or the open-source notices, opened to read from Settings (AboutTexts.svelte). */
  reading = $state<'licence' | 'notices' | null>(null);

  /** Opens a page of support.svelte.ts in the browser; where that fails, the message gives its address. */
  async openPage(page: SupportPage): Promise<void> {
    try {
      await openSupportPage(page);
    } catch (e) {
      this.notify(tr`Не вдалося відкрити сторінку: ${errText(e)}. Адреса: ${SUPPORT_PAGES[page]}`, 'error');
    }
  }

  readonly updates = new Updates({
    isBusy: () => this.busy !== null,
    saveSession: () => this.saveBeforeUpdate(),
    restart: () => relaunch(),
    notify: (text, kind) => this.notify(text, kind),
  });
  showAll = $state(false);
  showCuts = $state(true);
  /** The column dialog of a paste: the cells, the columns as guessed (paste.guessMapping), and
   *  whether the first row looked like headers. */
  mapping = $state<{ cells: string[][]; mapping: Mapping; skipFirst?: boolean; at?: number } | null>(null);
  ready = $state(false);
  /** The data files could not be loaded: the app runs on the seed settings and writes nothing over
   *  the files until it is started again. */
  private readOnly = false;

  readonly transport = new WorkerTransport();
  readonly engine: Engine = makeEngine(this.transport.send);
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** Data files this run must not overwrite: they could not be read and no copy could be made. */
  private readonly locked = new Set<string>();
  private readonly saveTimers: Record<SaveKind, ReturnType<typeof setTimeout> | null> = { session: null, settings: null };
  private readonly saveFailed: Record<SaveKind, boolean> = { session: false, settings: false };
  /** Which job is open: a new number for each «Нове» and «Відкрити». A file still being written then
   *  belongs to the job before. */
  private jobNumber = 0;
  /** The project files being written, one after another: an older text never lands after a newer. */
  private writing: Promise<unknown> = Promise.resolve();
  /** The file the open job is being written to, until that ends: «Зберегти» meanwhile means this file,
   *  not the one the job had before a «Зберегти як». */
  private writingTo: string | null = null;

  get project(): Project {
    return this.history.present;
  }

  /** The material new rows and a paste without a material column take: the chosen one while the
   *  project still has it (an undo can remove it), otherwise the project's first. */
  get activeMaterialId(): string | null {
    const ms = this.project.materials;
    return ms.some((m) => m.id === this.activeMaterial) ? this.activeMaterial : (ms[0]?.id ?? null);
  }

  get canUndo(): boolean {
    return canUndo(this.history);
  }
  get canRedo(): boolean {
    return canRedo(this.history);
  }
  get undoLabel(): string | null {
    return undoLabel(this.history);
  }
  get redoLabel(): string | null {
    return redoLabel(this.history);
  }
  get dirty(): boolean {
    return this.savedProject !== this.project;
  }

  /** Reads the settings and the session. A failure nobody foresaw still opens the app, on the seed
   *  settings and a new job, and leaves the files on disk as they are. */
  async init(): Promise<void> {
    try {
      await this.load();
    } catch (e) {
      this.readOnly = true;
      this.settings = seedSettings();
      this.history = createHistory(addMaterial(newProject(this.settings), this.settings.materials[0]));
      this.savedProject = this.project;
      this.activeMaterial = this.project.materials[0]?.id ?? null;
      this.notify(
        tr`Не вдалося прочитати налаштування або попередній сеанс (${errText(e)}). Відкрито типові налаштування; файли не змінено, і до перезапуску нічого не зберігається автоматично.`,
        'error',
      );
      this.ready = true;
    }
  }

  /** Loads the settings and the last session. A file that is there but cannot be read is copied
   *  aside (`*.bad-<time>`) before anything overwrites it, and the person is told. */
  private async load(): Promise<void> {
    const problems: string[] = [];
    // Until the settings are read, and on a new installation: the system's language.
    await this.speak(systemLanguage());
    const settingsText = await this.readDataFile(SETTINGS_FILE, problems);
    let settings: Settings = { ...seedSettings(), language: i18n.lang };
    if (settingsText !== null) {
      const s = parseSettings(settingsText);
      if (s) {
        settings = s;
        await this.speak(s.language!);
      }
      else problems.push(tr`Файл налаштувань пошкоджений: ${await this.backupDataFile(SETTINGS_FILE, settingsText)}; завантажено типові налаштування.`);
    }
    // Materials and bands of the site catalogue a settings file has not had yet (catalogue.ts).
    const site = withSiteCatalogue(settings, SITE_MATERIALS, SITE_BANDS);
    this.settings = site.settings;
    if (site.settings !== settings) this.scheduleSave('settings');

    let project: Project | null = null;
    let clean = true;
    const session = await this.readDataFile(SESSION_FILE, problems);
    if (session !== null) {
      try {
        const s = readSession(session);
        project = s.project;
        this.filePath = s.filePath;
        clean = !s.dirty;
      } catch (e) {
        problems.push(tr`Не вдалося відновити попередній сеанс (${errText(e)}): ${await this.backupDataFile(SESSION_FILE, session)}; почато нове завдання.`);
      }
    }
    project ??= newProject(this.settings);
    if (project.materials.length === 0 && this.settings.materials.length) {
      project = addMaterial(project, this.settings.materials[0]);
    }
    const adopted = this.adoptCatalogue(this.inThisLanguage(project));
    this.history = createHistory(adopted.project);
    // A session with changes not saved to its file comes back marked unsaved (and New / Open ask).
    this.savedProject = clean ? this.project : null;
    this.activeMaterial = adopted.project.materials[0]?.id ?? null;
    const notes = [...problems, ...adopted.notes];
    if (notes.length) this.notify(notes.join(' '), problems.length ? 'error' : 'info');
    this.ready = true;
    this.supportOpen = supportNoticeDue();
    // A quiet look for a new version once the window is up; no network is not an error.
    setTimeout(() => void this.updates.check(true), 3000);
  }

  /** An info message goes by itself; an error stays until it is closed (a click on it), so it is
   *  never missed while the person looks elsewhere. */
  notify(text: string, kind: Toast['kind'] = 'info'): void {
    this.toast = { text, kind };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = kind !== 'info' ? null : setTimeout(() => (this.toast = null), 5000);
  }

  closeToast(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
    this.toast = null;
  }

  /** Set by «Карти розкрою» while it is open: lets go of the part picked or dragged there; true when
   *  there was one. Esc reaches it through App.svelte, after the dialogs. */
  cancelPick: (() => boolean) | null = null;

  edit(f: (p: Project) => Project, label: Label, key: string | null = null): void {
    // While the engine works on the project, it stays as it was sent (the result belongs to it).
    if (this.busy) return;
    this.apply(f, label, key);
  }

  private apply(f: (p: Project) => Project, label: Label, key: string | null = null): void {
    const next = f(this.project);
    if (next !== this.project) this.history = commit(this.history, next, label, key);
  }

  undo(): void {
    if (this.busy) return;
    this.history = undo(this.history);
    this.afterTimeTravel();
  }

  redo(): void {
    if (this.busy) return;
    this.history = redo(this.history);
    this.afterTimeTravel();
  }

  /** Rows that are gone leave the selection: what is said and done about it counts rows there are. */
  dropGoneSelection(): void {
    const ids = new Set(this.project.parts.map((r) => r.id));
    if (this.selection.some((id) => !ids.has(id))) this.selection = this.selection.filter((id) => ids.has(id));
  }

  /** After an undo or redo: no selection of rows that are gone, and the catalogue again holds every
   *  material and band type the job uses (Settings may have deleted one since). */
  private afterTimeTravel(): void {
    this.cellDrafts = {};
    this.dropGoneSelection();
    const back = [...new Set(this.project.parts.map((r) => r.band))]
      .filter((id) => id && !this.settings.bands.some((b) => b.id === id))
      .map((id) => this.retiredBands.get(id))
      .filter((b): b is BandType => !!b);
    const { notes } = this.adoptCatalogue(back.length ? { ...this.project, bands: back } : this.project);
    if (notes.length) this.notify(notes.join(' '));
  }

  /** Settings deleted a band type: kept aside for an undo that needs it again. */
  retireBand(b: BandType): void {
    this.retiredBands.set(b.id, { ...b });
  }

  /** The text of a wrong entry in a number cell (null: the cell holds a valid value or nothing). */
  setCellDraft(key: string, text: string | null): void {
    if (text === null) {
      if (key in this.cellDrafts) delete this.cellDrafts[key];
    } else if (this.cellDrafts[key] !== text) {
      this.cellDrafts[key] = text;
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Persistence
  // ----------------------------------------------------------------------------------------------

  /** A data file's text; null when it does not exist, or when it cannot be read: then it is locked
   *  for this run (nothing overwrites it) and `problems` says so. */
  private async readDataFile(name: typeof SETTINGS_FILE | typeof SESSION_FILE, problems: string[]): Promise<string | null> {
    try {
      return await loadData(name);
    } catch (e) {
      // Moved aside, the file is kept and a fresh one can be written; if even that fails, it is left
      // alone until a restart.
      const moved = await backupData(name).catch(() => null);
      if (moved) {
        problems.push(
          name === SETTINGS_FILE
            ? tr`Не вдалося прочитати файл налаштувань ${name} (${errText(e)}): його відкладено як ${moved}, почато з типових.`
            : tr`Не вдалося прочитати файл сеансу ${name} (${errText(e)}): його відкладено як ${moved}, почато з типових.`,
        );
      } else {
        this.locked.add(name);
        problems.push(
          name === SETTINGS_FILE
            ? tr`Не вдалося прочитати файл налаштувань ${name} (${errText(e)}): до перезапуску програма його не перезаписує, тож зміни налаштувань не збережуться.`
            : tr`Не вдалося прочитати файл сеансу ${name} (${errText(e)}): до перезапуску програма його не перезаписує, тож зміни сеансу не збережуться.`,
        );
      }
      return null;
    }
  }

  /** Copies a damaged data file's text aside before it is overwritten; returns what happened. */
  private async backupDataFile(name: string, text: string): Promise<string> {
    const copy = `${name}.bad-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      await saveData(copy, text);
      return tr`його копію збережено як ${copy}`;
    } catch (e) {
      this.locked.add(name);
      return tr`копію зберегти не вдалося (${errText(e)}), тому до перезапуску ${name} не перезаписується`;
    }
  }

  async autosave(): Promise<void> {
    if (this.locked.has(SESSION_FILE)) return;
    const p = this.project;
    await saveData(SESSION_FILE, sessionText(p, this.filePath, this.dirty, usedBands(p, this.settings.bands)));
  }

  async saveSettings(): Promise<void> {
    if (this.locked.has(SETTINGS_FILE)) return;
    await saveData(SETTINGS_FILE, JSON.stringify(this.settings, null, 1));
  }

  /** Saves the session or the settings after `delay` (a newer call replaces a pending one). */
  scheduleSave(kind: SaveKind, delay = kind === 'session' ? SESSION_DELAY_MS : SETTINGS_DELAY_MS): void {
    const t = this.saveTimers[kind];
    if (t) clearTimeout(t);
    this.saveTimers[kind] = setTimeout(() => void this.persist(kind), delay);
  }

  /** The save of each kind in progress: the next one waits for it, so an older text never lands
   *  after a newer one (the shell's write lock serialises writes but does not keep their order). */
  private saving: Record<SaveKind, Promise<unknown>> = { session: Promise.resolve(), settings: Promise.resolve() };

  /** One save, after the one of its kind in progress; the text is taken when it is written. */
  private persist(kind: SaveKind): Promise<boolean> {
    this.saveTimers[kind] = null;
    if (this.readOnly) return Promise.resolve(false);
    const run = this.saving[kind].then(() => this.persistNow(kind));
    this.saving[kind] = run;
    return run;
  }

  /** Before an update closes the app: the session and the settings, each after the save of its kind in
   *  progress. Files that could not be read at the start stay as they are, as the person was told;
   *  a job that would then be lost stops the update, and so does a failed write. */
  private async saveBeforeUpdate(): Promise<void> {
    if (this.dirty && (this.readOnly || this.locked.has(SESSION_FILE))) {
      throw new Error(keys(tr`поточне завдання не можна зберегти автоматично. Збережіть його у файл (Ctrl+S) і натисніть «Оновити» ще раз`));
    }
    if (this.readOnly) return;
    const now = (kind: SaveKind, write: () => Promise<void>) => {
      const run = this.saving[kind].then(write);
      this.saving[kind] = run.catch(() => {});
      return run;
    };
    await now('session', () => this.autosave());
    await now('settings', () => this.saveSettings());
  }

  /** A failure is said once (not every second) and tried again until it works. */
  private async persistNow(kind: SaveKind): Promise<boolean> {
    try {
      await (kind === 'session' ? this.autosave() : this.saveSettings());
      if (this.saveFailed[kind]) {
        this.saveFailed[kind] = false;
        this.notify(kind === 'session' ? tr`Поточне завдання знову зберігається автоматично.` : tr`Налаштування знову зберігаються.`);
      }
      return true;
    } catch (e) {
      if (!this.saveFailed[kind]) {
        this.saveFailed[kind] = true;
        const what = kind === 'session' ? tr`Не вдалося автоматично зберегти поточне завдання` : tr`Не вдалося зберегти налаштування`;
        const hint = kind === 'session' ? ` ${keys(tr`Збережіть завдання у файл (Ctrl+S).`)}` : '';
        this.notify(`${what}: ${errText(e)}. ${tr`Програма пробуватиме ще.`}${hint}`, 'error');
      }
      this.scheduleSave(kind, SAVE_RETRY_MS);
      return false;
    }
  }

  /** Saves whatever is pending now: before the window closes. Not before `init` has read the
   *  files: that would write the seed settings and an empty job over them. */
  async flushSaves(): Promise<void> {
    if (!this.ready) return;
    for (const k of ['session', 'settings'] as const) {
      const t = this.saveTimers[k];
      if (t) clearTimeout(t);
      this.saveTimers[k] = null;
    }
    await Promise.all([this.persist('session'), this.persist('settings')]);
  }

  /** Materials and band types the project has but the settings lack (a paste of an unknown name, a
   *  file from another PC, a band deleted here) join the catalogue, so Settings edits them. Returns
   *  the project without the file's band list, and what to tell. */
  private adoptCatalogue(p: Project): { project: Project; notes: string[] } {
    const materials = p.materials.filter((m) => !this.settings.materials.some((x) => x.id === m.id));
    const bands = (p.bands ?? []).filter((b) => !this.settings.bands.some((x) => x.id === b.id));
    if (materials.length || bands.length) {
      this.updateSettings((s) => ({
        ...s,
        materials: [...s.materials, ...materials.map((m) => ({ ...m, trim: { ...m.trim } }))],
        bands: [...s.bands, ...bands.map((b) => ({ ...b }))],
      }));
    }
    const notes: string[] = [];
    const names = (xs: { name: string }[]) => xs.map((x) => quoted(x.name)).join(', ');
    if (materials.length === 1) notes.push(tr`Матеріал ${names(materials)} додано до налаштувань — перевірте розмір листа.`);
    else if (materials.length) notes.push(tr`Матеріали ${names(materials)} додано до налаштувань — перевірте розміри листів.`);
    if (bands.length) notes.push(bands.length === 1 ? tr`Кромку ${names(bands)} додано до налаштувань.` : tr`Кромки ${names(bands)} додано до налаштувань.`);
    if (p.bands === undefined) return { project: p, notes };
    const { bands: _carried, ...project } = p;
    return { project, notes };
  }

  /** `f` returns new objects for what it changes and keeps the rest (never edits in place). */
  updateSettings(f: (s: Settings) => Settings): void {
    this.settings = f(this.settings);
  }

  /** A catalogue material changed in Settings: the open job's copy takes the edited fields, in
   *  every undo step, so Ctrl+Z in the job never brings back a value Settings no longer holds
   *  (Settings has no undo). A calculation under way loses its result: the project changed. */
  materialChanged(id: string, patch: Partial<Omit<MaterialDef, 'id'>>): void {
    this.history = mapAll(this.history, (p) => patchMaterial(p, id, patch));
  }

  /** Shows the app in a language; one that cannot be loaded leaves the language as it was. */
  private async speak(lang: Lang): Promise<boolean> {
    try {
      if (lang !== i18n.lang) await setLang(lang);
      nameWindow(tr`Розкрій`);
      return true;
    } catch {
      return false;
    }
  }

  /** «Мова» in Settings. The shipped materials and bands still under their shipped names take the
   *  new language's, in the catalogue and in the open job; a name the person gave stays. */
  setLanguage(lang: Lang): Promise<void> {
    // One after another: a language chosen while the one before it still loads starts from its names.
    this.switching = this.switching.then(() => this.switchLanguage(lang));
    return this.switching;
  }
  private switching: Promise<void> = Promise.resolve();

  private async switchLanguage(lang: Lang): Promise<void> {
    if (this.busy || lang === i18n.lang) return;
    const from = i18n.lang;
    if (!(await this.speak(lang))) {
      this.notify(tr`Не вдалося завантажити мову.`, 'error');
      return;
    }
    const renamed = <T extends { id: string; name: string }>(x: T): T =>
      shippedName(x.id, from) === x.name && shippedName(x.id) !== x.name ? { ...x, name: shippedName(x.id)! } : x;
    this.closeToast();
    this.updateSettings((s) => ({ ...s, language: lang, materials: s.materials.map(renamed), bands: s.bands.map(renamed) }));
    // Every undo step, and the saved state with them: the same step stays the same object, so a saved
    // job is not marked changed.
    const done = new Map<Project, Project>();
    const inLang = (p: Project): Project => {
      let q = done.get(p);
      if (!q) done.set(p, (q = this.inThisLanguage(p)));
      return q;
    };
    this.history = mapAll(this.history, inLang);
    if (this.savedProject) this.savedProject = inLang(this.savedProject);
  }

  /** A job whose shipped materials and bands are named in another language names them in this one. */
  private inThisLanguage(p: Project): Project {
    const materials = p.materials.map((m) => inChosenLanguage(m, this.settings.materials));
    const bands = p.bands?.map((b) => inChosenLanguage(b, this.settings.bands));
    const same = materials.every((m, i) => m === p.materials[i]) && (bands ?? []).every((b, i) => b === p.bands![i]);
    return same ? p : { ...p, materials, ...(bands ? { bands } : {}) };
  }

  async newProject(): Promise<void> {
    if (this.busy) return;
    if (this.dirty && !(await ask(tr`Поточне завдання не збережено. Почати нове?`, { okLabel: tr`Почати нове` }))) return;
    let p = newProject(this.settings);
    if (this.settings.materials.length) p = addMaterial(p, this.settings.materials[0]);
    this.jobNumber += 1;
    this.writingTo = null;
    this.history = createHistory(p);
    this.savedProject = this.project;
    this.filePath = null;
    this.activeMaterial = p.materials[0]?.id ?? null;
    this.selection = [];
    this.cellDrafts = {};
    this.screen = 'job';
  }

  async open(): Promise<void> {
    if (this.busy) return;
    if (this.dirty && !(await ask(tr`Поточне завдання не збережено. Відкрити інше?`, { okLabel: tr`Відкрити інше` }))) return;
    try {
      const picked = await pickProjectToOpen(tr`Відкрити завдання`);
      if (!picked) return;
      const { project: p, notes } = this.adoptCatalogue(this.inThisLanguage(parseProject(picked.text)));
      this.jobNumber += 1;
      this.writingTo = null;
      this.history = createHistory(p);
      this.savedProject = this.project;
      this.filePath = picked.path;
      this.activeMaterial = p.materials[0]?.id ?? null;
      this.selection = [];
      this.cellDrafts = {};
      this.screen = p.result ? 'layout' : 'job';
      this.notify([tr`Відкрито: ${picked.path}`, ...notes].join(' '));
    } catch (e) {
      this.notify(tr`Не вдалося відкрити завдання: ${errText(e)}`, 'error');
    }
  }

  /** «Додати з файлу…»: rows of another saved job appended to this one. */
  async append(): Promise<void> {
    if (this.busy) return;
    const job = this.jobNumber;
    try {
      const picked = await pickProjectToOpen(tr`Додати рядки з іншого завдання`);
      if (!picked) return;
      if (job !== this.jobNumber) {
        this.notify(tr`Рядки не додано: поки читався файл, відкрито інше завдання. Додайте їх ще раз.`, 'error');
        return;
      }
      // A calculation started while the file was read: the project stays as it was sent.
      if (this.busy) {
        this.notify(tr`Рядки не додано: іде розрахунок. Додайте їх ще раз, коли він закінчиться.`, 'error');
        return;
      }
      const { project: extra, notes } = this.adoptCatalogue(this.inThisLanguage(parseProject(picked.text)));
      const before = this.project;
      this.edit((p) => appendProject(p, extra), () => tr`Додано рядки з файлу`);
      if (this.project === before) {
        this.notify([tr`У файлі ${picked.path} немає рядків, які можна додати.`, ...notes].join(' '));
        return;
      }
      this.screen = 'job';
      const sheets = appendedStockRows(extra);
      const what = tr`Додано рядків деталей: ${extra.parts.length}${sheets ? tr`, рядків листів: ${sheets}` : ''} із ${picked.path}.`;
      this.notify([what, ...notes].join(' '));
    } catch (e) {
      this.notify(tr`Не вдалося додати рядки: ${errText(e)}`, 'error');
    }
  }

  /** The name a save dialog proposes: the job's name; a printout or export adds the calculation's
   *  time, so two jobs' maps (or two calculations of one job) never get the same name. */
  defaultName(ext: string): string {
    const r = this.project.result;
    const when = ext === FILE_EXTENSION || !r ? null : new Date(r.computedAt);
    return exportFileName(this.project, this.filePath, ext, when);
  }

  async save(as = false): Promise<void> {
    if (this.busy) return;
    let path = this.writingTo ?? this.filePath;
    let job = this.jobNumber;
    try {
      if (as || !path) {
        path = await pickSavePath(tr`Зберегти завдання`, path ?? this.defaultName(FILE_EXTENSION), projectFilter);
        if (!path) return;
        if (!path.toLowerCase().endsWith(`.${FILE_EXTENSION}`)) path += `.${FILE_EXTENSION}`;
      }
      // What is written is what becomes «saved», even if an edit lands while the file is written.
      const snap = this.project;
      job = this.jobNumber;
      this.writingTo = path;
      const text = serializeProject(snap, usedBands(snap, this.settings.bands));
      const file = path;
      const write = this.writing.then(() => writeProject(file, text));
      this.writing = write.catch(() => {});
      await write;
      // Another job may have been opened during a slow write: the file is not that job's.
      if (job === this.jobNumber) {
        this.filePath = path;
        this.savedProject = snap;
        // The next typing into the same cell is a new undo step: the saved state stays reachable.
        this.history = seal(this.history);
        if (this.writingTo === path) this.writingTo = null;
      }
      // The web build's save is a download: the file is the saved copy.
      this.notify(inTauri ? tr`Збережено: ${path}` : tr`Файл завантажено: ${path}`);
    } catch (e) {
      if (job === this.jobNumber && this.writingTo === path) this.writingTo = null;
      this.notify(tr`Не вдалося зберегти: ${errText(e)}`, 'error');
    }
  }

  /** Before printing or exporting: a calculation made before the last changes is recalculated, or
   *  the printout is cancelled. Never prints a stale map silently. */
  private async freshResult(): Promise<boolean> {
    const r = this.project.result;
    if (!r) return false;
    if (!r.stale) return true;
    // Nothing to calculate: said at once, not after a «yes» to a question that cannot be carried out.
    if (!hasPartsToCut(this.project)) {
      this.noParts();
      return false;
    }
    // Text fields (order, client, note) never make a layout stale: only sizes, quantities, grain,
    // band, materials and sheets do, and those would print wrong.
    const yes = await ask(tr`Після розрахунку змінено деталі або листи, тож карта вже не відповідає завданню. Перерахувати? Розкрій буде знайдено заново, а переміщення вручну — втрачено.`, {
      okLabel: tr`Перерахувати`,
      cancelLabel: tr`Скасувати`,
    });
    if (!yes) return false;
    await this.calculate(r.effort);
    const now = this.project.result;
    return !!now && !now.stale;
  }

  async exportXlsx(): Promise<void> {
    if (!this.project.result || this.busy) return;
    if (!(await this.freshResult())) return;
    const path = await pickSavePath(tr`Експорт у Excel`, this.defaultName('xlsx'), xlsxFilter).catch(() => null);
    if (!path) return;
    try {
      await exportXlsx(path, buildWorkbook(this.project, this.project.result, $state.snapshot(this.settings) as Settings));
      this.notify(tr`Експортовано: ${path}`);
    } catch (e) {
      this.notify(tr`Не вдалося експортувати: ${errText(e)}`, 'error');
    }
  }

  /** The printout as PDF bytes: the same pages for «Друк» and «Зберегти PDF». */
  private async pdfBytes(): Promise<Uint8Array> {
    // The project is a plain value (the history is raw): no copy needed.
    const snap = this.project;
    if (!snap.result) throw new Error(tr`немає розрахунку`);
    const settings = $state.snapshot(this.settings) as Settings;
    // pdf-lib and the fonts load on first use, not at start.
    const { buildPdf, pdfFonts } = await import('./pdf');
    return buildPdf({ project: snap, result: snap.result, settings, perPage: settings.print.perPage }, await pdfFonts());
  }

  async print(): Promise<void> {
    if (!this.project.result || this.busy) return;
    if (!(await this.freshResult())) return;
    try {
      this.busy = { label: tr`Підготовка друку…`, started: Date.now(), fixed: true };
      await printPdf(this.defaultName('pdf'), await this.pdfBytes());
    } catch (e) {
      this.notify(tr`Не вдалося підготувати друк: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      this.busy = null;
    }
  }

  async savePdf(): Promise<void> {
    if (!this.project.result || this.busy) return;
    if (!(await this.freshResult())) return;
    const path = await pickSavePath(tr`Зберегти PDF`, this.defaultName('pdf'), pdfFilter).catch(() => null);
    if (!path) return;
    try {
      this.busy = { label: tr`Збереження PDF…`, started: Date.now(), fixed: true };
      await savePdf(path, await this.pdfBytes());
      this.notify(inTauri ? tr`PDF збережено: ${path}` : tr`PDF завантажено.`);
    } catch (e) {
      this.notify(tr`Не вдалося зберегти PDF: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      this.busy = null;
    }
  }


  // ----------------------------------------------------------------------------------------------
  // Paste
  // ----------------------------------------------------------------------------------------------

  /** Pasted text into the parts table. Returns false when it was not table data. */
  paste(text: string, at?: number): boolean {
    const r = parsePaste(text, this.settings.bands);
    if (r.kind === 'empty') return false;
    if (r.kind === 'needs-mapping') {
      // The dialog starts from a guess: the first three columns of numbers are length, width and
      // quantity; the person corrects it.
      const guess = guessMapping(r.cells);
      this.mapping = { cells: r.cells, mapping: guess.mapping, skipFirst: guess.skipFirst, at };
      return true;
    }
    this.insertRows(r.rows, at, r.problems.map((p) => tr`рядок ${p.line}: ${p.message}`), r.ignored, r);
    return true;
  }

  applyMapping(mapping: Mapping, skipFirst: boolean): void {
    if (!this.mapping) return;
    // While a calculation runs the dialog stays open with the columns chosen: «Вставити» again later.
    if (this.busy) {
      this.notify(tr`Іде розрахунок: натисніть «Вставити», коли він закінчиться.`, 'error');
      return;
    }
    const cells = skipFirst ? this.mapping.cells.slice(1) : this.mapping.cells;
    const read = applyMapping(cells, mapping, skipFirst ? 2 : 1, this.settings.bands, skipFirst ? this.mapping.cells[0] : []);
    const at = this.mapping.at;
    this.mapping = null;
    this.insertRows(read.rows, at, read.problems.map((p) => tr`рядок ${p.line}: ${p.message}`), [], read);
  }

  private insertRows(
    rows: PastedPart[],
    at: number | undefined,
    problems: string[],
    ignored: string[],
    { bandAsSides, converted }: { bandAsSides?: BandAsSides; converted?: string[] },
  ): void {
    if (this.busy) {
      this.notify(tr`Іде розрахунок: вставте рядки ще раз, коли він закінчиться.`, 'error');
      return;
    }
    if (!rows.length) {
      this.notify(problems.length ? tr`Нічого не вставлено: ${problems.slice(0, 3).join('; ')}` : tr`Нічого не вставлено.`, 'error');
      return;
    }
    const fallback = this.activeMaterialId ?? this.settings.materials[0]?.id ?? '';
    let report: ReturnType<typeof insertPasted> | null = null;
    this.edit((p) => {
      let base = p;
      if (!base.materials.some((m) => m.id === fallback)) {
        const m = this.settings.materials.find((x) => x.id === fallback);
        if (m) base = addMaterial(base, m);
      }
      report = insertPasted(base, rows, $state.snapshot(this.settings) as Settings, fallback, at);
      return report.project;
    }, () => tr`Вставлено ${count(rows.length, NOUNS.row)}`);
    const r = report as ReturnType<typeof insertPasted> | null;
    // Where the rows went: the material they took (a new job's default one, or what the paste named).
    const ids = new Set(r?.ids ?? []);
    const mats = [...new Set(this.project.parts.filter((p) => ids.has(p.id)).map((p) => p.material))]
      .map((id) => this.project.materials.find((m) => m.id === id)?.name)
      .filter((n): n is string => !!n)
      .map(quoted);
    const into = mats.length === 1 ? tr` — у матеріал ${mats[0]}` : mats.length > 1 ? tr` — у матеріали ${mats.join(', ')}` : '';
    const notes = [tr`Вставлено рядків: ${rows.length}${into}.`];
    if (r?.addedMaterials.length) notes.push(tr`Додано матеріали: ${r.addedMaterials.join(', ')}.`);
    // A name the catalogue does not know became a new material: it joins the catalogue to be edited.
    if (r?.createdMaterials.length) notes.push(...this.adoptCatalogue(this.project).notes);
    if (bandAsSides) {
      notes.push(
        tr`У стовпці «Кромка» стоять літери сторін (${bandAsSides.letters.join(', ')}), а не назва кромки: Д — довга сторона деталі, К — коротка, тож ДДКК — усі чотири, ДД — дві довгі. Ці сторони позначено в «Сторонах», а кромку взято першу з довідника: «${bandAsSides.band}». Перевірте.`,
      );
    }
    if (converted) notes.push(tr`Переведено в міліметри: ${converted.join(', ')}. Перевірте розміри.`);
    if (r?.unknownBands.length) notes.push(tr`Невідомі кромки: ${r.unknownBands.join(', ')}.`);
    if (ignored.length) notes.push(tr`Пропущено стовпці: ${ignored.join(', ')}.`);
    if (problems.length) notes.push(tr`Перевірте: ${problems.slice(0, 4).join('; ')}${problems.length > 4 ? '…' : ''}`);
    // What asks to be checked stays on screen until closed.
    this.notify(notes.join(' '), problems.length || r?.createdMaterials.length || bandAsSides || converted ? 'warn' : 'info');
    this.selection = r?.ids ?? [];
  }

  // ----------------------------------------------------------------------------------------------
  // Calculation and manual moves
  // ----------------------------------------------------------------------------------------------

  /** A calculation was asked for and there is nothing to cut: over to the table where parts are typed. */
  private noParts(): void {
    this.screen = 'job';
    this.notify(tr`Немає жодної заповненої деталі: потрібні довжина, ширина і кількість.`, 'error');
  }

  async calculate(effort: EEffort): Promise<void> {
    if (this.busy) return;
    const project = this.project;
    const job = buildJob(project, effort);
    if (!job.parts.length) {
      this.noParts();
      return;
    }
    const skipped = project.parts.filter((p) => partIsIncomplete(p, project)).length;
    const badStock = materialLoads(project).reduce((n, l) => n + l.invalidStock, 0);
    this.busy = { label: EFFORT_TEXT[effort].busy, started: Date.now() };
    try {
      const solution = await this.engine.solve(job);
      if (this.project !== project) return;
      this.apply(
        (p) => ({
          ...p,
          result: {
            job,
            effort,
            computedAt: new Date().toISOString(),
            solution,
            unplaced: solution.unplaced.map((u) => ({ ...u })),
            stale: false,
            numbers: partNumbers(p),
            original: null,
          },
        }),
        EFFORT_TEXT[effort].step,
      );
      this.screen = 'layout';
      const notes: string[] = [];
      if (solution.stopped_early) notes.push(tr`Ретельний розрахунок зупинено за часом: показано найкраще знайдене.`);
      if (skipped) notes.push(tr`Не враховано незаповнених рядків: ${skipped} (позначені в таблиці деталей).`);
      if (badStock) notes.push(tr`Не враховано рядків листів із помилкою: ${badStock} (позначені в таблицях листів).`);
      if (notes.length) this.notify(notes.join(' '), 'info');
    } catch (e) {
      if (e instanceof EngineStopped) this.notify(tr`Розрахунок зупинено.`);
      else this.notify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      this.busy = null;
    }
  }

  stop(): void {
    if (!this.busy || this.busy.fixed) return;
    this.transport.stop();
  }

  partName(id: string): string {
    const n = this.project.result?.numbers[id];
    return n ? tr`№${n}` : tr`деталь`;
  }

  /** «Скинути зміни»: the layout as the engine gave it, every move by hand undone in one step
   *  (itself undone by Ctrl+Z). */
  resetMoves(): void {
    const r = this.project.result;
    if (!r?.original || this.busy) return;
    this.apply((p) => {
      if (!p.result?.original) return p;
      const { original } = p.result;
      return { ...p, result: { ...p.result, solution: original.solution, unplaced: original.unplaced, original: null } };
    }, tr`Скинуто переміщення`);
    this.refusal = null;
    this.notify(keys(tr`Повернуто розкрій, як його розрахувала програма. Ctrl+Z — назад до переміщень.`));
  }

  /** Where the last successful move put its part (null: off the sheets), for the layout screen to keep
   *  hold of it. */
  landed: Landed | null = null;

  /** A drag or a turn on the layout. A refusal leaves everything as it was and says why. */
  async move(req: MoveRequest, label: string): Promise<boolean> {
    const project = this.project;
    const result = project.result;
    if (!result || this.busy) return false;
    // A part bigger than an empty sheet of the row: said in its own words (the engine would only
    // say there is no room).
    if (req.target.kind === 'new') {
      const stockId = req.target.stock;
      const row = result.job.stock.find((s) => s.id === stockId);
      const part = result.job.parts.find((p) => p.id === (req.source.kind === 'unplaced' ? req.source.part : (req.source.part ?? result.solution.patterns[req.source.pattern]?.placements[req.source.placement]?.part)));
      const mat = part && result.job.materials.find((m) => m.id === part.material);
      const refusal = row && part ? newSheetRefusal(part, row, part.rotation !== 'Locked' || !(mat?.has_grain ?? true), req.rotated, this.partName(part.id), mat?.kerf ?? 0, result.job.options.trim_includes_kerf) : null;
      if (refusal) {
        this.refusal = refusal;
        return false;
      }
    }
    this.busy = { label: tr`Перевірка розміщення…`, started: Date.now() };
    try {
      const out = await movePart(
        this.engine,
        { job: result.job, patterns: result.solution.patterns, unplaced: result.unplaced },
        req,
        (id) => this.partName(id),
      );
      if (this.project !== project) return false;
      if (!out.ok) {
        this.refusal = out.reason;
        return false;
      }
      this.landed = out.landed;
      // A part put back where it was: no undo step, and the layout still counts as the engine's.
      if (sameLayout(out.state, { patterns: result.solution.patterns, unplaced: result.unplaced })) {
        this.refusal = null;
        return true;
      }
      this.apply(
        (p) =>
          p.result
            ? {
                ...p,
                result: {
                  ...p.result,
                  solution: { ...out.solution, stopped_early: p.result.solution.stopped_early },
                  unplaced: out.state.unplaced,
                  // The engine's layout, kept once, for «Скинути зміни».
                  // null: the engine's own layout, kept now. Absent (an older version's result, maybe
                  // moved already): nothing to keep, as it may not be the engine's.
                  original:
                    p.result.original === null ? { solution: p.result.solution, unplaced: p.result.unplaced } : p.result.original,
                },
              }
            : p,
        label,
      );
      this.refusal = null;
      return true;
    } catch (e) {
      this.refusal = e instanceof Error ? e.message : String(e);
      return false;
    } finally {
      this.busy = null;
    }
  }
}

export const app = new App();
