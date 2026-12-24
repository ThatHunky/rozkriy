// The app's state class against a fake shell: questions, the session, saving, the catalogue.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  files: new Map<string, string>(),
  answers: [] as boolean[],
  asked: [] as string[],
  failSave: false,
  failLoad: new Set<string>(),
  failBackup: false,
  picked: null as { path: string; text: string } | Error | null,
  savePath: 'C:/jobs/a.wwcut' as string | null,
  inTauri: true,
  xlsx: [] as string[],
  /** While set, a project file's write (or the read of a picked one) waits for it: a slow disk. */
  slowWrite: null as Promise<void> | null,
  slowPick: null as Promise<void> | null,
}));

vi.mock('../src/lib/host', () => ({
  get inTauri() {
    return h.inTauri;
  },
  ask: async (message: string) => {
    h.asked.push(message);
    return h.answers.shift() ?? false;
  },
  loadData: async (name: string) => {
    if (h.failLoad.has(name)) throw new Error('EACCES');
    return h.files.get(name) ?? null;
  },
  backupData: async (name: string) => {
    if (h.failBackup || !h.files.has(name)) return null;
    const moved = `${name}.bad-1`;
    h.files.set(moved, h.files.get(name)!);
    h.files.delete(name);
    h.failLoad.delete(name);
    return moved;
  },
  saveData: async (name: string, text: string) => {
    if (h.failSave) throw new Error('диск заповнено');
    h.files.set(name, text);
  },
  pickProjectToOpen: async () => {
    if (h.slowPick) await h.slowPick;
    if (h.picked instanceof Error) throw h.picked;
    return h.picked;
  },
  pickSavePath: async () => h.savePath,
  writeProject: async (path: string, text: string) => {
    if (h.slowWrite) await h.slowWrite;
    h.files.set(`file:${path}`, text);
  },
  exportXlsx: async (path: string) => void h.xlsx.push(path),
  printPdf: async () => {},
  savePdf: async () => {},
  onAppClose: async () => {},
  systemLanguage: () => 'uk',
  nameWindow: () => {},
  projectFilter: { name: 'p', extensions: ['wwcut'] },
  pdfFilter: { name: 'PDF', extensions: ['pdf'] },
  xlsxFilter: { name: 'Excel', extensions: ['xlsx'] },
}));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: async () => {} }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.0' }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: async () => null }));

const { App, SAVE_RETRY_MS } = await import('../src/lib/app.svelte');
const { newPartRow, newProject, seedSettings } = await import('../src/lib/model');
const { addMaterial, deleteParts, removeMaterial, setPartField } = await import('../src/lib/reducers');
const { parseProject, serializeProject, sessionText } = await import('../src/lib/project');
const { materialName } = await import('../src/lib/report');
const { hasPartsToCut } = await import('../src/lib/job');
const { testEngine } = await import('./engine');

type AppT = InstanceType<typeof App>;

function job(note = '') {
  const s = seedSettings();
  const p = addMaterial(newProject(s), s.materials[0]);
  return { ...p, parts: [{ ...newPartRow('ply4', 'along'), length: 600, width: 400, qty: 2, note }] };
}

async function started(): Promise<AppT> {
  const app = new App();
  (app as unknown as { engine: unknown }).engine = testEngine();
  await app.init();
  return app;
}

function typeInto(app: AppT, note: string) {
  if (!app.project.parts.length) app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
  const id = app.project.parts[0].id;
  app.edit((p) => setPartField(p, id, 'note', note), 'Примітка', `cell:${id}:note`);
}

beforeEach(() => {
  vi.useFakeTimers();
  h.files.clear();
  h.answers = [];
  h.asked = [];
  h.failSave = false;
  h.failLoad.clear();
  h.failBackup = false;
  h.picked = null;
  h.savePath = 'C:/jobs/a.wwcut';
  h.inTauri = true;
  h.xlsx = [];
  h.slowWrite = null;
  h.slowPick = null;
});
afterEach(() => vi.useRealTimers());

describe('questions are awaited (R1)', () => {
  it('a «no» keeps the unsaved job', async () => {
    const app = await started();
    typeInto(app, 'не збережено');
    h.answers = [false];
    await app.newProject();
    expect(h.asked).toHaveLength(1);
    expect(app.project.parts[0].note).toBe('не збережено');
    h.answers = [true];
    await app.newProject();
    expect(app.project.parts).toHaveLength(0);
  });
});

describe('the session (R2, T15)', () => {
  it('comes back unsaved when it had unsaved edits, and New asks', async () => {
    h.files.set('session.json', sessionText(job('правка'), 'C:/jobs/a.wwcut', true));
    const app = await started();
    expect(app.project.parts[0].note).toBe('правка');
    expect(app.filePath).toBe('C:/jobs/a.wwcut');
    expect(app.dirty).toBe(true);
    await app.newProject();
    expect(h.asked).toHaveLength(1);
    expect(app.project.parts[0].note).toBe('правка');
  });

  it('comes back saved when it was saved', async () => {
    h.files.set('session.json', sessionText(job(), 'C:/jobs/a.wwcut', false));
    expect((await started()).dirty).toBe(false);
  });

  it('reads the older form (the project as a string) and takes it as unsaved', async () => {
    h.files.set('session.json', JSON.stringify({ project: serializeProject(job('старе')), filePath: 'C:/jobs/a.wwcut' }));
    const app = await started();
    expect(app.project.parts[0].note).toBe('старе');
    expect(app.dirty).toBe(true);
  });

  it('is written as one compact JSON value with the dirty flag, also after a plain save', async () => {
    const app = await started();
    typeInto(app, 'x');
    await app.autosave();
    const text = h.files.get('session.json')!;
    expect(text).not.toContain('\n');
    const s = JSON.parse(text);
    expect(typeof s.project).toBe('object');
    expect(s.dirty).toBe(true);
    await app.save();
    await app.autosave();
    expect(JSON.parse(h.files.get('session.json')!).dirty).toBe(false);
  });
});

describe('saving (T6, T7, W7, T10)', () => {
  it('a failing autosave is said once and retried until it works', async () => {
    const app = await started();
    h.failSave = true;
    app.scheduleSave('session', 0);
    await vi.advanceTimersByTimeAsync(1);
    expect(app.toast?.kind).toBe('error');
    app.toast = null;
    // (read through a function: TypeScript narrowed `app.toast` to null above)
    const toast = (a: AppT) => a.toast;
    await vi.advanceTimersByTimeAsync(SAVE_RETRY_MS);
    // The session's failure is not said again (the settings' own one, also failing here, stays on
    // screen: an error message waits to be closed).
    expect(toast(app)?.text ?? '').not.toContain('поточне завдання');
    h.failSave = false;
    await vi.advanceTimersByTimeAsync(SAVE_RETRY_MS);
    expect(toast(app)?.text).toContain('знову');
    expect(h.files.has('session.json')).toBe(true);
  });

  it('flushSaves writes a pending autosave at once', async () => {
    const app = await started();
    typeInto(app, 'перед закриттям');
    app.scheduleSave('session');
    await app.flushSaves();
    expect(h.files.get('session.json')).toContain('перед закриттям');
  });

  it('a close before the files are read writes nothing over them', async () => {
    h.files.set('settings.json', 'unread');
    h.files.set('session.json', 'unread');
    await new App().flushSaves();
    expect(h.files.get('settings.json')).toBe('unread');
    expect(h.files.get('session.json')).toBe('unread');
  });

  it('marks as saved the project it wrote; the web build says the file was downloaded', async () => {
    const app = await started();
    typeInto(app, 'a');
    await app.save();
    expect(app.dirty).toBe(false);
    expect(parseProject(h.files.get('file:C:/jobs/a.wwcut')!).parts[0].note).toBe('a');
    h.inTauri = false;
    typeInto(app, 'ab');
    await app.save();
    expect(app.toast?.text).toContain('Файл завантажено');
    expect(app.dirty).toBe(false);
  });

  it('typing into the same cell after a save is a new undo step (the saved state stays reachable)', async () => {
    const app = await started();
    typeInto(app, 'a');
    await app.save();
    const saved = app.project;
    typeInto(app, 'ab');
    app.undo();
    expect(app.project).toBe(saved);
    expect(app.dirty).toBe(false);
  });
});

/** A promise the test ends when it wants to. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((done) => (open = done));
  return { wait, open };
}

describe('a slow disk', () => {
  it('a save that ends after «Нове» does not tie the new job to the old file', async () => {
    const app = await started();
    app.filePath = 'C:/jobs/a.wwcut';
    typeInto(app, 'перше');
    const slow = gate();
    h.slowWrite = slow.wait;
    const saving = app.save();
    h.answers = [true];
    await app.newProject();
    slow.open();
    await saving;
    expect(h.files.get('file:C:/jobs/a.wwcut')).toContain('перше');
    expect(app.filePath).toBeNull();
    expect(app.dirty).toBe(false);
    // The new job asks for a file of its own.
    h.slowWrite = null;
    h.savePath = 'C:/jobs/b.wwcut';
    typeInto(app, 'друге');
    await app.save();
    expect(h.files.get('file:C:/jobs/a.wwcut')).toContain('перше');
    expect(h.files.get('file:C:/jobs/b.wwcut')).toContain('друге');
  });

  it('two saves in a row land in their order', async () => {
    const app = await started();
    app.filePath = 'C:/jobs/a.wwcut';
    typeInto(app, 'раніше');
    const slow = gate();
    h.slowWrite = slow.wait;
    const first = app.save();
    typeInto(app, 'пізніше');
    h.slowWrite = null;
    const second = app.save();
    slow.open();
    await Promise.all([first, second]);
    expect(h.files.get('file:C:/jobs/a.wwcut')).toContain('пізніше');
    expect(app.dirty).toBe(false);
  });

  it('a save during a slow «Зберегти як» goes to the new file, not the old one', async () => {
    const app = await started();
    app.filePath = 'C:/jobs/a.wwcut';
    h.savePath = 'C:/jobs/b.wwcut';
    typeInto(app, 'перша версія');
    const slow = gate();
    h.slowWrite = slow.wait;
    const as = app.save(true);
    await vi.waitFor(() => expect((app as unknown as { writingTo: string | null }).writingTo).toBe('C:/jobs/b.wwcut'));
    typeInto(app, 'друга версія');
    const again = app.save();
    slow.open();
    await Promise.all([as, again]);
    expect(h.files.has('file:C:/jobs/a.wwcut')).toBe(false);
    expect(h.files.get('file:C:/jobs/b.wwcut')).toContain('друга версія');
    expect(app.filePath).toBe('C:/jobs/b.wwcut');
    expect(app.dirty).toBe(false);
  });

  it('rows picked for one job are not added to another opened meanwhile', async () => {
    const app = await started();
    h.picked = { path: 'C:/jobs/b.wwcut', text: serializeProject(job('чуже')) };
    const slow = gate();
    h.slowPick = slow.wait;
    const adding = app.append();
    h.answers = [true];
    await app.newProject();
    slow.open();
    await adding;
    expect(app.project.parts).toHaveLength(0);
    expect(app.toast?.text).toContain('не додано');
  });

  it('«Додати з файлу» does not claim rows it could not add', async () => {
    const app = await started();
    typeInto(app, 'своє');
    h.picked = { path: 'C:/jobs/b.wwcut', text: serializeProject(job('чуже')) };
    const slow = gate();
    h.slowPick = slow.wait;
    const adding = app.append();
    app.busy = { label: 'Розрахунок…', started: 0 };
    slow.open();
    await adding;
    expect(app.toast?.kind).toBe('error');
    expect(app.toast?.text).toContain('не додано');
    app.busy = null;
    await app.append();
    expect(app.project.parts.map((p) => p.note)).toEqual(['своє', 'чуже']);
    expect(app.toast?.text).toContain('Додано рядків деталей: 1');
  });
});

describe('before an update closes the app', () => {
  const save = (app: AppT) => (app as unknown as { saveBeforeUpdate(): Promise<void> }).saveBeforeUpdate();

  it('writes the session and the settings; a failed write stops the update', async () => {
    const app = await started();
    typeInto(app, 'перед оновленням');
    h.failSave = true;
    await expect(save(app)).rejects.toThrow('диск заповнено');
    h.failSave = false;
    await save(app);
    expect(h.files.get('session.json')).toContain('перед оновленням');
    expect(h.files.has('settings.json')).toBe(true);
  });

  it('after a failed start leaves the files alone, and stops when a job would be lost', async () => {
    h.files.set('settings.json', '{"kept":1}');
    h.files.set('session.json', '{"kept":2}');
    const app = new App();
    const broken = vi.spyOn(app as unknown as { load(): Promise<void> }, 'load').mockRejectedValue(new Error('збій'));
    await app.init();
    broken.mockRestore();
    await save(app);
    typeInto(app, 'нове');
    await expect(save(app)).rejects.toThrow('Збережіть його у файл');
    expect(h.files.get('settings.json')).toBe('{"kept":1}');
    expect(h.files.get('session.json')).toBe('{"kept":2}');
  });
});

describe('opening (T8, W1, W2)', () => {
  it('shows an error the file picker throws', async () => {
    const app = await started();
    h.picked = new Error('invalid utf-8');
    await app.open();
    expect(app.toast?.kind).toBe('error');
    expect(app.toast?.text).toContain('invalid utf-8');
    await app.append();
    expect(app.toast?.text).toContain('invalid utf-8');
  });

  it('a file from another PC brings its materials and band types into the catalogue', async () => {
    const app = await started();
    const s = seedSettings();
    let p = addMaterial(newProject(s), { ...s.materials[0], id: 'mOther', name: 'Фанера 15 мм' });
    p = { ...p, parts: [{ ...newPartRow('mOther', 'along'), length: 600, width: 400, qty: 1, band: 'bOther', sides: { l1: true, l2: true, w1: false, w2: false } }] };
    const band = { id: 'bOther', name: 'ABS 1 мм', thickness: 1, color: '#123456' };
    h.picked = { path: 'C:/jobs/b.wwcut', text: serializeProject(p, [band]) };
    await app.open();
    expect(app.settings.materials.some((m) => m.id === 'mOther')).toBe(true);
    expect(app.settings.bands.some((b) => b.id === 'bOther')).toBe(true);
    expect(app.toast?.text).toContain('додано до налаштувань');
    expect(app.project.bands).toBeUndefined();
  });

  it('a paste of an unknown material name adds it to the catalogue', async () => {
    const app = await started();
    app.paste('Матеріал\tДовжина\tШирина\tКількість\nБерезова 21\t600\t400\t2\n');
    expect(app.settings.materials.some((m) => m.name === 'Березова 21')).toBe(true);
    expect(app.toast?.text).toContain('додано до налаштувань');
  });
});

describe('damaged data files (T9)', () => {
  it('copies a damaged settings file aside before it is overwritten', async () => {
    h.files.set('settings.json', '{"materials": [');
    const app = await started();
    const copy = [...h.files.keys()].find((k) => k.startsWith('settings.json.bad-'));
    expect(copy).toBeDefined();
    expect(h.files.get(copy!)).toBe('{"materials": [');
    expect(app.toast?.kind).toBe('error');
    expect(app.toast?.text).toContain(copy!);
  });

  it('moves a file it could not read aside, then saves afresh', async () => {
    h.files.set('settings.json', 'kept');
    h.failLoad.add('settings.json');
    const app = await started();
    await app.saveSettings();
    expect(h.files.get('settings.json.bad-1')).toBe('kept');
    expect(h.files.get('settings.json')).not.toBe('kept');
    expect(app.toast?.text).toContain('settings.json.bad-1');
  });

  it('never overwrites a file it could neither read nor move aside', async () => {
    h.files.set('settings.json', 'kept');
    h.failLoad.add('settings.json');
    h.failBackup = true;
    const app = await started();
    await app.saveSettings();
    expect(h.files.get('settings.json')).toBe('kept');
    expect(app.toast?.kind).toBe('error');
  });

  it('copies a session it cannot read aside', async () => {
    h.files.set('session.json', '');
    await started();
    expect([...h.files.keys()].some((k) => k.startsWith('session.json.bad-'))).toBe(true);
  });
});

describe('the active material after an undo (R6)', () => {
  it('falls back to a material the project still has', async () => {
    const app = await started();
    const s = seedSettings();
    app.edit((p) => addMaterial(p, s.materials[2]), 'Додано');
    app.activeMaterial = s.materials[2].id;
    app.undo();
    expect(app.activeMaterialId).toBe(app.project.materials[0].id);
  });
});

describe('a Settings edit of a material', () => {
  it('is not undone by Ctrl+Z in the job, which would split the job from Settings', async () => {
    const app = await started();
    const id = app.project.materials[0].id;
    app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
    app.materialChanged(id, { kerf: 4.5 });
    app.undo();
    expect(app.project.materials[0].kerf).toBe(4.5);
    app.redo();
    expect(app.project.materials[0].kerf).toBe(4.5);
  });
});

describe('a stale layout is not printed silently (T1)', () => {
  async function calculated(): Promise<AppT> {
    const app = await started();
    app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
    await app.calculate('Normal');
    expect(app.project.result?.stale).toBe(false);
    const id = app.project.parts[0].id;
    app.edit((p) => setPartField(p, id, 'qty', 3), 'Кількість');
    expect(app.project.result?.stale).toBe(true);
    return app;
  }

  it('«Скасувати» exports nothing', async () => {
    const app = await calculated();
    h.answers = [false];
    await app.exportXlsx();
    expect(h.asked[0]).toContain('Перерахувати?');
    expect(h.xlsx).toHaveLength(0);
  });

  it('«Перерахувати» recalculates, then exports', async () => {
    const app = await calculated();
    h.answers = [true];
    await app.exportXlsx();
    expect(app.project.result?.stale).toBe(false);
    expect(h.xlsx).toHaveLength(1);
  });
});

describe('«Швидко» (T3)', () => {
  it('calculates with the Quick effort', async () => {
    const app = await started();
    app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
    await app.calculate('Quick');
    expect(app.project.result?.effort).toBe('Quick');
    expect(app.undoLabel).toBe('Швидкий розрахунок');
  });
});

describe('«Скинути зміни» (issue 10)', () => {
  it('keeps the engine layout from the first move and puts it back in one undoable step', async () => {
    const app = await started();
    app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
    await app.calculate('Normal');
    const engineSol = app.project.result!.solution;
    expect(app.project.result!.original).toBeNull();

    expect(await app.move({ source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, 'Знято')).toBe(true);
    expect(app.project.result!.original?.solution).toBe(engineSol);
    expect(app.project.result!.unplaced.length).toBe(1);
    // A second move keeps the first original, not the moved layout.
    await app.move({ source: { kind: 'unplaced', part: app.project.result!.unplaced[0].part }, target: { kind: 'unplaced' }, drop: null, rotated: null }, 'x');
    expect(app.project.result!.original?.solution).toBe(engineSol);

    app.resetMoves();
    expect(app.project.result!.solution).toBe(engineSol);
    expect(app.project.result!.unplaced).toEqual([]);
    expect(app.project.result!.original).toBeNull();
    app.undo();
    expect(app.project.result!.original?.solution).toBe(engineSol);
    expect(app.project.result!.unplaced.length).toBe(1);
  });

  it('the engine layout survives a save and a reopen', async () => {
    const app = await started();
    app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
    await app.calculate('Normal');
    await app.move({ source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, 'Знято');
    const { parseProject, serializeProject } = await import('../src/lib/project');
    const back = parseProject(serializeProject(app.project));
    expect(back.result?.original?.solution.patterns.length).toBe(app.project.result!.original!.solution.patterns.length);
    const damaged = JSON.parse(serializeProject(app.project));
    damaged.result.original.solution.patterns = 'x';
    const read = parseProject(JSON.stringify(damaged));
    expect(read.result).not.toBeNull();
    expect(read.result?.original).toBeUndefined();
    // Nothing moved: null survives the file too.
    app.resetMoves();
    expect(parseProject(serializeProject(app.project)).result?.original).toBeNull();
  });

  it('offers no reset for an older version\'s result, which may be moved already', async () => {
    const app = await started();
    app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
    await app.calculate('Normal');
    // A result as v0.1.0 saved it: no «original» field at all.
    app.edit((p) => {
      const { original: _drop, ...rest } = p.result!;
      return { ...p, result: rest };
    }, 'old');
    await app.move({ source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'unplaced' }, drop: null, rotated: null }, 'Знято');
    expect(app.project.result!.unplaced.length).toBe(1);
    expect(app.project.result!.original).toBeUndefined();
    app.resetMoves();
    expect(app.project.result!.unplaced.length).toBe(1);
  });
});

describe('a part dropped back in its place', () => {
  it('is no move: no undo step, no «Скинути зміни»', async () => {
    const app = await started();
    typeInto(app, '');
    await app.calculate('Normal');
    const before = app.project;
    const { x, y, rotated } = before.result!.solution.patterns[0].placements[0];
    const ok = await app.move({ source: { kind: 'sheet', pattern: 0, placement: 0 }, target: { kind: 'sheet', pattern: 0 }, drop: [x, y], rotated }, 'Деталь переміщено');
    expect(ok).toBe(true);
    expect(app.project).toBe(before);
  });
});

describe('«Масштаб» setting', () => {
  it('reads only the offered steps, «За шириною» included', async () => {
    const { parseSettings } = await import('../src/lib/app.svelte');
    expect(parseSettings('{}')!.view.zoom).toBe(1);
    expect(parseSettings('{"view":{"zoom":2}}')!.view.zoom).toBe(2);
    // A «view» that is not an object is not spread into the settings.
    expect(parseSettings('{"view":"x"}')!.view).toEqual({ zoom: 1 });
    expect(parseSettings('{"view":[3]}')!.view).toEqual({ zoom: 1 });
    expect(parseSettings('{"view":{"zoom":0}}')!.view.zoom).toBe(0);
    expect(parseSettings('{"view":{"zoom":7}}')!.view.zoom).toBe(1);
  });
});

describe('UX review: paste and messages', () => {
  it('a paste says which material the rows went into', async () => {
    const app = await started();
    expect(app.paste('600\t400\t2\n300\t200\t1\n')).toBe(true);
    expect(app.toast?.text).toBe('Вставлено рядків: 2 — у матеріал «Фанера 4 мм».');
    expect(app.toast?.kind).toBe('info');
    // Rows naming two materials: both are named.
    app.paste('Матеріал\tДовжина\tШирина\tКількість\nФанера 9 мм\t600\t400\t2\nФанера 6 мм\t500\t300\t1\n');
    expect(app.toast?.text).toContain('— у матеріали «Фанера 9 мм», «Фанера 6 мм».');
  });

  it('side letters in «Кромка» become sides, said in a message that waits to be closed', async () => {
    const app = await started();
    app.paste('Довжина\tШирина\tКількість\tКромка\n600\t400\t2\tДДКК\n600\t400\t1\tДД\n');
    // Done, but to be checked: amber, not the red of a failure, and it stays.
    expect(app.toast?.kind).toBe('warn');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(app.toast?.kind).toBe('warn');
    expect(app.toast?.text).toContain(
      'У стовпці «Кромка» стоять літери сторін (ДДКК, ДД), а не назва кромки: Д — довга сторона деталі, К — коротка, тож ДДКК — усі чотири, ДД — дві довгі. Ці сторони позначено в «Сторонах», а кромку взято першу з довідника: «ПВХ 0,4 мм». Перевірте.',
    );
    expect(app.project.parts.map((p) => p.band)).toEqual(['pvc04', 'pvc04']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(app.toast).not.toBeNull();
    app.closeToast();
    expect(app.toast).toBeNull();
  });

  it('an info message goes by itself', async () => {
    const app = await started();
    app.notify('Готово.');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.toast).toBeNull();
  });

  it('the column dialog opens with the numbers guessed', async () => {
    const app = await started();
    app.paste('1\tШафа\t600\t400\t2\tдуб\n2\tШафа\t700\t300\t1\tдуб\n');
    expect(app.mapping?.mapping).toEqual([null, null, 'length', 'width', 'qty', null]);
    expect(app.mapping?.skipFirst).toBe(false);
  });
});

describe('maps of a job whose parts are all gone', () => {
  it('«Перерахувати» and printing lead to the parts table, with no question that cannot be carried out', async () => {
    const app = await started();
    app.edit((p) => ({ ...p, parts: job().parts }), 'Рядок');
    await app.calculate('Normal');
    expect(app.screen).toBe('layout');
    const maps = app.project.result;
    app.edit((p) => deleteParts(p, p.parts.map((r) => r.id)), 'Видалено');
    h.asked = [];
    for (const go of [() => app.calculate('Normal'), () => app.print(), () => app.savePdf(), () => app.exportXlsx()]) {
      app.screen = 'layout';
      app.closeToast();
      await go();
      expect(app.screen).toBe('job');
      expect(app.toast?.text).toBe('Немає жодної заповненої деталі: потрібні довжина, ширина і кількість.');
    }
    expect(h.asked).toEqual([]);
    // The maps are kept, outdated, until there is something to calculate.
    expect(app.project.result?.solution).toBe(maps?.solution);
    expect(app.project.result?.stale).toBe(true);
    app.undo();
    expect(app.project.result?.stale).toBe(false);
  });

  it('a row without a size, or of a material the job lacks, is nothing to cut', () => {
    const p = job();
    expect(hasPartsToCut(p)).toBe(true);
    expect(hasPartsToCut({ ...p, parts: p.parts.map((r) => ({ ...r, width: null })) })).toBe(false);
    expect(hasPartsToCut({ ...p, materials: [] })).toBe(false);
  });
});

describe('a material taken out together with its parts', () => {
  it('is one step back, and its rows leave the selection', async () => {
    const app = await started();
    const two = addMaterial(job(), app.settings.materials[1]);
    const other = { ...newPartRow(two.materials[1].id, 'any'), length: 500, width: 300, qty: 1 };
    app.edit(() => ({ ...two, parts: [...two.parts, other] }), 'Деталі');
    const [gone, kept] = app.project.parts.map((r) => r.id);
    app.selection = [gone, kept];
    app.edit((p) => removeMaterial(deleteParts(p, [gone]), 'ply4'), 'Прибрано');
    app.dropGoneSelection();
    expect(app.project.materials.map((m) => m.id)).toEqual([two.materials[1].id]);
    expect(app.selection).toEqual([kept]);
    // The maps of the calculation before still name it: in words, not by its id.
    expect(materialName(app.project, 'ply4')).toBe('— немає в завданні —');
    app.undo();
    expect(app.project.parts.map((r) => r.id)).toEqual([gone, kept]);
    expect(app.project.materials).toHaveLength(2);
  });
});
