import type { SessionPlayerStats, StageAward } from '../types.js';

/** Build the end-of-night Party Awards list from accumulated session stats. */
export function buildAwards(list: SessionPlayerStats[]): StageAward[] {
  const awards: StageAward[] = [];
  if (list.length === 0) return awards;

  const pick = (fn: (s: SessionPlayerStats) => number) =>
    [...list].sort((a, b) => fn(b) - fn(a))[0];

  // 1. Pitch Perfectionist (highest single-song accuracy)
  const accW = pick(s => s.bestAccuracy);
  awards.push({
    id: 'pitch-perfectionist',
    icon: '🎯',
    title: 'Pitch Perfectionist',
    subtitle: 'Laser-guided vocal cords',
    winnerName: accW.name,
    winnerColor: accW.color,
    winnerAvatar: accW.avatar,
    winnerAvatarUrl: accW.avatarUrl,
    winnerAvatarFrame: accW.avatarFrame,
    statLabel: `${Math.round(accW.bestAccuracy)}% peak accuracy`,
  });

  // 2. Golden Note Magnet (most golden bonus pts)
  const goldW = pick(s => s.totalGoldenScore);
  if (goldW.totalGoldenScore > 0) {
    awards.push({
      id: 'golden-magnet',
      icon: '✨',
      title: 'Golden Note Magnet',
      subtitle: 'Pure 24-karat showstopper',
      winnerName: goldW.name,
      winnerColor: goldW.color,
      winnerAvatar: goldW.avatar,
      winnerAvatarUrl: goldW.avatarUrl,
      winnerAvatarFrame: goldW.avatarFrame,
      statLabel: `${goldW.totalGoldenScore.toLocaleString()} golden pts`,
    });
  }

  // 3. Longest Streak
  const strW = pick(s => s.bestStreak);
  if (strW.bestStreak >= 2) {
    awards.push({
      id: 'longest-streak',
      icon: '🔥',
      title: 'Longest Streak',
      subtitle: 'Unstoppable momentum',
      winnerName: strW.name,
      winnerColor: strW.color,
      winnerAvatar: strW.avatar,
      winnerAvatarUrl: strW.avatarUrl,
      winnerAvatarFrame: strW.avatarFrame,
      statLabel: `${strW.bestStreak} lines in a row`,
    });
  }

  // 4. Crowd Favourite (most audience reactions received)
  const crowdW = pick(s => s.reactionsReceived);
  if (crowdW.reactionsReceived > 0) {
    awards.push({
      id: 'crowd-favourite',
      icon: '💖',
      title: 'Crowd Favourite',
      subtitle: 'The room went wild for them',
      winnerName: crowdW.name,
      winnerColor: crowdW.color,
      winnerAvatar: crowdW.avatar,
      winnerAvatarUrl: crowdW.avatarUrl,
      winnerAvatarFrame: crowdW.avatarFrame,
      statLabel: `${crowdW.reactionsReceived} live cheers`,
    });
  }

  // 5. Most Dramatic Comeback (biggest positive jump from first song to best/last song)
  const multiSong = list.filter(s => s.songsSung >= 2 && s.firstScore !== null);
  if (multiSong.length > 0) {
    const cbW = [...multiSong].sort((a, b) => (b.bestScore - (b.firstScore ?? 0)) - (a.bestScore - (a.firstScore ?? 0)))[0];
    const gain = cbW.bestScore - (cbW.firstScore ?? 0);
    if (gain > 0) {
      awards.push({
        id: 'comeback',
        icon: '🚀',
        title: 'Most Dramatic Comeback',
        subtitle: 'Warmed up and stole the show',
        winnerName: cbW.name,
        winnerColor: cbW.color,
        winnerAvatar: cbW.avatar,
        winnerAvatarUrl: cbW.avatarUrl,
        winnerAvatarFrame: cbW.avatarFrame,
        statLabel: `+${gain.toLocaleString()} pts surge`,
      });
    }
  }

  // 6. Party MVP (highest total score across the night)
  const mvp = pick(s => s.totalScore);
  awards.push({
    id: 'party-mvp',
    icon: '👑',
    title: 'Party MVP',
    subtitle: 'Undisputed ruler of the microphone',
    winnerName: mvp.name,
    winnerColor: mvp.color,
    winnerAvatar: mvp.avatar,
    winnerAvatarUrl: mvp.avatarUrl,
    winnerAvatarFrame: mvp.avatarFrame,
    statLabel: `${mvp.totalScore.toLocaleString()} pts across ${mvp.songsSung} ${mvp.songsSung === 1 ? 'song' : 'songs'}`,
  });

  return awards;
}
