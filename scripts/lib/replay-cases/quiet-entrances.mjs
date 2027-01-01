import assert from 'node:assert/strict';
import { comesAs } from '../replay-teams.mjs';

// The moves that fill a guessed set up can go with one ability only, here one that tells something as its holder comes
// in. The replay shows no such line. Without a preview nothing before the first turn can be asked again, and three
// of them at once hide one another, so the first guess has to be one that says nothing.
export default async ({ played, readOff, searchReplay, bench }) => {
  const first = async game => (await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 4 })).built.report;
  const arcanine = { species: 'Arcanine', ability: 'Flash Fire', moves: ['Overheat', 'Roar'] }, celebi = { species: 'Celebi', ability: 'Natural Cure', moves: ['Recover'] };
  const { complete, diffs } = await first(played('gen3ou', [[arcanine], [celebi]], [], [['move 1', 'move 1'], ['move 2', 'move 1']], 0));
  assert(complete || diffs[0].turn > 0);
  // So it is where the guesses come from what most people run, which here tells something for all four.
  const quiet = [['Rillaboom', 'Overgrow'], ['Torkoal', 'White Smoke'], ['Staraptor', 'Reckless'], ['Incineroar', 'Blaze']].map(([species, ability]) => ({ species, ability, evs: { hp: 32 }, moves: ['Protect'] }));
  const game = played('gen9championsvgc2026regmd', [[...quiet.slice(0, 2), ...bench], [...quiet.slice(2), ...bench]], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1, move 1']], 0);
  const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 2 }, { priorityPools: true });
  assert(built.report.complete && work.rebuilds <= 2);
  // One that takes its forme from an item has it as the battle begins, so the first line about it tells whether it has that item.
  const dog = { name: 'Z', species: 'Zamazenta', ability: 'Dauntless Shield' }, came = forme => ['|switch|p1a: Z|Zamazenta|100/100', `|switch|p2a: Z|${forme}|100/100`, '|switch|p2a: Z|Zamazenta|100/100'];
  const can = (item, lines) => comesAs('gen9nationaldex', dog, item, lines, 'p2');
  assert.deepEqual([can('Rusted Shield', came('Zamazenta')), can('Leftovers', came('Zamazenta')), can('Rusted Shield', came('Zamazenta-Crowned')), can('Leftovers', came('Zamazenta-Crowned')), can('Rusted Shield', [])], [false, true, true, true, true]);
};
