const KEY_ID = 'usdx-voter-id';
const KEY_NAME = 'usdx-voter-name';

export function voterId(): string {
  let id = localStorage.getItem(KEY_ID);
  if (!id) {
    id = crypto.randomUUID();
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

/** Ensure the guest has a display name; prompt once if empty. */
export async function ensureName(): Promise<string> {
  let name = voterName();
  if (!name) {
    name = (window.prompt('Your name (shown on votes/queue):', '') ?? '').trim() || 'Guest';
    setVoterName(name);
  }
  return name;
}
