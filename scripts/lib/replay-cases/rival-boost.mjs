import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Nihilego', ability: 'Beast Boost', nature: 'Timid', evs: { spa: 176, spe: 252 },
      moves: ['Protect', 'Sludge Wave'] }],
    [{ species: 'Torkoal', ability: 'Drought', moves: ['Protect'] },
      { species: 'Exeggutor', ability: 'Chlorophyll', nature: 'Timid', evs: { spe: 252, spa: 252 },
        item: 'Life Orb', moves: ['Energy Ball'] }],
  ], ['team 1', 'team 12'], [['move 1', 'switch 2'], ['move 2', 'move 1']], 0);
  assert(game.observed.includes('|-boost|p1a: Nihilego|spe|1'));
  const sets = readOff(game);
  // The damage reveals the faster holder's item. The boost
  // exposes a problem with its guessed ability.
  assert.equal(sets[1][1].item, 'Life Orb');
  Object.assign(sets[0][0], { nature: 'Relaxed', item: '', evs: { spa: 252, spe: 20 } });
  Object.assign(sets[1][1], { ability: 'Harvest', nature: 'Timid', evs: { spa: 252, spe: 252 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 18 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
