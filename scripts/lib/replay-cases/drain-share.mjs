import assert from 'node:assert/strict';
import { inferEVs } from '../inference/evs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const play = (channel, hp = 252, other = 252, def = 4, item = 'Leftovers', iv = 31, move = 'Drain Punch') => played('gen9ou', [
    [{ species: 'Breloom', ability: 'Technician', moves: ['Substitute', move], item, evs: { hp, def: 4 }, ivs: { hp: iv } }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'], item: 'Leftovers', evs: { hp: other, def } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], channel);

  const read = async (game, items) => {
    const playback = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    const known = [game.channel === 1, game.channel === 2];
    return inferEVs({ ...game, known }, playback, {
      fielded: [], candidatesFor: (s, i, field) => items && field === 'item' ? items : [game.sets[s][i][field]],
    });
  };

  // The defender's screen gives the loss. On the attacker's screen the
  // same heal can follow two distinct losses behind a single percentage.
  const losses = new Set();
  for (const channel of [1, 2]) {
    const game = play(channel);
    const hidden = 2 - channel;
    const result = await read(game);
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const rec = result.pokemon.find(p => p.id === `p${hidden + 1}:0`);
    const cut = result.events.find(e => e.what.includes('drain after'))?.cuts.find(c => c.id === rec.id);
    assert(cut?.initialStats.hp && cut.after < cut.before);
    const alternatives = hidden ? [[252, 252, 4], [252, 252, 20], [252, 224, 4]] : [[252], [220], [140]];
    for (const args of alternatives) {
      const other = play(channel, ...args);
      assert.deepEqual(battleLines(other.observed), battleLines(game.observed));
      const [set] = other.sets[hidden];
      assert(rec.contains(set.evs, set.nature, set.ivs));
      const [max, now] = play(2, ...args).observed.filter(l => /^\|(switch|-damage)\|p2a:/.test(l))
        .map(l => Number(l.split('|').at(-1).split('/')[0]));
      losses.add(max - now);
    }
  }
  assert.equal(losses.size, 2);

  // One spread move heals twice. Each loss must come from the right
  // target, and the second heal starts at the HP the first one left.
  const mon = (species, ability, moves, hp, item = 'Leftovers') => ({ species, ability, moves, item, evs: { hp, def: 4 } });
  const spread = (channel, hp) => played('gen9doublesou', [
    [mon('Sinistcha', 'Heatproof', ['Substitute', 'Matcha Gotcha'], hp), mon('Slowking', 'Regenerator', ['Calm Mind'], 252, '')],
    [mon('Hydreigon', 'Levitate', ['Nasty Plot'], 252), mon('Gholdengo', 'Good as Gold', ['Nasty Plot'], 252)],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 1, move 1']], channel);
  for (const channel of [1, 2]) {
    const game = spread(channel, 252);
    const result = await read(game);
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const cuts = result.events.filter(e => e.what.includes('drain after')).flatMap(e => e.cuts);
    assert.deepEqual(cuts.map(c => c.id), channel === 1 ? ['p2:0', 'p2:1'] : ['p1:0', 'p1:0']);
    if (channel === 1) continue;
    assert(cuts[1].initialStats.hp.count < cuts[0].initialStats.hp.count);
    for (let hp = 252; hp >= 180; hp -= 4) {
      const other = spread(channel, hp);
      if (battleLines(other.observed).join('\n') !== battleLines(game.observed).join('\n')) continue;
      const set = other.sets[0][0];
      assert(result.pokemon[0].contains(set.evs, set.nature, set.ivs));
    }
  }

  // The unshown item changes the heal. Both combinations of item
  // and maximum must survive even when the witness uses no item.
  // The damage response and the end-of-turn transfer use different
  // callbacks. Check the unions found by replaying all 95 raw inputs
  // with either item, including the extremes of each item's support.
  for (const [move, other, count, bare, boosted] of [
    ['Drain Punch', 252, 6, [18, 22, 26, 30, 34], [94]],
    ['Leech Seed', 0, 26, [0, 9], [59, 81]],
  ]) {
    const matches = (item, raws) => raws.map(raw =>
      play(2, 4 * Math.max(0, raw - 31), other, 4, item, Math.min(31, raw), move));
    const games = [...matches('', bare), ...matches('Big Root', boosted)];
    const result = await read(games[0], ['', 'Big Root']);
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    const cut = result.events.find(e => e.what.includes('drain after') || e.what.includes('Leech Seed'))?.cuts[0];
    assert.equal(cut?.initialStats.hp.count, count);
    for (const game of games) {
      assert.deepEqual(battleLines(game.observed), battleLines(games[0].observed));
      const set = game.sets[0][0];
      assert(result.pokemon[0].contains(set.evs, set.nature, set.ivs));
    }
  }
};
