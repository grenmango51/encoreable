import assert from '../soft-assert.mjs';
import { inTodaysLines } from '../older-logs.mjs';

// Before Showdown df367633b the user started its new ability first.
export default function ({ played }) {
  const mon = (species, ability, move) => ({ species, ability, moves: [move] });
  const slow = mon('Slowking', 'Oblivious', 'Skill Swap'), deer = mon('Wyrdeer', 'Intimidate', 'Skill Swap');
  const bird = mon('Flamigo', 'Costar', 'Bulk Up'), dragon = mon('Dragonite', 'Inner Focus', 'Dragon Dance');
  for (const ally of [false, true]) {
    const teams = ally ? [[deer, bird], [{ ...slow, moves: ['Calm Mind'] }, dragon]] : [[slow, bird], [{ ...deer, moves: ['Calm Mind'] }, dragon]];
    const { observed } = played('gen9doublesou', teams, ['team 12', 'team 12'],
      [[`move 1 ${ally ? -2 : 1}, move 1`, 'move 1, move 1']], 0);
    const at = observed.findIndex(line => line.startsWith('|-activate|p1a:') && line.includes('|Skill Swap|'));
    assert(at > 0);
    const old = observed.with(at, observed[at].replace('|Skill Swap|', '|move: Skill Swap|'));
    if (ally) {
      // The ally copies boosts. Neither ability is named in the swap itself.
      const copy = old.findIndex((line, i) => i > at && line.startsWith('|-copyboost|p1a:'));
      assert(copy > at && old[at + 1].startsWith('|-hint|'));
      old.splice(at + 1, 1, ...old.splice(copy, 1));
    } else {
      // The new ability blocks a stat drop during the other one's start.
      assert(old[at + 2].startsWith('|-fail|p2a:'));
    }
    assert.deepEqual(inTodaysLines(old), observed);
  }
}
