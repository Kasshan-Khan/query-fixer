/** Returns the same numbers from 0 up to 1 for the same seed (the mulberry32 generator). */
export type Random = () => number;

export function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Turns text into a seed, so every column gets its own sequence. */
export function seedFrom(text: string, seed: number): number {
  let hash = seed ^ 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

export function between(random: Random, low: number, high: number): number {
  return low + Math.floor(random() * (high - low + 1));
}

/** Picks from a list where the first item is most common, the second half as common, the third a third... */
export function unevenPicker<T>(items: readonly T[]): (random: Random) => T {
  let total = 0;
  const upTo = items.map((_, i) => (total += 1 / (i + 1)));
  return (random) => {
    const at = random() * total;
    return items[upTo.findIndex((limit) => at < limit)] ?? items[0]!;
  };
}

/** Squaring favours low numbers: 10% of the picks land on the first 1%. */
export function unevenIndex(random: Random, size: number): number {
  return Math.floor(random() ** 2 * size);
}

/** A fixed shuffle of 0..size-1 that needs no list: each index maps to exactly one other. */
export function scatter(index: number, size: number): number {
  let step = Math.floor(size * 0.618) || 1;
  while (gcd(step, size) !== 1) step++;
  return (index * step + Math.floor(size / 3)) % size;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}
