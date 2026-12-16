/** UQ LIVE! cast — selectable show characters. Each video loops as an idle
 *  animation; the poster JPG doubles as the player's podium avatar. */

export interface UqCharacter {
  id: string;
  name: string;
  species: string;
  title: string;
  personality: string;
  role: string;
  emoji: string;
  accent: string;
  video: string;
  poster: string;
  /** Tony's spoken intro when the character is highlighted */
  intro: string;
  /** Tony's line when a player locks the character in */
  confirm: string;
}

const dir = '/stage/characters';

export const UQ_CHARACTERS: UqCharacter[] = [
  {
    id: 'tony', name: 'Tony', species: 'the Lion', title: 'The Show Host',
    personality: 'Confident, funny, charismatic.',
    role: 'Main presenter and personality of UQ LIVE!',
    emoji: '🦁', accent: '#f59e0b',
    video: `${dir}/tony.mp4`, poster: `${dir}/tony.jpg`,
    intro: "That's me — Tony Treble! Pick me and I'll host AND play. Multitasking!",
    confirm: 'Great taste — the mane man himself takes the stage!',
  },
  {
    id: 'kiki', name: 'Kiki', species: 'the Koala', title: 'Game Mixer',
    personality: 'Playful, relaxed, mischievous.',
    role: 'Introduces mini-games and game challenges.',
    emoji: '🐨', accent: '#10b981',
    video: `${dir}/kiki.mp4`, poster: `${dir}/kiki.jpg`,
    intro: 'Kiki the Koala — our game mixer. Cool, cheeky, and always up to something.',
    confirm: 'Kiki locks in! The games just got mischievous.',
  },
  {
    id: 'pip', name: 'Pip', species: 'the Penguin', title: 'Hype Captain',
    personality: 'Excitable, enthusiastic, energetic.',
    role: 'Celebrations, hype moments and bonus rounds.',
    emoji: '🐧', accent: '#38bdf8',
    video: `${dir}/pip.mp4`, poster: `${dir}/pip.jpg`,
    intro: 'Pip the Penguin — pure hype in a tuxedo. Nobody cheers louder.',
    confirm: 'Pip is in! Prepare for maximum hype levels.',
  },
  {
    id: 'riley', name: 'Riley', species: 'the Fox', title: 'Quiz Genius',
    personality: 'Intelligent, curious, clever.',
    role: 'Trivia, questions and brain-teasing challenges.',
    emoji: '🦊', accent: '#a855f7',
    video: `${dir}/riley.mp4`, poster: `${dir}/riley.jpg`,
    intro: 'Riley the Fox — the quiz genius. Smartest whiskers in the building.',
    confirm: 'Riley it is! Big brain energy coming right up.',
  },
  {
    id: 'bao', name: 'Bao', species: 'the Panda', title: 'Team Player',
    personality: 'Calm, supportive, confident.',
    role: 'Team challenges, duets and cooperative games.',
    emoji: '🐼', accent: '#64748b',
    video: `${dir}/bao.mp4`, poster: `${dir}/bao.jpg`,
    intro: 'Bao the Panda — the ultimate team player. Calm, steady, unshakeable.',
    confirm: 'Bao steps up! Team spirit levels rising.',
  },
  {
    id: 'mia', name: 'Mia', species: 'the Rabbit', title: 'Crowd Cheerleader',
    personality: 'Bubbly, friendly, encouraging.',
    role: 'Audience voting, crowd participation and celebrations.',
    emoji: '🐰', accent: '#ec4899',
    video: `${dir}/mia.mp4`, poster: `${dir}/mia.jpg`,
    intro: 'Mia the Rabbit — the crowd cheerleader. She believes in you already!',
    confirm: 'Mia hops in! The crowd just got a whole lot louder.',
  },
  {
    id: 'toby', name: 'Toby', species: 'the Turtle', title: 'Clutch Comeback',
    personality: 'Determined, funny, resilient.',
    role: 'Comebacks, surprise wins and underdog moments.',
    emoji: '🐢', accent: '#f97316',
    video: `${dir}/toby.mp4`, poster: `${dir}/toby.jpg`,
    intro: 'Toby the Turtle — slow start, legendary finishes. Never count him out!',
    confirm: 'Toby locks in! The comeback story starts now.',
  },
];

export const uqCharacterById = (id: string | null | undefined) =>
  UQ_CHARACTERS.find(c => c.id === id) ?? null;
