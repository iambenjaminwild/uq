/* tslint:disable */
/* eslint-disable */

export function buzzerPoints(elapsed_ms: number, clip_ms: number, max: number, floor: number): bigint;

export function chartPoints(elapsed_ms: number): bigint;

export function clearLibraryIndex(): void;

export function evalCollection(col: any, ctx: any): any;

export function evalIndexed(col: any): any;

export function loadLibraryIndex(ctx: any): number;

export function matchArtist(guess: string, artist: string): boolean;

export function matchRule(song: any, ctx: any, rule: any): boolean;

export function matchTitle(guess: string, title: string): boolean;

export function normGuess(s: string): string;

export function normText(s: string): string;

export function parseUlt(txt: string, duration_s?: number | null): any;

export function removeLibrarySong(id: string): boolean;

export function scoreAnswer(song_guess: string, artist_guess: string, title: string, artist: string): any;

export function singPoints(accuracy_pct: number, max: number): bigint;

export function upsertLibrarySong(song: any, plays: number, last_sung_at: number, best_score: number, now?: number | null): number;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly buzzerPoints: (a: number, b: number, c: number, d: number) => bigint;
    readonly chartPoints: (a: number) => bigint;
    readonly clearLibraryIndex: () => void;
    readonly evalCollection: (a: number, b: any, c: any) => void;
    readonly evalIndexed: (a: number, b: any) => void;
    readonly loadLibraryIndex: (a: number, b: any) => void;
    readonly matchArtist: (a: number, b: number, c: number, d: number) => number;
    readonly matchRule: (a: number, b: any, c: any, d: any) => void;
    readonly matchTitle: (a: number, b: number, c: number, d: number) => number;
    readonly normGuess: (a: number, b: number, c: number) => void;
    readonly normText: (a: number, b: number, c: number) => void;
    readonly parseUlt: (a: number, b: number, c: number, d: number) => any;
    readonly removeLibrarySong: (a: number, b: number, c: number) => void;
    readonly scoreAnswer: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => any;
    readonly singPoints: (a: number, b: number) => bigint;
    readonly upsertLibrarySong: (a: number, b: any, c: number, d: number, e: number, f: number, g: number) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export4: (a: number) => void;
    readonly __wbindgen_export5: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export6: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
