// What the desktop shell provides (files, the data folder, XLSX, writing and opening a PDF), with a
// browser fallback, so the same UI is also the web build: the data folder becomes localStorage,
// projects open through a file upload and save as a download, PDFs download or open in a tab.

import { type Lang, systemLang } from '../i18n/languages';
import { texts, tr } from './i18n.svelte';
import { invoke } from '@tauri-apps/api/core';
import { ask as askDialog, open, save } from '@tauri-apps/plugin-dialog';

export const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export interface AskOptions {
  title?: string;
  /** The «yes» button; «Так» by default. */
  okLabel?: string;
  /** The «no» button; «Скасувати» by default. */
  cancelLabel?: string;
}

/** The language a new installation starts in (languages.systemLang). */
export function systemLanguage(): Lang {
  return systemLang(navigator.languages ?? [], Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** Names the window in the chosen language, in the title bar and on the taskbar. */
export function nameWindow(title: string): void {
  if (typeof document !== 'undefined') document.title = title;
  if (inTauri) void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title)).catch(() => {});
}

/** A yes/no question. In the desktop app `window.confirm` is the dialog plugin's async stand-in
 *  (it returns a Promise, which is always truthy), so every question goes through here and is
 *  awaited. The web build has the browser's own, which cannot rename its buttons. */
export async function ask(message: string, options: AskOptions = {}): Promise<boolean> {
  if (inTauri) {
    return askDialog(message, {
      title: options.title ?? tr`«Розкрій»`,
      kind: 'warning',
      okLabel: options.okLabel ?? tr`Так`,
      cancelLabel: options.cancelLabel ?? tr`Скасувати`,
    });
  }
  return window.confirm(message);
}

/** Runs `flush` before the app goes away: the desktop window's close, the web page's unload. A
 *  flush that fails or hangs never keeps the window open. */
export async function onAppClose(flush: () => Promise<void>, timeoutMs = 4000): Promise<void> {
  const bounded = () =>
    Promise.race([flush().catch(() => {}), new Promise<void>((r) => setTimeout(r, timeoutMs))]);
  if (inTauri) {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    const w = getCurrentWindow();
    // A close listener stops the shell's own close; the plugin then destroys the window itself,
    // which needs `core:window:allow-destroy`. Without that permission the listener is dropped
    // after the flush, so the next click on × closes the window the usual way.
    const unlisten = await w.onCloseRequested(async (e) => {
      e.preventDefault();
      await bounded();
      unlisten();
      try {
        await w.destroy();
      } catch {
        // the capability lacks core:window:allow-destroy
      }
    });
    return;
  }
  // localStorage writes are synchronous: the flush has written before the page is gone.
  window.addEventListener('pagehide', () => void bounded());
}

export interface XlsxColumn {
  header: string;
  width?: number;
  format?: string;
}

export interface XlsxSheet {
  name: string;
  columns: XlsxColumn[];
  rows: (string | number | boolean | null)[][];
}

export interface XlsxBook {
  sheets: XlsxSheet[];
}

const PROJECT_FILTER = texts(() => ({ name: tr`Завдання «Розкрою»`, extensions: ['wwcut'] }));

export async function loadData(name: string): Promise<string | null> {
  if (inTauri) return invoke<string | null>('load_data', { name });
  return localStorage.getItem(`rozkriy:${name}`);
}

export async function saveData(name: string, contents: string): Promise<void> {
  if (inTauri) return invoke('save_data', { name, contents });
  localStorage.setItem(`rozkriy:${name}`, contents);
}

/** Moves a data file that cannot be read aside (`<name>.bad-<secs>`) and returns its new name;
 *  null when there was nothing to move or on the web, where storage has no such file. */
export async function backupData(name: string): Promise<string | null> {
  if (inTauri) return invoke<string | null>('backup_data', { name });
  return null;
}

/** Asks for a project file to open; null when cancelled. */
export async function pickProjectToOpen(title: string): Promise<{ path: string; text: string } | null> {
  if (inTauri) {
    const path = await open({ title, multiple: false, directory: false, filters: [PROJECT_FILTER] });
    if (typeof path !== 'string') return null;
    return { path, text: await invoke<string>('read_text', { path }) };
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.wwcut,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      try {
        resolve(f ? { path: f.name, text: await f.text() } : null);
      } catch (e) {
        reject(e);
      }
    };
    // Closing the picker without a file (browsers since 2023).
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

function download(name: string, data: BlobPart, type: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function pickSavePath(title: string, defaultName: string, filter: { name: string; extensions: string[] }): Promise<string | null> {
  if (!inTauri) return defaultName;
  const path = (await save({ title, defaultPath: defaultName, filters: [filter] })) ?? null;
  // Some save dialogs (GTK) keep a name typed without the extension; the shell writes only the
  // kinds of file it knows by their extension.
  if (path && !filter.extensions.some((x) => path.toLowerCase().endsWith(`.${x}`))) return `${path}.${filter.extensions[0]}`;
  return path;
}

export async function writeProject(path: string, text: string): Promise<void> {
  if (inTauri) return invoke('write_text', { path, contents: text });
  download(path.split(/[\\/]/).pop() || 'project.wwcut', text, 'application/json');
}

export const projectFilter = PROJECT_FILTER;
export const pdfFilter = { name: 'PDF', extensions: ['pdf'] };
export const xlsxFilter = { name: 'Excel', extensions: ['xlsx'] };

export async function exportXlsx(path: string, book: XlsxBook): Promise<void> {
  // The XLSX writer is in the desktop shell (rust_xlsxwriter); the web build hides the button.
  if (!inTauri) throw new Error(tr`Excel є лише в програмі для комп’ютера`);
  return invoke('export_xlsx', { path, book });
}

/** Saves a PDF the app made. In the browser build it downloads. */
export async function savePdf(path: string, bytes: Uint8Array): Promise<void> {
  if (inTauri) return invoke('write_binary', bytes, { headers: { path: encodeURIComponent(path) } });
  download(path.split(/[\\/]/).pop() || 'rozkriy.pdf', bytes as BlobPart, 'application/pdf');
}

/** «Друк»: the same PDF opened in the system's PDF viewer, which prints it (the same pages on
 *  Windows, macOS and Linux). In the browser build it opens in a new tab with the browser's viewer. */
export async function printPdf(name: string, bytes: Uint8Array): Promise<void> {
  if (inTauri) {
    const path = await invoke<string>('print_file_path', { name });
    await invoke('write_binary', bytes, { headers: { path: encodeURIComponent(path) } });
    await invoke('open_file', { path });
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  if (!window.open(url, '_blank')) download(name, bytes as BlobPart, 'application/pdf');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
