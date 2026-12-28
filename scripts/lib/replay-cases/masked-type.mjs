import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Hidden Power Ground'], nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Heatran', ability: 'Flash Fire', moves: ['Stealth Rock'], nature: 'Calm', evs: { hp: 252, spd: 252 } },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 123'], [['move 1', 'move 1'], ['move 1', 'switch 2']], 0);
  assert(game.observed.includes('|-damage|p2a: Raging Bolt|72/100'));
  assert(game.observed.some(l => l.startsWith('|replace|p2a: Zoroark|')));
  const sets = [readOff(game)[0], game.sets[1]];
  // Fighting fits the apparent target but cannot hit the real one.
  assert(!sets[0][0].moves.includes('Hidden Power Fighting'));
  Object.assign(sets[0][0], { nature: 'Timid', ability: 'Pressure', item: '', evs: { spe: 252 },
    moves: ['Hidden Power Fighting'] });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
