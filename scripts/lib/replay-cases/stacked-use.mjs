import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // After two attacks in a turn, a static modifier can fit the first
  // pair but misses the next one. Keep the same item throughout.
  const game = played('gen9doublesou', [
    [{ species: 'Sylveon', ability: 'Pixilate', item: 'Metronome', moves: ['Hyper Voice'], nature: 'Modest', evs: { spa: 252, spe: 252 } },
      { species: 'Oranguru', ability: 'Inner Focus', moves: ['Instruct'], nature: 'Quiet', evs: { hp: 252 } }],
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'], nature: 'Sassy', evs: { hp: 252, spd: 252 } },
      { species: 'Clodsire', ability: 'Water Absorb', moves: ['Protect', 'Recover'], nature: 'Sassy', evs: { hp: 252, spd: 252 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1 -1', 'move 1, move 1'], ['move 1, move 1 -1', 'move 1, move 2']], 0);
  const [hidden, other] = readOff(game);
  other.forEach((set, i) => Object.assign(set, game.sets[1][i]));
  hidden.forEach((set, i) => Object.assign(set, game.sets[0][i]));
  hidden[0].item = '';
  const result = await searchReplay({ ...game, sets: [hidden, other], known: [false, false], maxTrials: 6 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
