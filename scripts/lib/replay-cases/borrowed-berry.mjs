import assert from 'node:assert/strict';

export default function ({ played, readOff }) {
  for (const stolen of [true, false]) {
    const game = played('gen9ou', [
      [{ species: 'Scizor', ability: 'Technician', item: 'Sitrus Berry', moves: ['Bug Bite', 'Swords Dance'], evs: { spe: 252 } }],
      [{ species: 'Muk-Alola', ability: 'Poison Touch', item: 'Leppa Berry', moves: ['Knock Off', 'Fling'] }],
    ], ['team 1', 'team 1'], stolen ? [['move 1', 'move 1']] : [['move 2', 'move 2'], ['move 2', 'move 1']], 0);
    const activation = game.observed.findIndex(l => l.startsWith('|-activate|p1a: Scizor|item: Leppa Berry|'));
    assert(activation > 0 && game.observed.slice(activation).some(l => l.startsWith('|-enditem|p1a: Scizor|Sitrus Berry')), game.observed.slice(-17).join('\n'));
    const [[eater], [holder]] = readOff(game);
    assert.deepEqual([eater.item, holder.item], ['Sitrus Berry', 'Leppa Berry']);
    assert.equal(eater.boxes.item, 'read');
  }
}
