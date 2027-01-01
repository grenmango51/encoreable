import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const species of ['Zoroark-Hisui', 'Zoroark']) {
    const disguise = species === 'Zoroark' ? 'Gengar' : 'Slowbro';
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Zygarde-10%', ability: 'Aura Break', moves: ['Thousand Waves'], nature: 'Timid', ivs: { atk: 0 } }],
      [{ species, ability: 'Illusion', moves: ['Nasty Plot'], evs: { hp: 252 } },
        { species: disguise, ability: disguise === 'Gengar' ? 'Cursed Body' : 'Regenerator', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1']], 0);
    const today = observed.map(l => l.startsWith('|t:|') ? '|t:|1750000000' : l);
    const at = today.indexOf(`|-activate|p2a: ${disguise}|trapped`);
    assert(at > 0 && today[at + 1].startsWith('|replace|p2a: Zoroark'), today.join('\n'));
    const old = today.toSpliced(at, 1);
    assert.deepEqual(inTodaysLines(today), today);
    assert.deepEqual(inTodaysLines(old), species === 'Zoroark-Hisui' ? today : old);
  }
};
