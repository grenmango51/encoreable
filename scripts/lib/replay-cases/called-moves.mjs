import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A paralysis that stops a dance that Dancer copied leaves its holder's own move alone, and the die is read off its line.
  {
    const game = played('gen9ou', [
      [{ species: 'Oricorio', ability: 'Dancer', evs: { hp: 252 }, moves: ['Calm Mind'] }],
      [{ species: 'Dragonite', ability: 'Inner Focus', evs: { hp: 252 }, moves: ['Thunder Wave', 'Dragon Dance'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...Array(4).fill(['move 1', 'move 2'])], 0, '17,122,532,1726');
    assert.equal(game.observed.filter(line => line === '|cant|p1a: Oricorio|par|[from] ability: Dancer').length, 2);
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 20, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
  // A move that calls another with the power of a crystal names the Z-Move that this one becomes, which
  // is no move of its own: Komala called one that it knows, and the Metronome an attack of the power that hit.
  for (const [species, ability, moves, called, seed] of [
    ['Komala', 'Comatose', ['Sleep Talk', 'Body Slam'], 'Breakneck Blitz', '2,17,67,211'],
    ['Clefable', 'Magic Guard', ['Metronome'], 'All-Out Pummeling', '11,80,346,1120'],
  ]) {
    const game = played('gen9nationaldex', [
      [{ species, ability, item: 'Normalium Z', evs: { hp: 252 }, moves }],
      [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] }],
    ], ['team 1', 'team 1'], [['move 1 zmove', 'move 1'], ['move 1', 'move 1']], 0, seed);
    assert(game.observed.some(line => line.startsWith(`|move|p1a: ${species}|${called}|`) && line.includes('|[from] move: ')));
    const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 100, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
  }
};
