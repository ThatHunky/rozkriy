// Self-update (SPEC 9): the app asks the releases repository for a newer signed version on start and
// on «Перевірити оновлення». It never installs without asking, never while the engine works, and
// saves the open job first: the update ends this process, and the next start restores the session.
// On Windows an update installs the way the running copy was installed. For this account only: Windows
// asks nothing. For every account: it needs an administrator, whose account answers UAC's «Так»; a
// standard account can still start the install, and Windows then asks for an administrator's password
// (UAC's credentials prompt). The dialog says so before it starts, because the app closes as the
// installer starts whether or not the password is given. On start, an account that needs the password
// is shown each version once (whatever it then pressed: an install without the password closes the app
// all the same); a manual check always shows it.

import { tr } from './i18n.svelte';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { inTauri } from './host';
import { isWindows } from './platform';

export interface UpdateInfo {
  version: string;
  current: string;
  date: string | null;
  notes: string;
}

/** The releases page, opened from the dialog by the shell (`open_release_page` in src-tauri/src/lib.rs,
 *  which holds the same address and opens nothing else). */
export const RELEASES_PAGE = 'https://github.com/woodway-expert/woodway-cutting-releases/releases/latest';

/** The version the check on start last showed a standard account: it is not shown on start again.
 *  Not under host.ts's `rozkriy:<name>` keys, which are the web build's data files. */
const SHOWN_KEY = 'rozkriy.update.shown';

function shownVersion(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(SHOWN_KEY);
  } catch {
    return null;
  }
}

function rememberShown(version: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(SHOWN_KEY, version);
  } catch {
    // Storage unavailable: the version is shown again on the next start.
  }
}

/** What Windows asks before it installs an update (`update_consent` in src-tauri/src/lib.rs): nothing,
 *  UAC's «Так», or an administrator's password. */
export type UpdateConsent = 'none' | 'confirm' | 'password';

export type UpdateStage = 'idle' | 'checking' | 'latest' | 'found' | 'downloading' | 'installing' | 'error';

/** What the app needs from its own state before it may install. */
export interface UpdateHost {
  /** True while the engine works (a calculation or a move check). */
  isBusy(): boolean;
  /** Writes the open job to the autosave file. */
  saveSession(): Promise<void>;
  /** Starts the app again (after an update on macOS and Linux). */
  restart(): Promise<void>;
  notify(text: string, kind?: 'info' | 'warn' | 'error'): void;
}

export class Updates {
  stage = $state<UpdateStage>('idle');
  info = $state<UpdateInfo | null>(null);
  /** Shown as a dialog while true. */
  open = $state(false);
  progress = $state<{ done: number; total: number | null } | null>(null);
  current = $state<string | null>(null);
  /** What Windows will ask before the install, for the dialog to say. Null until the first check. */
  consent = $state<UpdateConsent | null>(null);
  private handle: Update | null = null;

  constructor(private host: UpdateHost) {}

  readonly available = inTauri;

  async version(): Promise<string | null> {
    if (!inTauri) return null;
    this.current ??= await getVersion().catch(() => null);
    return this.current;
  }

  /** `quiet` on start: no message when there is nothing new or the check fails (no network), and a
   *  standard account is shown each version once (Settings still offers it afterwards). */
  async check(quiet: boolean): Promise<void> {
    if (!inTauri || this.stage === 'checking' || this.stage === 'downloading' || this.stage === 'installing') return;
    this.stage = 'checking';
    try {
      const current = await this.version();
      const u = await check({ timeout: 20000 });
      if (!u) {
        this.stage = 'latest';
        if (!quiet) this.host.notify(tr`У вас остання версія${current ? ` (${current})` : ''}.`);
        return;
      }
      this.handle = u;
      // Asked of the shell; when it cannot say, the update is offered as to an administrator, so
      // nobody is kept from one.
      this.consent = await invoke<UpdateConsent>('update_consent').catch(() => 'confirm' as const);
      this.info = { version: u.version, current: u.currentVersion, date: u.date ?? null, notes: (u.body ?? '').trim() };
      this.stage = 'found';
      if (quiet && this.consent === 'password') {
        // Remembered as it is shown, not as it is dismissed: «Оновити» without the administrator's
        // password ends the app before any «Пізніше», and the notice must not come back each start.
        this.open = shownVersion() !== u.version;
        if (this.open) rememberShown(u.version);
      } else {
        this.open = true;
      }
    } catch (e) {
      this.stage = 'error';
      if (!quiet) this.host.notify(tr`Не вдалося перевірити оновлення: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }

  later(): void {
    this.open = false;
  }

  /** The releases page in the system's browser (to download the installer by hand, or to show it to
   *  the administrator). */
  async openReleasePage(): Promise<void> {
    try {
      if (inTauri) await invoke('open_release_page');
      else window.open(RELEASES_PAGE, '_blank', 'noopener');
    } catch (e) {
      this.host.notify(tr`Не вдалося відкрити сторінку: ${e instanceof Error ? e.message : String(e)}. Адреса: ${RELEASES_PAGE}`, 'error');
    }
  }

  /** Downloads and checks the signature first; only then, with the engine idle, saves the open job
   *  and installs. On Windows the app closes as the MSI starts (where Windows then asks for an
   *  administrator's password and does not get it, the update is not installed and the app is opened
   *  again by hand, with the saved job); elsewhere the app restarts. */
  async install(): Promise<void> {
    const u = this.handle;
    if (!u || this.stage === 'downloading' || this.stage === 'installing') return;
    if (this.host.isBusy()) {
      this.host.notify(tr`Зачекайте, поки закінчиться розрахунок, і натисніть «Оновити» ще раз.`);
      return;
    }
    this.stage = 'downloading';
    this.progress = { done: 0, total: null };
    try {
      await u.download((ev) => {
        if (ev.event === 'Started') this.progress = { done: 0, total: ev.data.contentLength ?? null };
        else if (ev.event === 'Progress' && this.progress) this.progress = { ...this.progress, done: this.progress.done + ev.data.chunkLength };
      });
      // The dialog blocks the window while it downloads, but check again: installing ends the process.
      if (this.host.isBusy()) {
        this.stage = 'found';
        this.progress = null;
        this.host.notify(tr`Зачекайте, поки закінчиться розрахунок, і натисніть «Оновити» ще раз.`);
        return;
      }
      this.stage = 'installing';
      await this.host.saveSession();
      await u.install();
      // Windows: the MSI has taken over and closes the app. macOS and Linux: the new version is in
      // place, start it.
      if (!isWindows) await this.host.restart();
    } catch (e) {
      this.stage = 'error';
      this.progress = null;
      this.host.notify(tr`Оновлення не встановлено: ${e instanceof Error ? e.message : String(e)}. Завдання не змінилось.`, 'error');
    }
  }
}
