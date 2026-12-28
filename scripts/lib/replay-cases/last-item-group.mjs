import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { readingEvents } from '../inference/evidence.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played, bench, spare }) => {
  const extra = [...bench, spare];

  const singlesGame = played('gen9championsou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Earthquake', 'Protect'] }, ...extra],
    [{ species: 'Kingambit', ability: 'Defiant', item: 'Assault Vest', nature: 'Adamant', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Kowtow Cleave'] }, ...extra],
  ], ['team 123456', 'team 123456'], [
    ['move 1', 'move 1'],
  ], 1);
  // The final group completes on the pass that crosses the limit.
  // All groups must have contributed before using the narrower reading.
  const read = async eventDeadline => {
    const { sets } = setsFromLog(singlesGame.observed, 'p2', singlesGame.formatid, { standIn: true, channel: 1 });
    const result = await inferSpreads({ ...singlesGame, sets: [singlesGame.sets[0], sets],
      known: [true, false], battleDate: '2026-12-20', eventDeadline });
    assert(result.complete);
    assert(result.census.counts['closed grouped item reads narrowed'] > 0);
    return result.pokemon.find(p => p.id === 'p2:0').spreads;
  };
  const start = readingEvents();
  const all = await read(Infinity);
  const spent = readingEvents() - start;
  assert.equal(await read(readingEvents() + spent - 1), all);
};
