import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines, unmaskIllusion } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', nature: 'Timid', evs: { spe: 252 }, moves: ['Pain Split'] },
      { species: 'Gengar', ability: 'Cursed Body', moves: ['Protect'] }],
    [{ species: 'Milotic', ability: 'Marvel Scale', moves: ['Water Gun'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.some(l => l.startsWith('|-sethp|p1a: Gengar|')));
  const turns = splitTurns(battleLines(unmaskIllusion(game.observed).lines));
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { lines, hits, splits } = await readHits({ built: game }, slots, turns, 0, { turn: 1, index: turns[1].length });
  assert.deepEqual(lines.filter(l => l.slot === slots[0]).map(l => l.kind), ['switch', '-sethp', '-damage']);
  assert.equal(hits[0].target, slots[0]);
  assert.equal(splits[0][1].slot, slots[0]);
};
