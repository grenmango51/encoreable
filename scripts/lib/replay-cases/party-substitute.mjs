import assert from 'node:assert/strict';

export default ({ played, readOff }) => {
  const game = played('gen3ou', [
    [{ species: 'Dugtrio', ability: 'Arena Trap', moves: ['Protect', 'Beat Up'] },
      { species: 'Heracross', ability: 'Swarm', moves: ['Protect'] },
      { species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Metagross', ability: 'Clear Body', moves: ['Protect'] },
      { species: 'Aerodactyl', ability: 'Pressure', moves: ['Protect'] }],
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Substitute', 'Splash'], evs: { hp: 4 } }],
  ], ['move 1', 'move 1'], [['move 2', 'move 2']], 0, '2,2,3,4');
  const i = game.observed.indexOf('|-crit|p2a: Smeargle');
  assert.equal(game.observed[i + 1], '|-end|p2a: Smeargle|Substitute');
  // The damage hidden by the substitute supplies no roll for ranking
  // teammates. Its critical marker cannot affect the following hit.
  const bench = observed => readOff({ ...game, observed })[0].slice(1).map(set => set.species);
  assert.deepEqual(bench(game.observed), bench(game.observed.toSpliced(i, 1)));
};
