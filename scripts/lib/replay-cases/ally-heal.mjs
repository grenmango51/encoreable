import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

// The first target is full. Only its partner recovers, with the
// resulting HP still constraining the next end-of-turn recovery.
export default async function ({ played, readOff }) {
  const play = hp => played('gen9doublesou', [
    [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Life Dew'] },
      { species: 'Veluza', ability: 'Sharpness', moves: ['Fillet Away'], item: 'Leftovers', evs: { hp } }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 2);
  const game = play(252);
  const result = await inferSpreads({ ...game, sets: [readOff(game)[0], game.sets[1]], known: [false, true], maxTrials: 18 });
  assert(result.complete);
  const heals = result.events.filter(e => e.residual === '-heal');
  assert.deepEqual(heals.map(e => e.what), ['Life Dew healed Veluza', "Veluza's Leftovers"]);
  const ally = result.pokemon.find(p => p.id === 'p1:1');
  let witnesses = 0;
  for (let hp = 4; hp <= 252 && witnesses < 2; hp += 8) {
    const other = play(hp);
    if (battleLines(other.observed).join('\n') !== battleLines(game.observed).join('\n')) continue;
    const set = other.sets[0][1];
    assert(ally.contains(set.evs, set.nature, set.ivs));
    witnesses++;
  }
  assert(witnesses > 1);
}
