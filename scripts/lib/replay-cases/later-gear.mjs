import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { itemQuestions, itemTimes } from '../inference/replay-search.mjs';
import { effectMatchesLooked } from '../inference/equipment.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The first hit on this holder has no reason to ask about its
  // attacking item. The next one uses it against the same opponent.
  const built = played('gen9ou', [
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Dragon Dance', 'Dragon Claw'] }],
    [{ species: 'Dondozo', ability: 'Oblivious', moves: ['Waterfall'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const trial = { built }, dex = Dex.forFormat(built.formatid);
  const asks = async turn => effectMatchesLooked(dex, 'item', 'Dragon Fang', (await itemQuestions(trial, turn)).get('p1:0'));
  assert(!await asks(1));
  assert(await asks(2));
  const hits = await itemTimes(trial, { s: 0, i: 0 }, ['Dragon Fang'], 2);
  assert(hits.some(hit => hit.turn === 2 && hit.weights.get('Dragon Fang') > 1));
};
