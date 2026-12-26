import assert from '../soft-assert.mjs';
import { createRequire } from 'node:module';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Leech Seed takes the HP that was left and gives it on. How Showdown cuts such a share can be
  // asked for the first time when the hits are fitted, after the battle they were read in was
  // cleared away. It is asked once per generation, so the old code only fails on this topic alone.
  const game = played('gen9ou', [
    [{ species: 'Whimsicott', ability: 'Prankster', evs: { hp: 252, def: 252 }, moves: ['Leech Seed', 'Cotton Guard'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { hp: 4 }, moves: ['Bulldoze'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...Array(8).fill(['move 2', 'move 1'])], 0);
  const turns = splitTurns(battleLines(game.observed)), slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: `p${s + 1}`, name }));
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)), maxProbes: 96, maxVariants: 4 });
  const index = turns.at(-1).findLastIndex(line => line.startsWith('|-heal|')), line = turns.at(-1)[index];
  // No whole number of HP prints what the log shows here, so nothing asks before that.
  const seeded = turns.at(-2).findLastIndex(line => line.startsWith('|-damage|p2a'));
  turns.at(-2)[seeded] = turns.at(-2)[seeded].replace(/\d+\/100/, '99/100');
  const { lines } = await readHits({ built }, slots, turns, 0, { turn: turns.length - 1, index, expected: line, actual: line });
  const shares = lines.map(x => x.ofRest).filter(Boolean);
  assert(shares.length);
  for (const { sharesOf } of shares) assert(sharesOf(40).every(share => share > 0));
};
