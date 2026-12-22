// The keyboard as the person's system names it: Cmd (⌘) on a Mac, Ctrl elsewhere. The shortcuts
// themselves accept both (App.svelte checks ctrlKey || metaKey); only the words change.

const ua = typeof navigator !== 'undefined' ? `${navigator.platform} ${navigator.userAgent}` : '';
export const isMac = /Mac|iPhone|iPad/.test(ua);
export const isWindows = /Win/.test(ua);

/** «Ctrl+S» becomes «⌘S» on a Mac; other text is left alone. */
export function keys(text: string, mac = isMac): string {
  if (!mac) return text;
  return text.replace(/Ctrl\+Shift\+/g, '⇧⌘').replace(/Ctrl\+/g, '⌘').replace(/\bCtrl\b/g, '⌘');
}

/** The letter of a shortcut by the key's place where the keyboard types no Latin letter: Ctrl+Z
 *  works on a Ukrainian, Greek or Arabic layout too. A Latin layout keeps its own letters (Z and Y
 *  change places on a German one). */
export function shortcutKey(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  const k = e.key.toLowerCase();
  if (/^[a-z]$/.test(k)) return k;
  return /^Key([A-Z])$/.exec(e.code ?? '')?.[1].toLowerCase() ?? k;
}
