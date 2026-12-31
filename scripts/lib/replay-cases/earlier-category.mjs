import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Either base can leave 72%. On the guessed physical branch the
  // later Knock Off leaves too little HP to show 60% after poison.
  const game = played('gen9nationaldex', [
    [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', item: 'Rocky Helmet', nature: 'Impish',
      evs: { hp: 252, def: 252 }, moves: ['Spikes'] }],
    [{ species: 'Aegislash', ability: 'Stance Change', item: 'Ghostium Z', nature: 'Quiet',
      evs: { spa: 252 }, moves: ['Shadow Claw', 'Shadow Ball'] },
      { species: 'Landorus-Therian', ability: 'Intimidate', nature: 'Timid', ivs: { atk: 0 }, moves: ['Knock Off', 'Toxic'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 2 zmove'], ['move 1', 'switch 2'], ['move 1', 'move 1'],
    ['move 1', 'move 2']], 0, '1,2,3,3');
  const sets = readOff(game);
  Object.assign(sets[0][0], { nature: 'Gentle', evs: { hp: 96, def: 88, spd: 252 } });
  Object.assign(sets[1][0], { nature: 'Naughty', evs: { atk: 252 }, moves: ['Shadow Claw', 'Shadow Ball'] });
  Object.assign(sets[1][1], { nature: 'Timid', ivs: { atk: 0 }, moves: ['Knock Off', 'Toxic'] });
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 5, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(built.inputLog.includes('>p2 move shadowball zmove'));
};
