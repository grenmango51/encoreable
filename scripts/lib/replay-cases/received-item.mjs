import assert from 'node:assert/strict';
import { setsFromLog } from '../replay-source.mjs';
import { inTodaysLines } from '../older-logs.mjs';

function startingItems({ observed, formatid, channel }) {
  return ['p1', 'p2'].map(side => {
    const [set] = setsFromLog(observed, side, formatid, { standIn: true, channel }).sets;
    assert.equal(set.boxes.item, 'read');
    return set.item;
  });
}

export default async ({ played, bench, spare }) => {
  // A spectator can see the stolen item consumed before either
  // announcement of the transfer, even under Item Clause.
  const evs = { hp: 32, def: 32 };
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Tinkaton', ability: 'Pickpocket', moves: ['Swords Dance'], evs }, spare, ...bench],
    [{ species: 'Sneasler', ability: 'Unburden', moves: ['Close Combat'], item: 'White Herb', evs },
      { species: 'Gyarados', ability: 'Intimidate', moves: ['Protect'], evs }, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1, move 1', 'move 1 1, move 1']], 0);
  const spent = game.observed.indexOf('|-enditem|p1a: Tinkaton|White Herb');
  assert(spent > 0 && game.observed.findIndex(l => l.startsWith('|-item|p1a: Tinkaton|White Herb|')) > spent);
  const first = side => setsFromLog(game.observed, side, game.formatid, { standIn: true }).sets[0];
  assert.equal(first('p2').item, 'White Herb');
  assert.equal(first('p1').item, '');

  for (const receiver of [0, 1]) for (const other of ['', 'Leftovers']) {
    const teams = [0, 1].map(s => [{ species: 'Gardevoir', ability: 'Synchronize',
      moves: ['Charm', 'Trick', 'Calm Mind'], item: s === receiver ? other : 'White Herb' }]);
    const game = played('gen9ou', teams, ['team 1', 'team 1'],
      [receiver ? ['move 1', 'move 3'] : ['move 3', 'move 1'], ['move 2', 'move 3']], 0);
    assert.deepEqual(startingItems(game), teams.map(([set]) => set.item));
    const lines = game.observed.map(line => line.startsWith('|t:|') ? '|t:|1700000000' : line);
    const use = lines.findIndex(line => line.endsWith('|White Herb') && line.startsWith('|-enditem|'));
    assert(lines[use + 1].startsWith('|-clearnegativeboost|'));
    assert.deepEqual(inTodaysLines(lines), lines);
    // Before onStart, both halves of the exchange were announced first.
    const older = [...lines], used = older.splice(use, 2);
    older.splice(older.findLastIndex(line => line.endsWith('|[from] move: Trick')) + 1, 0, ...used);
    assert.deepEqual(inTodaysLines(older), lines);
  }
  // The recipient consumes the item before the log names the donor.
  // Some transfers announce a silent loss as well. A later restoration
  // still concerns the item brought by the other side.
  for (const [species, ability, moves, reply] of [
    ['Mew', 'Synchronize', ['Calm Mind', 'Thief', 'Recycle'], 'Calm Mind'],
    ['Delphox', 'Magician', ['Calm Mind', 'Ember'], 'Calm Mind'],
    ['Weavile', 'Pickpocket', ['Agility', 'Swords Dance'], 'Quick Attack'],
  ]) for (const channel of [0, 1, 2]) {
    const choices = [['move 1', 'move 1'], ['move 2', 'move 2']];
    if (moves.length === 3) choices.push(['move 3', 'move 2']);
    const game = played('gen9nationaldex', [
      [{ species, ability, moves }],
      [{ species: 'Sylveon', ability: 'Cute Charm', moves: ['Charm', reply], item: 'White Herb' }],
    ], ['team 1', 'team 1'], choices, channel);
    assert(game.observed.includes(`|-enditem|p1a: ${species}|White Herb`));
    assert.deepEqual(startingItems(game), ['', 'White Herb']);
    if (!channel) {
      const lines = game.observed.map(line => line.startsWith('|t:|') ? '|t:|1700000000' : line);
      const older = [...lines], used = older.splice(older.indexOf(`|-enditem|p1a: ${species}|White Herb`), 2);
      older.splice(older.findIndex(line => line.startsWith(`|-item|p1a: ${species}|White Herb|`)) + 1, 0, ...used);
      assert.deepEqual(inTodaysLines(older), lines);
    }
  }
  // The stolen item is used, then an ally donates a replacement,
  // all before the theft is announced. The replacement can announce
  // itself, or be another copy of the stolen item.
  for (const [held, item] of [['', 'White Herb'], ['', 'Air Balloon'], ['', 'Leftovers'], ['White Herb', 'White Herb']]) {
    for (const channel of [0, 1, 2]) {
      const { observed, formatid } = played('gen9doublesou', [
        [{ species: 'Weavile', ability: 'Pickpocket', moves: ['Agility', 'Swords Dance'], item: held },
          { species: 'Oranguru', ability: 'Symbiosis', moves: ['Protect', 'Calm Mind'], item }],
        [{ species: 'Sylveon', ability: 'Cute Charm', moves: ['Charm', 'Quick Attack'], item: 'White Herb' },
          { species: 'Flareon', ability: 'Flash Fire', moves: ['Protect'] }],
      ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ['move 2, move 2', 'move 2 1, move 1']], channel);
      const read = side => setsFromLog(observed, side, formatid, { standIn: true, channel }).sets;
      const slots = held ? read('p1') : [...read('p1'), read('p2')[0]];
      assert(slots.every(set => set.boxes.item === 'read'));
      assert.deepEqual(slots.map(set => set.item), held ? [held, item] : ['', item, 'White Herb']);
    }
  }
};
