import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Mimikyu', ability: 'Disguise', item: 'Normalium Z', moves: ['Shadow Sneak', 'Swords Dance'],
      nature: 'Naive', evs: { atk: 4 }, ivs: { spd: 0, hp: 0 } }],
    [{ species: 'Whimsicott', ability: 'Prankster', item: 'Life Orb', moves: ['Encore', 'Moonblast'],
      nature: 'Modest', evs: { spa: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 2'], ['move 2', 'move 1'], ['move 2 zmove', 'move 2']], 0);
  assert(game.inputLog.includes('>p1 move swordsdance zmove'));
  assert(!game.observed.some(l => l.includes('|-zpower|')));
  const known = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(known.built.report.complete);
  assert(known.built.inputLog.includes('>p1 move swordsdance zmove'));

  // Also find the crystal when the guessed Speed puts its holder ahead even with the powered choice.
  const sets = readOff(game);
  sets[1] = game.sets[1];
  Object.assign(sets[0][0], { ...game.sets[0][0], item: '', evs: { spe: 252 } });
  sets[0][0].boxes.standIns = ['Swords Dance'];
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 40 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(built.inputLog.some(l => l.endsWith(' zmove')));

  // Every move here would act first. Only powered does one wait for its user's Speed, by which it was knocked out.
  const late = played('gen9nationaldex', [
    [{ species: 'Mimikyu', ability: 'Disguise', item: 'Ghostium Z', moves: ['Shadow Sneak'], ivs: { spd: 0, hp: 0 } }],
    [{ species: 'Whimsicott', ability: 'Infiltrator', item: 'Life Orb', moves: ['Moonblast', 'Cotton Guard'], nature: 'Modest', evs: { spa: 252, spe: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1 zmove', 'move 1']], 0);
  assert(late.observed.some(l => l.startsWith('|win|')) && !late.observed.some(l => l.includes('|-zpower|')), late.observed.join('\n'));
  const found = await searchReplay({ ...late, known: [true, true], maxTrials: 1 });
  assert(found.built.report.complete, JSON.stringify(found.built.report.diffs[0]));
};
