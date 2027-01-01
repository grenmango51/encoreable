import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

// A tie explains any order, but only by a draw, and what reads the play afterwards has to allow for the other
// outcome. So two are a point apart where they can be: where one is shown to go first, and where no line says
// which did. Those that each went first once are as fast as one another.
export default async ({ played, readOff, searchReplay }) => {
  const speeds = inputLog => {
    const [p1, p2] = inputLog.filter(line => line.startsWith('>player ')).map(line => JSON.parse(line.slice(11))), battle = new Battle({ formatid: 'gen9doublesou', p1, p2 });
    try { return battle.sides.map(side => side.pokemon.find(mon => mon.species.id === 'snorlax').storedStats.spe); } finally { battle.destroy(); }
  };
  const snorlax = spe => ({ species: 'Snorlax', ability: 'Immunity', evs: { hp: 252, spe }, moves: ['Facade', 'Rest'] });
  const ours = [snorlax(100), { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }, { species: 'Skarmory', ability: 'Sturdy', moves: ['Roost'] }];
  const theirs = spe => [snorlax(spe), { species: 'Gengar', ability: 'Cursed Body', moves: ['Protect'] }, { species: 'Clefable', ability: 'Unaware', moves: ['Moonblast'] }];
  const solved = async (spe, guess, choices, seed) => {
    const game = played('gen9doublesou', [ours, theirs(spe)], ['team 123', 'team 123'], choices, 0, seed), sets = [game.sets[0], readOff(game)[1]];
    for (const [i, set] of sets[1].entries()) Object.assign(set, { ability: game.sets[1][i].ability, nature: 'Serious' });
    const pinStart = new Map([['p2:0', { used: { ...game.sets[1][0].evs, spe: guess, nature: 'Serious' } }]]);
    const { built } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 8, pinStart });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    const [us, them] = speeds(built.inputLog);
    return them - us;
  };
  // Shown to go second, and guessed faster or as fast.
  const once = [['move 1 1, move 1', 'move 1 1, move 1']];
  for (const guess of [200, 100]) assert(await solved(0, guess, once, '1,2,3,4') < 0);
  // Nothing shows which of the two came in first.
  assert(await solved(0, 100, [['move 1 2, switch 3', 'switch 3, move 1']], '1,2,3,4') !== 0);
  // Each went first once.
  const twice = [...once, ...once], seeds = [1, 2, 6].map(n => `${n},2,3,4`);
  for (const seed of seeds) {
    const order = played('gen9doublesou', [ours, theirs(100)], ['team 123', 'team 123'], twice, 0, seed).observed.filter(line => /^\|move\|p[12]a/.test(line)).map(line => line.slice(6, 9));
    assert.notEqual(order[0], order[2]);
    assert.equal(await solved(100, 160, twice, seed), 0);
  }
};
