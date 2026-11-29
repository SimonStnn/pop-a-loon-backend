import type { Balloon } from '../api/schemas/balloon';

export type BalloonConfig = Pick<
  Balloon,
  'name' | 'value' | 'spawn_chance' | 'season' | 'description'
>;

/**
 * Canonical balloon metadata used by the seed and migration tasks.
 *
 * Keep descriptions short enough to fit in the extension's balloon detail page.
 */
export const balloonConfigs: BalloonConfig[] = [
  {
    name: 'default',
    value: 1,
    spawn_chance: 0.65,
    description:
      'The classic balloon. It drifts gently upward and pops with a simple click.',
  },
  {
    name: 'confetti',
    value: 1,
    spawn_chance: 0.1,
    description: 'A party balloon that showers confetti when popped.',
  },
  {
    name: 'gold',
    value: 1,
    spawn_chance: 0.05,
    description: 'A rare, oversized balloon that stands out from the crowd.',
  },
  {
    name: 'splitter',
    value: 1,
    spawn_chance: 0.1,
    description:
      'Pop it and it splits into two smaller balloons, up to two generations.',
  },
  {
    name: 'christmas',
    value: 1,
    spawn_chance: 0.3,
    season: {
      start: { month: 12, day: 1 },
      end: { month: 12, day: 31 },
      timeZone: 'Europe/Brussels',
    },
    description:
      'A festive holiday balloon with its own pop sound and a burst of snow.',
  },
  {
    name: 'fast',
    value: 1,
    spawn_chance: 0.1,
    description: 'A speedy balloon that rises much faster than the others.',
  },
  {
    name: 'ghost',
    value: 1,
    spawn_chance: 0.1,
    description: 'A spooky balloon that sways widely and fades in and out.',
  },
  {
    name: 'disco',
    value: 1,
    spawn_chance: 0.01,
    description: 'A colorful balloon that spins and glows like a dance floor.',
  },
  {
    name: 'bubble',
    value: 1,
    spawn_chance: 0.1,
    description:
      'A lightweight bubble with a gentle sway and its own pop sound.',
  },
];
