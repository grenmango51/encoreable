import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The queried items cannot make the spread hit stronger.
  // Leave the recipient free to hold what its recovery needs.
  const game = played('gen9doublesou@@@+pokemon:archaludon', [
    [{ species: 'Florges', ability: 'Flower Veil', moves: ['Calm Mind'] },
      { species: 'Vileplume', ability: 'Chlorophyll', item: 'Big Root', nature: 'Calm', evs: { hp: 252, spd: 52 }, moves: ['Ingrain'] }],
    [{ species: 'Archaludon', ability: 'Stamina', nature: 'Timid', evs: { spe: 252, spa: 100 }, moves: ['Snarl'] },
      { species: 'Maushold', ability: 'Friend Guard', item: 'Wide Lens', evs: { spe: 252 }, moves: ['Population Bomb'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1 -1']], 0, '1,2,3,3');
  assert(game.observed.includes('|-heal|p1b: Vileplume|97/100|[from] Ingrain'));
  Object.assign(game.sets[0][1], { item: '', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
