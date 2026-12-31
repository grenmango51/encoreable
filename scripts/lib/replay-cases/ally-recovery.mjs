import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed cloak accounts for the missing stat drop, but leaves
  // too little recovery. An ally can prevent the drop instead.
  const game = played('gen9doublesou@@@+pokemon:archaludon', [
    [{ species: 'Florges', ability: 'Flower Veil', moves: ['Calm Mind'] },
      { species: 'Vileplume', ability: 'Chlorophyll', item: 'Big Root', nature: 'Calm',
        evs: { hp: 252, spd: 252, spe: 6 }, moves: ['Ingrain'] }],
    [{ species: 'Archaludon', ability: 'Stamina', nature: 'Timid', evs: { spe: 252, spa: 100 }, moves: ['Snarl'] },
      { species: 'Maushold', ability: 'Friend Guard', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,3,3');
  const [ally, holder] = game.sets[0];
  Object.assign(ally, { ability: 'Symbiosis', boxes: { ability: 'assumed' } });
  Object.assign(holder, { item: 'Covert Cloak', boxes: { item: 'assumed' } });
  const { built, sets } = await searchReplay({ ...game, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(sets[0][0].ability, 'Flower Veil');
  assert.equal(sets[0][1].item, 'Big Root');
};
