import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { retryEquipment } from '../inference/replay-search.mjs';
import { battleLines } from '../protocol.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const play = (item, atk) => played('gen9ou', [
    [{ species: 'Donphan', ability: 'Sturdy', item, evs: { hp: 4, atk }, moves: ['Rapid Spin'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', evs: { def: 252 }, moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const target = battleLines(play('Choice Band', 0).observed);
  // Only after the hit fits does the first difference name the wrong item.
  const trial = atk => {
    const { sets, observed } = play('Life Orb', atk);
    const actual = battleLines(observed).find((line, i) => line !== target[i]);
    return { sets, built: { report: { diffs: [{ actual }] } } };
  };
  const first = trial(0), fitted = trial(168), difference = x => x.built.report.diffs[0];
  assert.match(difference(first).actual, /^\|-damage\|p2a: Blissey/);
  assert.match(difference(fitted).actual, /item: Life Orb/);
  const slot = { s: 0, i: 0, side: 'p1', name: 'Donphan' };
  const gear = new Map([[slot, ['Life Orb', 'Choice Band'].map(item => ({ names: [item], patch: { item } }))]]);
  assert(await retryEquipment(gear, play('', 0), first, { dex: Dex.forFormat('gen9ou'), difference, refit: () => fitted }));
  assert.deepEqual(gear.get(slot).map(x => x.patch.item), ['Choice Band']);
};
