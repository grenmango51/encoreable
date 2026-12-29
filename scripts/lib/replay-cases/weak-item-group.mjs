import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  // A single broad group hides much of what the two hits say.
  // Three very different Attack investments still give the same log.
  const play = (item, atk) => played('gen9championsnationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', item, nature: 'Jolly', evs: { def: 6, atk, spe: 32 }, moves: ['Outrage'] }],
    [{ species: 'Mew', ability: 'Synchronize', item: 'Light Clay', nature: 'Jolly', evs: { hp: 32, def: 2, spe: 32 }, moves: ['Psyshock', 'Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 2, '1,2,3,4');
  const game = play('Chesto Berry', 28);
  const hidden = setsFromLog(game.observed, 'p1', game.formatid, { standIn: true, channel: 2 });
  const result = await inferSpreads({ ...game, sets: [hidden.sets, game.sets[1]], known: [false, true], battleDate: '2026-12-20' });
  assert(result.complete);
  const p = result.pokemon.find(p => p.id === 'p1:0');
  for (const other of [game, play('Dragon Fang', 0), play('Muscle Band', 13)]) {
    assert.deepEqual(battleLines(other.observed), battleLines(game.observed));
    const { evs, nature, item, ability } = other.sets[0][0];
    assert(p.contains(evs, nature));
    assert(result.equipment.get(p.id).classes.some(c => c.items.includes(item) && c.abilities.includes(ability) &&
      containsSpread(c.knowledge, evs, nature)));
  }
  // With Chesto Berry, Hasty and no Defence investment, none of
  // the return hit's rolls leaves the observed 75%. A wider group
  // elsewhere must not give this spread back to Chesto Berry.
  const unguarded = { atk: 28, spe: 32 };
  assert(!result.equipment.get(p.id).classes.some(c => c.items.includes('Chesto Berry') &&
    containsSpread(c.knowledge, unguarded, 'Hasty')));
  assert(p.spreads < p.from / 4, String(p.spreads));
};
