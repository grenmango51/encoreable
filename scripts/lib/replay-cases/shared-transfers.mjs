import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { playInput } from '../replay-grade.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// One donor feeds three successive occupants. The last heal distinguishes
// maxima that fit the first two. In OU the middle recipient also needs
// an item that the first and last recipients don't hold.
function shared(formatid, hp, other, donor, typed = false) {
  const old = formatid === 'gen3ou';
  return {
    formatid,
    teams: [
      [{ species: old ? 'Sceptile' : 'Whimsicott', gender: 'M', ability: old ? 'Overgrow' : 'Prankster',
        moves: ['Substitute', 'Leech Seed'], evs: { hp } },
       { species: 'Snorlax', gender: 'M', ability: 'Immunity', moves: ['Protect'], evs: { hp: other }, item: old ? '' : 'Big Root' },
       { species: 'Slowbro', gender: 'M', ability: 'Oblivious', moves: ['Protect'], evs: { hp } }],
      [{ species: 'Forretress', gender: 'M', ability: 'Sturdy', moves: [old ? 'Spikes' : 'Stealth Rock'], evs: { hp: donor } }],
    ],
    lead: old ? ['move 1', 'move 1'] : ['team 123', 'team 1'],
    choices: [...old ? [] : [['move 1', 'move 1']], ['move 2', 'move 1'], ['switch 2', 'move 1'], ['switch 3', 'move 1']],
    guess(sets) {
      for (const set of sets.flat()) {
        set.item = '';
        set.evs.hp = 248;
        // The validator supplies IVs for the guessed move. Even a change
        // to investment alone must score the maximum with those IVs.
        if (typed) {
          set.moves.push('Hidden Power Flying');
          set.boxes.standIns = ['Hidden Power Flying'];
          delete set.ivs;
        }
      }
    },
    maxTrials: 6,
  };
}

export const battles = [
  shared('gen9ou', 64, 96, 112),
  shared('gen3ou', 16, 56, 200),
  shared('gen3ou', 248, 208, 64, true),
];

export default async ({ played, searchReplay }) => {
  // Here the typed move must stay. Neither changing investment alone
  // nor trying each allowed IV at zero investment reaches every maximum.
  for (const [hp, other, donor, spend, iv, seed] of [
    [192, 120, 208, 12, 10, 36422],
    // The donor's team is known. Its exact loss can guide the next
    // two recipients even though the search cannot edit the donor.
    [8, 8, 252, 4, 0, 36401],
  ]) {
    const { teams, lead, choices } = shared('gen3ou', hp, other, donor);
    const user = teams[0][0];
    user.moves.push('Hidden Power Flying');
    user.evs.hp = spend;
    user.ivs = { hp: iv, atk: 30, def: 30, spa: 30, spd: 30 };
    const game = played('gen3ou', teams, lead, choices, 2, '1,2,3,' + seed);
    const sets = structuredClone(game.sets);
    for (const set of sets.flat()) set.level ??= 100;
    sets[0][0].evs.hp = 248;
    delete sets[0][0].ivs;
    const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    const { channels, players, errors } = await playInput(built.inputLog);
    assert.deepEqual(errors, []);
    assert.equal(players[1].team, Teams.pack(game.sets[1]));
    assert(Teams.unpack(players[0].team)[0].moves.includes('Hidden Power Flying'));
    assert(verifiedReplay(game.observed, channels[2], true, channels[-1]).match);
  }
};
