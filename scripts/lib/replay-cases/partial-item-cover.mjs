import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';
import { battleLines } from '../protocol.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  // The spare Defence points can go into Special Defence instead
  // if an unannounced item strengthens the move. Keep each reading.
  const play = (item, nature, def, seed) => played('gen9championsnationaldex', [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Swords Dance'] }],
    [{ species: 'Corviknight', ability: 'Pressure', nature, item, evs: { hp: 32, def, spd: 34 - def }, moves: ['Body Press'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, seed + ',2,3,4');
  const game = play('', 'Impish', 32, 1);
  const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false] });
  assert(result.complete, result.stop);
  const p = result.pokemon.find(p => p.id === 'p2:0');
  const { classes } = result.equipment.get(p.id);
  // Several classes start with equal bounds. Keep one table for those
  // still alike, but let a group narrow independently after a split.
  assert(result.census.counts['closed item group class reads shared'] > 0);
  assert(new Set(classes.map(c => c.knowledge)).size < classes.length);
  const plain = classes.filter(c => c.items.includes(''));
  const plate = play('Fist Plate', 'Serious', 2, 17);
  assert(plain.length && !plain.some(c => containsSpread(c.knowledge, plate.sets[1][0].evs, 'Serious')));
  // None of the 518 surviving items reproduced this view on any
  // damage roll with nine Defence under this nature.
  assert(!p.contains({ hp: 32, atk: 0, def: 9, spa: 0, spd: 25, spe: 0 }, 'Hasty'));
  for (const { sets, observed } of [game, plate, play('Black Belt', 'Hasty', 13, 124)]) {
    assert.deepEqual(battleLines(game.observed), battleLines(observed));
    const { evs, nature, item, ability } = sets[1][0];
    assert(p.contains(evs, nature));
    assert(classes.some(c => c.items.includes(item) && c.abilities.includes(ability) &&
      containsSpread(c.knowledge, evs, nature)));
  }
};
