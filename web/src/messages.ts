/** Typed message catalogue starter for shared user-facing copy.
 *  Centralises repeated strings across Player, Updater, Offline Mode, and Stage
 *  so future localisation and copy updates live in one place. */

export const MESSAGES = {
  // Player
  'player.singThisNext': 'Sing this next',
  'player.chartQuality': 'Chart quality {score}',
  'player.addedFav': 'Added "{title}" to favourites',
  'player.removedFav': 'Removed "{title}" from favourites',
  'player.copiedSong': 'Copied song info to clipboard',
  'player.playingFrom': 'Playing from {source}',
  'player.output': 'Output',
  'player.vocals': 'Vocals',
  'player.sleep': 'Sleep',
  'player.practice': 'Practice',

  // Updater
  'updater.checking': 'Checking for updates…',
  'updater.upToDate': 'UltraQueue is up to date',
  'updater.available': 'Update available — {tag}',
  'updater.installing': 'Installing {version}…',
  'updater.installed': 'Update installed',
  'updater.restarting': 'UltraQueue is restarting…',
  'updater.refreshingIn': 'Refreshing in {seconds}s',
  'updater.failed': 'Update failed',

  // Offline / Smart downloads
  'offline.storageHigh': 'Offline storage is nearly full ({pct}%)',
  'offline.saved': 'Saved for offline playback',
  'offline.removed': 'Removed offline copy',

  // Stage / Play
  'stage.audienceWaiting': 'You’re in the audience until a seat opens',
  'stage.reconnecting': 'Reconnecting to Stage…',
  'stage.micTooQuiet': 'Your mic is too quiet — move closer',
} as const;

export type MessageKey = keyof typeof MESSAGES;

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const template: string = MESSAGES[key];
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}
