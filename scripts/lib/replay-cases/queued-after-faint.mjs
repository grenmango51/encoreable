import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The repeated guard is the last action we see, but Showdown
  // still sees the knocked-out partner's choice behind it.
  const game = played('gen9doublesou', [
    [{ species: 'Diancie', ability: 'Clear Body', moves: ['Protect', 'Diamond Storm'], nature: 'Quiet', ivs: { spe: 0 } },
     { species: 'Sinistcha', level: 55, nature: 'Timid', evs: { spe: 252 }, ability: 'Hospitality', moves: ['Calm Mind', 'Trick Room'] }],
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Protect', 'Encore'] },
     { species: 'Primarina', ability: 'Torrent', evs: { spe: 252, spa: 252 }, nature: 'Modest',
       item: 'Life Orb', moves: ['Calm Mind', 'Dazzling Gleam'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 2', 'move 2 1, move 2']], 0, '1,2,3,2');
  const end = game.observed.slice(game.observed.indexOf('|turn|2'));
  assert(end.includes('|faint|p1b: Sinistcha'));
  assert(end.indexOf('|-singleturn|p1a: Diancie|Protect') > end.indexOf('|faint|p1b: Sinistcha'));
  const [ours] = game.sets;
  ours[0].level = 100;
  for (const standIns of [[], ['Trick Room', 'Protect', 'Rage Powder']]) {
    if (standIns.length) ours[0].moves.push('Trick Room', 'Body Press');
    Object.assign(ours[1], { moves: ['Calm Mind', ...standIns], boxes: { standIns } });
    const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 4 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
