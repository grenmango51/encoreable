import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Nihilego', ability: 'Beast Boost', item: 'Power Herb', nature: 'Timid',
      evs: { spa: 176, spe: 252 }, moves: ['Meteor Beam', 'Hidden Power Ground'] }],
    [{ species: 'Magnezone', ability: 'Magnet Pull', item: 'Choice Scarf', nature: 'Timid',
      evs: { spe: 252, spa: 252 }, moves: ['Iron Defense'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  assert(game.observed.includes('|-boost|p1a: Nihilego|spe|1'));
  // Emptying Special Attack restores the boost but loses the first hit.
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { nature: 'Timid', item: 'Power Herb', moves: game.sets[0][0].moves,
    evs: { spa: 252, spe: 252, hp: 0, def: 0, spd: 0, atk: 0 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
