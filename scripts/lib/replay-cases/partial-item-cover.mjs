import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  // The spare Defence points can go into Special Defence instead
  // if an unannounced item strengthens the move. Keep both readings.
  const play = (item, nature, def, seed) => played('gen9championsnationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Swords Dance'] }],
    [{ species: 'Corviknight', ability: 'Pressure', nature, item, evs: { hp: 32, def, spd: 34 - def }, moves: ['Body Press'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, seed + ',2,3,4');
  const game = play('', 'Impish', 32, 1), boosted = play('Fist Plate', 'Serious', 2, 17);
  assert.deepEqual(battleLines(game.observed), battleLines(boosted.observed));
  const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false] });
  assert(result.complete, result.stop);
  const p = result.pokemon.find(p => p.id === 'p2:0');
  assert(p.spreads < p.from);
  for (const { sets } of [game, boosted]) {
    const { evs, nature, item, ability } = sets[1][0];
    assert(p.contains(evs, nature));
    assert(result.equipment.get(p.id).classes.some(c => c.items.includes(item) && c.abilities.includes(ability) &&
      containsSpread(c.knowledge, evs, nature)));
  }
};
