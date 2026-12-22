// The developer's name and links, the source code and the donation notice (SPEC 6.6). The notice is
// shown once, on the first start on an account; all of it is always in Settings.

import { invoke } from '@tauri-apps/api/core';
import { inTauri } from './host';

/** The pages the notice and Settings open. The shell holds the same addresses (`open_support_page` in
 *  src-tauri/src/lib.rs) and is asked for a page by its name, never by an address. */
export const SUPPORT_PAGES = {
  site: 'https://dobrovolskyi.com.ua',
  jar: 'https://send.monobank.ua/jar/3KMKUPJ4TP',
  code: 'https://github.com/ThatHunky/rozkriy',
} as const;
export type SupportPage = keyof typeof SUPPORT_PAGES;

/** The program's developer: the name as Ukrainian writes it, and as every other language does. */
export const AUTHOR = { uk: 'Всеволод Добровольський', other: 'Vsevolod Dobrovolskyi' } as const;

/** The card number of the monobank jar, as it is shown. */
export const JAR_CARD = '4874 1000 3199 9561';

export async function openSupportPage(page: SupportPage): Promise<void> {
  if (inTauri) await invoke('open_support_page', { page });
  else window.open(SUPPORT_PAGES[page], '_blank', 'noopener');
}

/** Not under host.ts's `rozkriy:<name>` keys, which are the web build's data files. */
const SHOWN_KEY = 'rozkriy.support.shown';

/** Whether the notice is still to be shown. It is remembered at once, so it never comes back; where
 *  that cannot be remembered it is not shown at all, rather than on every start. */
export function supportNoticeDue(): boolean {
  try {
    if (typeof localStorage === 'undefined' || localStorage.getItem(SHOWN_KEY) !== null) return false;
    localStorage.setItem(SHOWN_KEY, new Date().toISOString());
    return localStorage.getItem(SHOWN_KEY) !== null;
  } catch {
    return false;
  }
}
