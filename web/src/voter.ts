const KEY_ID = 'usdx-voter-id';
const KEY_NAME = 'usdx-voter-name';

function randomId(): string {
  // crypto.randomUUID requires a secure context (https/localhost) —
  // plain http:// on a LAN IP doesn't have it, so fall back.
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function voterId(): string {
  let id = localStorage.getItem(KEY_ID);
  if (!id) {
    id = randomId();
    localStorage.setItem(KEY_ID, id);
  }
  return id;
}

export function voterName(): string {
  return localStorage.getItem(KEY_NAME) ?? '';
}

export function setVoterName(name: string) {
  localStorage.setItem(KEY_NAME, name);
}

const KEY_PLAYER = 'usdx-player-id';

/** Active player profile id (server-side player), or null for a guest. */
export function playerId(): string | null {
  return localStorage.getItem(KEY_PLAYER);
}

export function setPlayerId(id: string | null) {
  if (id) localStorage.setItem(KEY_PLAYER, id);
  else localStorage.removeItem(KEY_PLAYER);
  window.dispatchEvent(new CustomEvent('uq-player-changed'));
}

/** Ensure the guest has a display name; prompt once if empty. */
export async function ensureName(): Promise<string> {
  let name = voterName();
  if (!name) {
    let asked: string | null = null;
    try { asked = window.prompt('Your name (shown on votes/queue):', ''); } catch { /* prompt unsupported — stay Guest */ }
    name = (asked ?? '').trim() || 'Guest';
    setVoterName(name);
  }
  return name;
}
