// «Мова» in Settings against the open job: the shipped names follow the language, the job stays saved,
// and a job from another language is shown in this one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ files: new Map<string, string>(), picked: null as { path: string; text: string } | null }));

vi.mock('../src/lib/host', () => ({
  inTauri: true,
  ask: async () => true,
  loadData: async (name: string) => h.files.get(name) ?? null,
  backupData: async () => null,
  saveData: async (name: string, text: string) => void h.files.set(name, text),
  pickProjectToOpen: async () => h.picked,
  pickSavePath: async () => 'C:/jobs/a.wwcut',
  writeProject: async (path: string, text: string) => void h.files.set(`file:${path}`, text),
  exportXlsx: async () => {},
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

const { App } = await import('../src/lib/app.svelte');
const { i18n, setLang, tr } = await import('../src/lib/i18n.svelte');
const { newPartRow, newProject, seedSettings } = await import('../src/lib/model');
const { addMaterial, setPartField } = await import('../src/lib/reducers');
const { serializeProject } = await import('../src/lib/project');

async function started() {
  const app = new App();
  await app.init();
  return app;
}
const nameOf = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name;

beforeEach(async () => {
  h.files.clear();
  h.picked = null;
  await setLang('uk');
});
afterEach(() => setLang('uk'));

describe('the language of the app', () => {
  it('names the shipped materials after each of several quick changes', async () => {
    const app = await started();
    await Promise.all([app.setLanguage('pl'), app.setLanguage('de'), app.setLanguage('en')]);
    expect(i18n.lang).toBe('en');
    expect(app.settings.language).toBe('en');
    const en = seedSettings('en');
    expect(app.settings.materials.filter((m) => en.materials.some((x) => x.id === m.id)).map((m) => m.name)).toEqual(en.materials.map((m) => m.name));
    expect(nameOf(app.settings.bands, 'pvc2')).toBe(nameOf(en.bands, 'pvc2'));
    await app.setLanguage('uk');
    expect(nameOf(app.settings.materials, 'mdf16')).toBe('МДФ 16 мм');
  });

  it('leaves a name the person gave', async () => {
    const app = await started();
    app.updateSettings((s) => ({ ...s, materials: s.materials.map((m) => (m.id === 'mdf16' ? { ...m, name: 'МДФ склад' } : m)) }));
    await app.setLanguage('en');
    expect(nameOf(app.settings.materials, 'mdf16')).toBe('МДФ склад');
  });

  it('does not mark a saved job changed, and undo brings back no name of the old language', async () => {
    const app = await started();
    app.edit((p) => ({ ...p, parts: [{ ...newPartRow(p.materials[0].id, 'along'), length: 600, width: 400, qty: 1 }] }), () => tr`Новий рядок`);
    await app.save();
    expect(app.dirty).toBe(false);
    const id = app.project.parts[0].id;
    await app.setLanguage('en');
    expect(app.dirty).toBe(false);
    app.edit((p) => setPartField(p, id, 'qty', 2), () => tr`Кількість`);
    expect(app.dirty).toBe(true);
    app.undo();
    expect(app.dirty).toBe(false);
    app.undo();
    expect(app.project.materials[0].name).toBe(nameOf(seedSettings('en').materials, app.project.materials[0].id));
  });

  it('gives the undo and redo tooltips in the language of the moment', async () => {
    const app = await started();
    app.edit((p) => ({ ...p, parts: [newPartRow(p.materials[0].id, 'along')] }), () => tr`Новий рядок`);
    expect(app.undoLabel).toBe('Новий рядок');
    await app.setLanguage('en');
    const en = tr`Новий рядок`;
    expect(en).not.toBe('Новий рядок');
    expect(app.undoLabel).toBe(en);
    app.undo();
    expect(app.redoLabel).toBe(en);
  });

  it('shows a job saved in another language in this one', async () => {
    const uk = seedSettings('uk');
    const file = serializeProject({ ...addMaterial(newProject(uk), uk.materials[5]), parts: [{ ...newPartRow('mdf16', 'along'), length: 600, width: 400, qty: 1, band: 'pvc2' }] }, uk.bands.filter((b) => b.id === 'pvc2'));
    const app = await started();
    await app.setLanguage('en');
    h.picked = { path: 'C:/jobs/uk.wwcut', text: file };
    await app.open();
    expect(app.project.materials.map((m) => m.name)).toEqual([nameOf(seedSettings('en').materials, 'mdf16')]);
    expect(app.dirty).toBe(false);
  });
});
