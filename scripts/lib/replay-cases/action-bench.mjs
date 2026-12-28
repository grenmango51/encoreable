import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evEvidence } from '../inference/evidence.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Probing the user's heal runs the rest of the action too. Without
  // restoring the bench, the real cure finds nobody left to heal.
  const game = played('gen9nationaldex', [
    [{ species: 'Pikachu', ability: 'Static', moves: ['Agility'] },
      { species: 'Serperior', ability: 'Contrary', item: 'Grassium Z', moves: ['Aromatherapy'] }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic', 'Surf', 'Haze'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1 zmove', 'move 3']], 0);
  assert(game.observed.includes('|-heal|p1a: Serperior|100/100|[zeffect]'));
  assert(game.observed.includes('|-curestatus|p1: Pikachu|tox|[msg]'));
  const knowledge = new Map(['p1:0', 'p1:1', 'p2:0'].map(id => [id, { known: false }]));
  const pass = await evEvidence({ ...game, natures: Dex.natures.all().map(n => n.name), knowledge, hidden: {} });
  assert.equal(pass.recs.length, knowledge.size);
};
