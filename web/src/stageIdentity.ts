/* stageIdentity.ts — storage shim for the phone's identity keys
 * (uq-stage-name/-color/-avatar/-avatar-url/-pid/-key/-micmode).
 *
 * A host shell can isolate the phone from the player's real saved identity —
 * the demo room does this so a demo neither inherits the stored profile
 * (name, selfie photo) nor writes back over it. While isolated, reads see
 * nothing and writes are dropped; anything the player changes inside the
 * demo lives in React state only and disappears on exit.
 */
let isolated = false;

export function setStageIdentityIsolation(on: boolean): void {
  isolated = on;
}

export function stageIdIsolated(): boolean {
  return isolated;
}

export function stageIdGet(key: string): string | null {
  return isolated ? null : localStorage.getItem(key);
}

/** getItem-or-fallback matching `getItem(k) || fallback()` semantics;
 *  returns '' while isolated. */
export function stageIdOr(key: string, fallback: () => string): string {
  if (isolated) return '';
  return localStorage.getItem(key) || fallback();
}

export function stageIdSet(key: string, value: string): void {
  if (!isolated) localStorage.setItem(key, value);
}

export function stageIdDel(key: string): void {
  if (!isolated) localStorage.removeItem(key);
}
