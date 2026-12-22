// The UI's one door to the engine (SPEC 6.1): always the WebAssembly build. In the app it runs in
// a Web Worker, so a long calculation never freezes the window; «Зупинити» (Esc) terminates the
// worker and starts a fresh one. Tests drive the same interface over the WASM module directly.

import { number } from './format';
import { texts, tr } from './i18n.svelte';
import type {
  ECutTree,
  EDropped,
  EInputError,
  EJob,
  ELayout,
  ELayoutError,
  EPattern,
  EPlaceError,
  EPlacement,
  EResult,
  ESolution,
  EUnplaced,
  EViolation,
} from './engine-types';

export type EngineFn = 'solve' | 'rebuild_layout' | 'place_near' | 'validate' | 'summarize';

/** Sends one JSON request to a binding and resolves with its JSON answer. */
export type Transport = (fn: EngineFn, request: string) => Promise<string>;

export class EngineStopped extends Error {
  constructor() {
    super(tr`Розрахунок зупинено`);
  }
}

/** The engine panicked or was given a request it could not read: a bug, not a user error. */
export class EngineFault extends Error {}

/** The independent validator refused what the engine produced (a solution, or a solution edited
 *  by hand): it is not used. A bug, not a user error; `violations` says what broke (in English,
 *  for the developer). */
export class EngineInvalid extends EngineFault {
  readonly violations: EViolation[];
  constructor(violations: EViolation[]) {
    super(tr`Розкрій не пройшов перевірки, тому його не використано. Це помилка програми: повідомте розробникам.`);
    this.violations = violations;
  }
}

export interface PlaceRequest {
  job: EJob;
  stock: string;
  placements: EPlacement[];
  part: string;
  rotated: boolean | null;
  drop: [number, number];
  /** The sheet's tree before the edit, when `placements` are that sheet's (or all but the part
   *  being moved): the engine keeps its cuts where they still hold instead of searching anew. */
  tree?: ECutTree;
}

export interface Engine {
  solve(job: EJob): Promise<ESolution>;
  /** `tree`: the sheet's tree before the edit, as in `PlaceRequest`. */
  rebuild(job: EJob, stock: string, placements: EPlacement[], tree?: ECutTree): Promise<EResult<ELayout, ELayoutError>>;
  place(req: PlaceRequest): Promise<EResult<EDropped, EPlaceError>>;
  summarize(job: EJob, patterns: EPattern[], unplaced: EUnplaced[]): Promise<ESolution>;
  validate(job: EJob, solution: ESolution): Promise<EViolation[]>;
}

/** Which value the engine found too large (engine LengthTooLarge `field`), in the tables' words. */
const LENGTH_FIELD = texts<Record<string, string>>(() => ({
  'material.kerf': tr`пропил матеріалу`,
  'stock.width': tr`довжина листа`,
  'stock.height': tr`ширина листа`,
  'stock.trim': tr`обрізка листа`,
  'part.width': tr`розмір деталі`,
  'part.height': tr`розмір деталі`,
  'options.min_strip': tr`мінімальна смуга`,
}));

/** The engine's refusal of the job as a whole, for the person: the app's own checks (MAX_MM, unique
 *  ids) keep these out, so one reaching the engine came from an older or edited file. */
export function inputErrorText(e: EInputError): string {
  if ('LengthTooLarge' in e) {
    const what = LENGTH_FIELD[e.LengthTooLarge.field] ?? tr`один із розмірів`;
    return tr`Завдання не розраховано: ${what} — понад кілометр (${number(e.LengthTooLarge.value / 10, 1)} мм). Виправте це значення і розрахуйте знову.`;
  }
  return tr`Дані завдання суперечливі: ${JSON.stringify(e)}`;
}

function faultOf(error: unknown): EngineFault | null {
  if (error && typeof error === 'object') {
    const e = error as Record<string, unknown>;
    if ('BadRequest' in e) return new EngineFault(tr`Неправильний запит до розрахунку: ${String(e.BadRequest)}`);
    if ('Panic' in e) return new EngineFault(tr`Помилка розрахунку: ${String(e.Panic)}`);
    if ('Input' in e) return new EngineFault(inputErrorText(e.Input as EInputError));
    if ('Invalid' in e && Array.isArray(e.Invalid)) return new EngineInvalid(e.Invalid as EViolation[]);
  }
  return null;
}

export function makeEngine(transport: Transport): Engine {
  async function call<T, E>(fn: EngineFn, req: unknown): Promise<EResult<T, E>> {
    const out = JSON.parse(await transport(fn, JSON.stringify(req))) as EResult<T, E>;
    if ('error' in out) {
      const fault = faultOf(out.error);
      if (fault) throw fault;
    }
    return out;
  }
  async function okOf<T>(fn: EngineFn, req: unknown): Promise<T> {
    const out = await call<T, unknown>(fn, req);
    if ('error' in out) throw new EngineFault(JSON.stringify(out.error));
    return out.ok;
  }
  return {
    solve: (job) => okOf<ESolution>('solve', { job }),
    rebuild: (job, stock, placements, tree) =>
      call<ELayout, ELayoutError>('rebuild_layout', tree ? { job, stock, placements, tree } : { job, stock, placements }),
    place: (req) => call<EDropped, EPlaceError>('place_near', req),
    summarize: (job, patterns, unplaced) => okOf<ESolution>('summarize', { job, patterns, unplaced }),
    validate: (job, solution) => okOf<EViolation[]>('validate', { job, solution }),
  };
}

interface Pending {
  resolve: (s: string) => void;
  reject: (e: unknown) => void;
}

/** The worker side of the transport, restartable. */
export class WorkerTransport {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private next = 1;

  private spawn(): Worker {
    const w = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ id: number; out: string; panic?: boolean }>) => {
      const p = this.pending.get(e.data.id);
      this.pending.delete(e.data.id);
      // A panic leaves the WASM instance unusable: the next call gets a fresh worker. Calls still
      // waiting on this one would never be answered: they fail now instead of hanging.
      if (e.data.panic) {
        this.kill();
        const err = new EngineFault(tr`Помилка розрахунку: рушій зупинився, спробуйте ще раз.`);
        for (const q of this.pending.values()) q.reject(err);
        this.pending.clear();
      }
      p?.resolve(e.data.out);
    };
    w.onerror = (e) => {
      const err = new EngineFault(tr`Помилка розрахунку: ${e.message}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.kill();
    };
    return w;
  }

  private kill(): void {
    this.worker?.terminate();
    this.worker = null;
  }

  readonly send: Transport = (fn, request) =>
    new Promise<string>((resolve, reject) => {
      this.worker ??= this.spawn();
      const id = this.next++;
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, fn, request });
    });

  /** Stops whatever runs now; every pending call rejects with EngineStopped. */
  stop(): void {
    this.kill();
    const err = new EngineStopped();
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  get busy(): boolean {
    return this.pending.size > 0;
  }
}
