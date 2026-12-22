import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
let next: unknown = null;
let consent: 'none' | 'confirm' | 'password' | Error = 'confirm';
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
});

vi.mock('../src/lib/host', () => ({ inTauri: true }));
vi.mock('../src/lib/platform', () => ({ isWindows: false }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.0' }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string) => {
    if (cmd === 'open_release_page') {
      calls.push('page');
      return null;
    }
    if (cmd !== 'update_consent') throw new Error(`unexpected ${cmd}`);
    if (consent instanceof Error) throw consent;
    return consent;
  },
}));
vi.mock('@tauri-apps/plugin-updater', () => ({
  check: async () => next,
}));

const { Updates } = await import('../src/lib/updates.svelte');

function host(busy = false) {
  const notes: string[] = [];
  return {
    notes,
    isBusy: () => busy,
    saveSession: async () => {
      calls.push('save');
    },
    restart: async () => {
      calls.push('restart');
    },
    notify: (t: string) => notes.push(t),
  };
}

function update(fail = false) {
  return {
    version: '0.2.0',
    currentVersion: '0.1.0',
    date: '2027-01-10T10:00:00Z',
    body: 'Що нового:\n- друк двох листів',
    download: async () => {
      calls.push('download');
      if (fail) throw new Error('signature');
    },
    install: async () => {
      calls.push('install');
    },
  };
}

describe('self-update', () => {
  beforeEach(() => {
    calls.length = 0;
    consent = 'confirm';
    store.clear();
  });

  it('finds a new version and asks before anything is installed', async () => {
    next = update();
    const u = new Updates(host());
    await u.check(true);
    expect(u.stage).toBe('found');
    expect(u.open).toBe(true);
    expect(u.info).toMatchObject({ version: '0.2.0', current: '0.1.0', notes: 'Що нового:\n- друк двох листів' });
    expect(calls).toEqual([]);
  });

  it('downloads and checks first, then saves the open job, installs and restarts', async () => {
    next = update();
    const u = new Updates(host());
    await u.check(true);
    await Promise.all([u.install(), u.install()]);
    // Not on Windows here (node), so the app restarts itself; a double click installs once.
    expect(calls).toEqual(['download', 'save', 'install', 'restart']);
  });

  it('stops before installing when a calculation started during the download', async () => {
    let busy = false;
    next = { ...update(), download: async () => { calls.push('download'); busy = true; } };
    const h = { ...host(), isBusy: () => busy };
    const u = new Updates(h);
    await u.check(true);
    await u.install();
    expect(calls).toEqual(['download']);
    expect(u.stage).toBe('found');
  });

  it('never installs while the engine works', async () => {
    next = update();
    const h = host(true);
    const u = new Updates(h);
    await u.check(true);
    await u.install();
    expect(calls).toEqual([]);
    expect(h.notes[0]).toContain('Зачекайте');
  });

  it('a failed install says so and leaves the job alone', async () => {
    next = update(true);
    const h = host();
    const u = new Updates(h);
    await u.check(true);
    await u.install();
    expect(calls).toEqual(['download']);
    expect(u.stage).toBe('error');
    expect(h.notes[0]).toContain('Оновлення не встановлено');
  });

  it('a standard account can still install (Windows asks for the password), the same way', async () => {
    next = update();
    consent = 'password';
    const u = new Updates(host());
    await u.check(true);
    expect(u.stage).toBe('found');
    expect(u.open).toBe(true);
    expect(u.consent).toBe('password');
    await u.install();
    expect(calls).toEqual(['download', 'save', 'install', 'restart']);
  });

  it('a standard account is shown a version once on start, whatever it pressed; a manual check always shows it', async () => {
    next = update();
    consent = 'password';
    // Shown on start, then the app ended without «Пізніше» (an install without the password).
    const first = new Updates(host());
    await first.check(true);
    expect(first.open).toBe(true);

    // The next start: the same version is not shown, but Settings still has it to offer.
    const second = new Updates(host());
    await second.check(true);
    expect(second.open).toBe(false);
    expect(second.stage).toBe('found');
    expect(second.info?.version).toBe('0.2.0');
    await second.check(false);
    expect(second.open).toBe(true);

    // A newer version is shown again on start.
    next = { ...update(), version: '0.3.0' };
    const third = new Updates(host());
    await third.check(true);
    expect(third.open).toBe(true);
  });

  it('a standard account that pressed «Пізніше» is not shown that version on start either', async () => {
    next = update();
    consent = 'password';
    const first = new Updates(host());
    await first.check(true);
    first.later();
    expect(first.open).toBe(false);
    const second = new Updates(host());
    await second.check(true);
    expect(second.open).toBe(false);
  });

  it('an administrator is asked on every start, as before', async () => {
    next = update();
    const first = new Updates(host());
    await first.check(true);
    first.later();
    const second = new Updates(host());
    await second.check(true);
    expect(second.open).toBe(true);
  });

  it('a copy installed for this account only is asked on every start: its update needs no administrator', async () => {
    next = update();
    consent = 'none';
    const first = new Updates(host());
    await first.check(true);
    expect(first.consent).toBe('none');
    first.later();
    const second = new Updates(host());
    await second.check(true);
    expect(second.open).toBe(true);
    await second.install();
    expect(calls).toEqual(['download', 'save', 'install', 'restart']);
  });

  it('opens the releases page through the shell', async () => {
    const u = new Updates(host());
    await u.openReleasePage();
    expect(calls).toEqual(['page']);
  });

  it('when the shell cannot say, the update is offered as usual', async () => {
    next = update();
    consent = new Error('no such command');
    const u = new Updates(host());
    await u.check(true);
    expect(u.consent).toBe('confirm');
    await u.install();
    expect(calls).toEqual(['download', 'save', 'install', 'restart']);
  });

  it('a quiet check on start says nothing when there is no update; a manual one does', async () => {
    next = null;
    const h = host();
    const u = new Updates(h);
    await u.check(true);
    expect(h.notes).toEqual([]);
    await u.check(false);
    expect(h.notes[0]).toContain('остання версія (0.1.0)');
  });
});
