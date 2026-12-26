import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { illusionEntrances, setsFromLog } from '../replay-source.mjs';
import { maskTimestamps } from '../protocol.mjs';

export default async ({ played, bench }) => {
  // Two real teams print the same log. First the fast entrant is
  // Zoroark, never revealed, with a slow Lucario on the bench. Then
  // Lucario itself moves first. The hit before either came in stands.
  for (const doubles of [true, false]) {
    const formatid = doubles ? 'gen9championsvgc2026regmd' : 'gen9ou';
    const cap = doubles ? 32 : 252, evs = { hp: cap };
    const attacker = { species: 'Garchomp', ability: 'Rough Skin', evs, moves: ['Iron Head', 'Swords Dance'] };
    const lead = { species: 'Garchomp', ability: 'Rough Skin', evs, moves: ['Swords Dance'], item: 'Sitrus Berry' };
    const fast = { nature: 'Timid', evs: { spe: cap } };
    const user = { species: 'Zoroark-Hisui', ability: 'Illusion', ...fast, moves: ['Nasty Plot'], item: 'Focus Sash' };
    const mask = { species: 'Lucario', ability: 'Inner Focus', nature: 'Quiet', evs, moves: ['Nasty Plot'], item: 'Life Orb' };
    const ally = { species: 'Talonflame', ability: 'Flame Body', evs, moves: ['Swords Dance'] };
    const mate = { species: 'Indeedee-F', ability: 'Psychic Surge', evs, moves: ['Calm Mind'], item: 'Mental Herb' };
    const back = ['Venusaurite', 'Charizardite Y'].map((item, i) => ({ ...bench[i], item }));
    const play = disguised => {
      const actor = disguised ? mask : { ...mask, ...fast };
      return doubles ? played(formatid, [
        [attacker, ally, ...bench], [lead, mate, user, actor, ...back],
      ], ['team 1234', 'team 1234'], [
        ['move 1 1, move 1', 'move 1, move 1'], ['move 2, move 1', disguised ? 'switch 3, move 1' : 'switch 4, move 1'],
        ['move 2, move 1', 'move 1, move 1'],
      ], 1) : played(formatid, [[attacker], [lead, user, actor]], ['team 1', 'team 123'], [
        ['move 1', 'move 1'], ['move 2', disguised ? 'switch 2' : 'switch 3'], ['move 2', 'move 1'],
      ], 1);
    };
    const game = play(true), other = play(false);
    const { observed } = game;
    const index = doubles ? 2 : 1;
    assert.deepEqual(maskTimestamps(observed), maskTimestamps(other.observed));
    assert.equal(illusionEntrances(observed, formatid, 'p2', index).before, 2);
    assert(observed.some(l => l.startsWith('|move|p2a: Lucario|Nasty Plot')));
    assert(!observed.some(l => l.startsWith('|replace|')));
    const infer = game => inferSpreads({ ...game, battleDate: '2026-12-19', known: [true, false], maxTrials: 40,
      sets: [game.sets[0], setsFromLog(game.observed, 'p2', formatid, { standIn: true, channel: 1 }).sets] });
    const result = await infer(game);
    assert(result.complete);
    for (const { sets } of [game, other]) for (const [i, real] of sets[1].entries()) {
      const p = result.pokemon.find(p => p.id === `p2:${i}`);
      assert(p.contains(real.evs, real.nature, real.ivs), p.species);
      if (i === 0) assert(p.spreads < p.from);
      if (i === index + 1) assert(p.seen);
      if (i === index || i === index + 1) assert.equal(p.spreads, p.from);
    }
    if (doubles) {
      // Now the first hit displays Garchomp but breaks Illusion,
      // and the next hits Garchomp itself under the very same name.
      const revealed = played(formatid, [[attacker, ally, ...bench], [lead, mate, user, mask, ...back]],
        ['team 1234', 'team 3241'], [['move 1 1, move 1', 'move 1, move 1'], ['move 1 1, move 1', 'switch 4, move 1']], 1);
      assert.equal(revealed.observed.filter(l => l.startsWith('|-damage|p2a: Garchomp|')).length, 2);
      assert(revealed.observed.some(l => l.startsWith('|replace|p2a: Zoroark|')));
      const reading = await infer(revealed);
      assert(reading.complete);
      for (const [i, real] of revealed.sets[1].entries()) {
        const p = reading.pokemon.find(p => p.id === `p2:${i}`);
        assert(p.contains(real.evs, real.nature), p.species);
        if (i === 0 || i === index) assert(p.spreads < p.from);
      }
    } else {
      // A settled lead, with the possible disguise on the bench, can
      // still rule out an item whose activation never happened.
      const first = await infer(played(formatid, [[attacker], [lead, user, mask]], ['team 1', 'team 123'], [['move 1', 'move 1']], 1));
      assert(first.complete);
      const { items } = first.equipment.get('p2:0');
      assert(items.includes(lead.item));
      assert(!items.includes('Air Balloon'));
    }
  }
};
