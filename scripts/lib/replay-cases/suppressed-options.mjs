import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The guessed stone hides one of two transformations. The order
  // of the announcements also needs a different Speed.
  const both = played('gen9nationaldex@@@!terastalclause', [
    [{ species: 'Scizor', ability: 'Technician', teraType: 'Flying', moves: ['Acrobatics'],
      nature: 'Brave', ivs: { spe: 0 }, evs: { atk: 252 } }],
    [{ species: 'Scrafty', ability: 'Shed Skin', teraType: 'Bug', moves: ['Dragon Dance'],
      nature: 'Jolly', evs: { spe: 252 } }],
  ], ['team 1', 'team 1'], [['move 1 terastallize', 'move 1 terastallize']], 0);
  const sets = readOff(both);
  sets[0][0].item = 'Scizorite';
  sets[1][0].ability = 'Shed Skin';
  const trial = await searchReplay({ ...both, sets, known: [false, false], maxTrials: 6 });
  assert(trial.built.report.complete, JSON.stringify(trial.built.report.diffs[0]));

  // The holder has to take damage from the item it brought.
  const orb = played('gen9nationaldex', [
    [{ species: 'Lopunny', ability: 'Cute Charm', item: 'Life Orb', nature: 'Adamant',
      evs: { atk: 252 }, moves: ['Fake Out'] }],
    [{ species: 'Avalugg', ability: 'Sturdy', item: 'Leftovers', nature: 'Impish',
      evs: { def: 252, hp: 252 }, moves: ['Body Press'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const hidden = readOff(orb);
  hidden[0][0].ability = 'Klutz';
  const hit = await searchReplay({ ...orb, sets: hidden, known: [false, false], maxTrials: 2 });
  assert(hit.built.report.complete, JSON.stringify(hit.built.report.diffs[0]));
};
