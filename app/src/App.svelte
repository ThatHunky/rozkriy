<script lang="ts">
  import { i18n, tr } from './lib/i18n.svelte';
  import { onMount } from 'svelte';
  import { app } from './lib/app.svelte';
  import { onAppClose } from './lib/host';
  import { shortcutKey } from './lib/platform';
  import Btn from './components/Btn.svelte';
  import LogoMark from './components/LogoMark.svelte';
  import JobScreen from './components/JobScreen.svelte';
  import LayoutScreen from './components/LayoutScreen.svelte';
  import SettingsScreen from './components/SettingsScreen.svelte';
  import MappingDialog from './components/MappingDialog.svelte';
  import AboutTexts from './components/AboutTexts.svelte';
  import SupportDialog from './components/SupportDialog.svelte';
  import UpdateDialog from './components/UpdateDialog.svelte';

  let showBusy = $state(false);
  let busyTimer: ReturnType<typeof setTimeout> | null = null;
  let elapsed = $state(0);

  onMount(() => {
    app.init();
    // Pending autosaves are written before the window closes. A job with unsaved changes is not
    // asked about: the session keeps it and it comes back marked unsaved.
    void onAppClose(() => app.flushSaves());
    const tick = setInterval(() => {
      if (app.busy) elapsed = Math.floor((Date.now() - app.busy.started) / 1000);
    }, 500);
    return () => clearInterval(tick);
  });

  // While the engine works the job screen takes no input (`inert` below): the focused cell is left,
  // so typing cannot reach it, and gets the focus back afterwards. Esc and «Зупинити» still work.
  let focusBeforeBusy: HTMLElement | null = null;
  $effect(() => {
    if (app.busy) {
      const el = document.activeElement;
      if (el instanceof HTMLElement && el !== document.body && el.closest('[data-busy-inert]')) {
        focusBeforeBusy = el;
        el.blur();
      }
    } else if (focusBeforeBusy) {
      if (focusBeforeBusy.isConnected) focusBeforeBusy.focus();
      focusBeforeBusy = null;
    }
  });

  // The overlay waits a moment, so a quick check after a drag does not flash it.
  $effect(() => {
    if (app.busy) {
      busyTimer = setTimeout(() => (showBusy = true), 250);
    } else {
      if (busyTimer) clearTimeout(busyTimer);
      showBusy = false;
      elapsed = 0;
    }
  });

  // Autosave of the session, a second after the last change (a save to the file changes `dirty`,
  // which the session records too). A failure is shown once and retried (App.persist).
  $effect(() => {
    void app.history;
    void app.filePath;
    void app.savedProject;
    if (!app.ready) return;
    app.scheduleSave('session');
  });

  $effect(() => {
    void app.settings;
    if (!app.ready) return;
    app.scheduleSave('settings');
  });

  function inField(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  }

  function onKey(e: KeyboardEvent) {
    const ctrl = e.ctrlKey || e.metaKey;
    // The notice of the first start is modal too, and the update dialog waits for it to close.
    if (app.supportOpen) {
      if (e.key === 'Escape') app.supportOpen = false;
      if (e.key === 'F9' || (ctrl && e.code !== 'KeyC')) e.preventDefault();
      return;
    }
    // So are the licence and the notices; selecting and copying their text still work.
    if (app.reading) {
      if (e.key === 'Escape') app.reading = null;
      if (e.key === 'F9' || (ctrl && e.code !== 'KeyA' && e.code !== 'KeyC')) e.preventDefault();
      return;
    }
    // The update dialog is modal: no shortcut reaches the job behind it.
    if (app.updates.open) {
      if (e.key === 'Escape' && app.updates.stage === 'found') app.updates.later();
      if (e.key === 'F9' || ctrl) e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      if (app.mapping) {
        e.preventDefault();
        app.mapping = null;
        return;
      }
      if (app.busy) {
        e.preventDefault();
        app.stop();
        return;
      }
      if (app.refusal) {
        app.refusal = null;
        return;
      }
      // «Карти розкрою»: lets go of the picked or dragged part.
      if (app.cancelPick?.()) e.preventDefault();
      return;
    }
    // The column dialog of a paste is modal too: nothing behind it runs (its own keys still work).
    if (app.mapping) {
      if (e.key === 'F9' || ctrl) e.preventDefault();
      return;
    }
    // While the engine works only Esc («Зупинити») does anything.
    if (app.busy) {
      if (e.key === 'F9' || e.ctrlKey || e.metaKey) e.preventDefault();
      return;
    }
    if (e.key === 'F9') {
      e.preventDefault();
      app.calculate(e.shiftKey ? 'Thorough' : 'Normal');
      return;
    }
    if (!ctrl) return;
    const k = shortcutKey(e);
    const isUndo = k === 'z' && !e.shiftKey;
    const isRedo = k === 'y' || (k === 'z' && e.shiftKey);
    if (isUndo || isRedo) {
      // Never the browser's own undo: in Chromium it is one stack for the whole page and replays
      // other cells' old text as new edits. Every cell writes the model as it is typed (a wrong
      // number as an empty value plus its draft text), so nothing typed is left uncommitted.
      e.preventDefault();
      // Settings are not in the job's history: inside a settings field the keys do nothing; nor
      // while the column dialog of a paste is open over the table.
      if ((inField(e) && app.screen === 'settings') || app.mapping) return;
      if (isUndo) app.undo();
      else app.redo();
    } else if (k === 's') {
      e.preventDefault();
      app.save(e.shiftKey);
    } else if (k === 'o') {
      e.preventDefault();
      app.open();
    } else if (k === 'p') {
      // Never the web view's own print, which would print the app's screen.
      e.preventDefault();
      if (app.project.result) app.print();
      else app.notify(tr`Спершу розрахуйте розкрій (F9), потім друкуйте карту.`);
    }
  }

  const fileName = $derived(app.filePath ? app.filePath.split(/[\\/]/).pop() : tr`нове завдання`);
</script>

<svelte:window onkeydown={onKey} />

<!-- Built again in a new language: the screens' own tables of texts are made with them. -->
{#key i18n.lang}
<div class="app-shell">
  <header inert={!!app.busy || !!app.mapping || app.supportOpen || !!app.reading}>
    <div class="brand" title={`WoodWay Expert. ${tr`«Розкрій»: розкрій листових матеріалів для пилки`}`}><LogoMark /> {tr`Розкрій`}</div>
    <nav class="tabs" aria-label={tr`Екрани`}>
      <button class:active={app.screen === 'job'} onclick={() => (app.screen = 'job')} title={tr`Матеріали, листи і деталі завдання`}>{tr`Завдання`}</button>
      <button
        class:active={app.screen === 'layout'}
        onclick={() => (app.screen = 'layout')}
        disabled={!app.project.result}
        title={app.project.result ? tr`Карти розкрою листів після розрахунку: що й де різати` : tr`Спершу розрахуйте завдання (F9)`}>{tr`Карти розкрою`}</button>
      <button class:active={app.screen === 'settings'} onclick={() => (app.screen = 'settings')} title={tr`Матеріали, кромки, типові значення, назва фірми`}>{tr`Налаштування`}</button>
    </nav>
    <div class="file">
      <Btn variant="quiet" title={tr`Почати нове порожнє завдання`} onclick={() => app.newProject()}>{tr`Нове`}</Btn>
      <Btn variant="quiet" title={tr`Відкрити збережене завдання з файлу .wwcut (Ctrl+O): замінює поточне`} onclick={() => app.open()}>{tr`Відкрити`}</Btn>
      <Btn variant="quiet" title={tr`Додати деталі й листи з іншого збереженого завдання (файл .wwcut) у кінець поточного`} onclick={() => app.append()}>{tr`Додати з файлу…`}</Btn>
      <Btn variant="quiet" title={tr`Зберегти завдання у файл .wwcut (Ctrl+S)`} onclick={() => app.save()}>{tr`Зберегти`}</Btn>
      <Btn variant="quiet" title={tr`Зберегти завдання в новий файл, під іншою назвою (Ctrl+Shift+S)`} onclick={() => app.save(true)}>{tr`Зберегти як`}</Btn>
      <span class="sep"></span>
      <Btn
        variant="quiet"
        title={app.undoLabel ? tr`Скасувати: ${app.undoLabel} (Ctrl+Z)` : tr`Нічого скасовувати`}
        disabled={!app.canUndo}
        onclick={() => app.undo()}><span class="turn">↶</span><span class="wide">{tr`Крок назад`}</span></Btn>
      <Btn
        variant="quiet"
        title={app.redoLabel ? tr`Повернути: ${app.redoLabel} (Ctrl+Y)` : tr`Нічого повертати`}
        disabled={!app.canRedo}
        onclick={() => app.redo()}><span class="turn">↷</span></Btn>
    </div>
    <!-- The unsaved mark stands outside the name, which is cut with «…»: it shows however long the
         name is. -->
    <div class="doc">
      <span class="docname" title={app.filePath ?? tr`Завдання ще не збережено у файл; поточний сеанс зберігається автоматично`}>{fileName}</span>
      {#if app.dirty}<span class="dirty" title={tr`Є незбережені зміни`}>•</span>{/if}
    </div>
  </header>

  <!-- Behind the column dialog of a paste nothing takes the keyboard or the mouse (Delete would
       remove the selected rows, typing would edit a cell). -->
  <main inert={!!app.mapping || app.supportOpen || !!app.reading}>
    {#if !app.ready}
      <p class="muted loading">{tr`Завантаження…`}</p>
    {:else if app.screen === 'job'}
      <div class="screen" data-busy-inert inert={!!app.busy}><JobScreen /></div>
    {:else if app.screen === 'layout' && app.project.result}
      <LayoutScreen />
    {:else if app.screen === 'settings'}
      <div class="screen" data-busy-inert inert={!!app.busy}><SettingsScreen /></div>
    {:else}
      <div class="screen" data-busy-inert inert={!!app.busy}><JobScreen /></div>
    {/if}
  </main>

  {#if app.toast}
    <!-- A click anywhere on the message closes it; an error one stays until then (app.notify). -->
    <div class="toast {app.toast.kind}" role="status">
      <button
        class="body"
        title={app.toast.kind !== 'info' ? tr`Повідомлення лишається, доки ви його не закриєте: клацніть, щоб закрити` : tr`Повідомлення зникне саме; клацніть, щоб закрити зараз`}
        onclick={() => app.closeToast()}>{app.toast.text}</button>
      <button class="x" title={tr`Закрити повідомлення`} onclick={() => app.closeToast()}>×</button>
    </div>
  {/if}

  {#if app.refusal}
    <div class="refusal" role="alert" data-testid="refusal">
      <div class="refusal-box">
        <h3>{tr`Переміщення не виконано`}</h3>
        <p>{app.refusal}</p>
        <Btn variant="primary" title={tr`Закрити повідомлення (Esc)`} onclick={() => (app.refusal = null)}>{tr`Зрозуміло`}</Btn>
      </div>
    </div>
  {/if}

  {#if showBusy && app.busy}
    <div class="busy" role="progressbar" aria-label={app.busy.label}>
      <div class="busy-box">
        <div class="spinner" aria-hidden="true"></div>
        <div>
          <div class="busy-label">{app.busy.label}</div>
          <div class="muted" title={tr`Скільки секунд це вже триває`}>{tr`${elapsed} с`}</div>
        </div>
        {#if !app.busy.fixed}
          <Btn title={tr`Зупинити розрахунок (Esc). Завдання не зміниться.`} onclick={() => app.stop()}>{tr`Зупинити`} <span class="kbd">Esc</span></Btn>
        {/if}
      </div>
    </div>
  {/if}

  {#if app.mapping}
    <MappingDialog />
  {/if}

  <SupportDialog />
  <AboutTexts />
  <UpdateDialog />
</div>
{/key}


<style>
  .app-shell {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  header {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 6px 14px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
    font-weight: 700;
    font-size: 16px;
    color: var(--accent);
    letter-spacing: 0.02em;
  }

  .tabs {
    display: flex;
    gap: 2px;
  }

  .tabs button {
    border: none;
    background: transparent;
    padding: 7px 14px;
    border-radius: var(--radius);
    font-weight: 500;
  }

  .tabs button.active {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .tabs button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .file {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-inline-start: auto;
  }

  .turn {
    font-size: 17px;
    line-height: 1;
  }

  /* The word beside the arrow, where the header has room for it. */
  .wide {
    display: none;
  }

  @media (min-width: 1300px) {
    .wide {
      display: inline;
    }
  }

  .sep {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 6px;
  }

  .doc {
    display: flex;
    align-items: baseline;
    gap: 4px;
    min-width: 0;
    max-width: 280px;
    color: var(--muted);
  }

  .docname {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dirty {
    flex: none;
    color: var(--accent);
    font-size: 18px;
    line-height: 1;
    font-weight: 700;
  }

  main {
    flex: 1;
    min-height: 0;
    overflow: auto;
    /* Room for the scrollbar always: «За шириною» sizes the drawings from the width, and a
       scrollbar coming and going would resize them in a loop. */
    scrollbar-gutter: stable;
  }

  @supports not (scrollbar-gutter: stable) {
    main {
      overflow-y: scroll;
    }
  }

  .loading {
    padding: 40px;
  }

  /* Only carries inert: no box of its own, so the screen lays out as before. */
  .screen {
    display: contents;
  }

  .toast {
    position: fixed;
    bottom: 16px;
    left: 50%;
    transform: translateX(-50%);
    max-width: 760px;
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 10px 14px;
    border-radius: var(--radius);
    background: #2c2a27;
    color: #fff;
    box-shadow: 0 4px 18px rgb(0 0 0 / 0.18);
    z-index: 50;
  }

  .toast.error {
    background: var(--error);
  }

  .toast.warn {
    background: var(--warn);
  }

  .toast .x,
  .toast .body {
    border: none;
    background: transparent;
    color: inherit;
    padding: 0;
  }

  .toast .body {
    text-align: start;
    line-height: 1.4;
  }

  .toast .x {
    font-size: 18px;
    line-height: 1;
  }

  /* On the dark, amber and red messages the accent ring would not show. */
  .toast button:focus-visible {
    outline-color: #fff;
  }

  .busy,
  .refusal {
    position: fixed;
    inset: 0;
    background: rgb(36 34 31 / 0.18);
    display: grid;
    place-items: center;
    z-index: 40;
  }

  .busy-box,
  .refusal-box {
    background: var(--panel);
    border-radius: 8px;
    padding: 18px 22px;
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.2);
  }

  .busy-box {
    display: flex;
    align-items: center;
    gap: 16px;
  }

  .busy-label {
    font-weight: 600;
  }

  .refusal-box {
    max-width: 460px;
    border-top: 4px solid var(--warn);
  }

  .refusal-box p {
    margin: 0 0 14px;
    line-height: 1.45;
  }

  .spinner {
    width: 26px;
    height: 26px;
    border: 3px solid var(--accent-soft);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.9s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
