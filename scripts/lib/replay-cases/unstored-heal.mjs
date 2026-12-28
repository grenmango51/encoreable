import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';
import { createRequire } from 'node:module';
import { evEvidence, EV_INPUTS } from '../inference/evidence.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // At equal maxima, a heal based on the recipient can look just like
  // one stored by the maker. Change only the maker's maximum.
  const play = (hp, recipient = 252) => played('gen3ou', [
    [{ species: 'Suicune', evs: { hp: recipient }, ability: 'Pressure', moves: ['Calm Mind'] },
      { species: 'Jirachi', ability: 'Serene Grace', moves: ['Wish'], evs: { hp } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss', 'Defense Curl'] }],
  ], ['move 1', 'move 1'], [
    ['move 1', 'move 1'], ['move 1', 'move 1'], ['switch 2', 'move 2'],
    ['move 1', 'move 2'], ['switch 2', 'move 2'],
  ], 0);
  const game = play(252);
  assert(game.observed.some(l => l.startsWith('|-heal|p1a: Suicune|')));
  assert.deepEqual(battleLines(play(52).observed), battleLines(game.observed));
  const read = game => evEvidence({ ...game, natures: Dex.natures.all().map(n => n.name),
    knowledge: new Map(['p1:0', 'p1:1', 'p2:0'].map(id => [id, { known: false }])), hidden: {},
  });
  assert.equal((await read(game)).recs.find(r => r.id === 'p1:1').keys.length, EV_INPUTS);

  // The damage lines alone also admit 85. The heal distinguishes
  // that input from every one the recipient might actually have.
  const other = play(252, 236);
  const result = await read(other);
  assert.deepEqual([...result.recs.find(r => r.id === 'p1:0').keys], [86, 87, 88, 89, 90]);
  assert.equal(result.recs.find(r => r.id === 'p1:1').keys.length, EV_INPUTS);
};
