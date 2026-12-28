import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, readOff, searchReplay }) => {
  // The handoff happens between using the survival item and showing
  // the HP it left. Both targets must still share the attacker's stat.
  const game = played('gen9doublesou', [
    [{ species: 'Armarouge', ability: 'Flash Fire', nature: 'Modest', evs: { spa: 252, spe: 252 }, moves: ['Expanding Force'] },
      { species: 'Indeedee-F', ability: 'Psychic Surge', item: 'Psychic Seed', moves: ['Trick Room'] }],
    [{ species: 'Wartortle', ability: 'Torrent', item: 'Focus Sash', nature: 'Naive', evs: { spa: 252, spe: 252 },
      ivs: { spd: 0 }, moves: ['Shell Smash'] },
      { species: 'Oranguru', ability: 'Symbiosis', item: 'Mystic Water', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Instruct'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1 -1']], 0, '23,2,3,4');
  const turns = splitTurns(battleLines(game.observed));
  const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { hits } = await readHits({ built: game }, slots, turns, 0, { turn: 2, index: 0 });
  assert.deepEqual(hits.map(hit => hit.target.name), ['Wartortle', 'Oranguru']);
  assert.equal(hits[0].raises.slot, hits[1].raises.slot);

  // The trial doesn't trigger the survival item. Its first difference
  // should still tell the search to strengthen the hit.
  const [, theirs] = readOff(game);
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 1 });
  assert.equal(built.report.diffs[0].hit?.expected, '|-damage|p2a: Wartortle|0 fnt');
};
