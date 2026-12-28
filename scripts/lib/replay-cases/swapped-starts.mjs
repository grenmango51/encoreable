import assert from 'node:assert/strict';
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

  // A pre-move check belongs to the next action.
  const game = played('gen9doublesou', [
    [deer, mon('Regigigas', 'Slow Start', 'Double-Edge')],
    [mon('Froslass', 'Cursed Body', 'Confuse Ray'), mon('Slowbro', 'Regenerator', 'Calm Mind')],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1 1', 'move 1 2, move 1']], 0);
  const swap = game.observed.findIndex(l => l.includes('|Skill Swap|||'));
  const early = game.observed.findIndex(l => l === '|-start|p1a: Wyrdeer|ability: Slow Start');
  assert(swap > 0 && game.observed[early + 1].endsWith('|confusion'), game.observed.slice(-17).join('\n'));
  const previous = game.observed.with(swap, game.observed[swap].replace('|Skill Swap|', '|move: Skill Swap|'));
  previous.splice(swap + 1, 1);
  previous.splice(swap + 2, 0, ...previous.splice(early - 1, 1));
  assert.deepEqual(inTodaysLines(previous), game.observed);

  // The next action can also announce its preparation before the move.
  const chilly = played('gen9doublesou', [
    [deer, mon('Whimsicott', 'Prankster', 'Protect')],
    [mon('Landorus-Therian', 'Intimidate', 'Bulk Up'), mon('Slowking', 'Regenerator', 'Chilly Reception'),
      mon('Garchomp', 'Rough Skin', 'Protect')],
  ], ['team 12', 'team 123'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const recent = chilly.observed.map(l => l.startsWith('|t:|') ? '|t:|1720000000' : l);
  const swapAt = recent.findIndex(l => l.includes('|Skill Swap|Intimidate|Intimidate|'));
  const acted = recent.findIndex((l, i) => i > swapAt && l.startsWith('|-ability|p1a: Wyrdeer|'));
  const preparing = recent.findIndex(l => l.endsWith('|Chilly Reception|[premajor]'));
  assert(swapAt > 0 && acted > swapAt && preparing > acted, recent.slice(-18).join('\n'));
  const prior = recent.with(swapAt, recent[swapAt].replace('|Skill Swap|', '|move: Skill Swap|'));
  prior.splice(preparing, 1);
  prior.splice(swapAt + 1, 0, ...prior.splice(acted, preparing - acted));
  assert.deepEqual(inTodaysLines(prior), recent);

  // The user's new ability announces its activation, then its start.
  const { observed } = played('gen9doublesou', [
    [mon('Vaporeon', 'Water Absorb', 'Surf'), { ...mon('Vulpix', 'Flash Fire', 'Tail Whip'), level: 5 }, deer],
    [mon('Slowking', 'Oblivious', 'Calm Mind'), { ...mon('Charmander', 'Blaze', 'Growl'), level: 5 },
      mon('Kingambit', 'Supreme Overlord', 'Swords Dance')],
  ], ['team 123', 'team 123'], [['move 1, move 1', 'move 1, move 1'], ['pass, switch 3', 'pass, switch 3'],
    ['move 1, move 1 2', 'move 1, move 1']], 0);
  const at = observed.findIndex(l => l.includes('|Skill Swap|Supreme Overlord|'));
  const give = observed.indexOf('|-activate|p1b: Wyrdeer|ability: Supreme Overlord', at);
  const take = observed.indexOf('|-ability|p2b: Kingambit|Intimidate|boost', at);
  assert(at > 0 && give > take && take > at);
  const old = observed.with(at, observed[at].replace('|Skill Swap|', '|move: Skill Swap|'));
  old.splice(take, 0, ...old.splice(give, 2));
  assert.deepEqual(inTodaysLines(old), observed);
}
