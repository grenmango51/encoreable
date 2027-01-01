// One donor feeds three successive occupants. The last heal distinguishes
// maxima that fit the first two. In OU the middle recipient also needs
// an item that the first and last recipients don't hold.
export const battles = [
  ['gen9ou', 64, 96, 112],
  ['gen3ou', 16, 56, 200],
  ['gen3ou', 248, 208, 64, true],
].map(([formatid, hp, other, donor, typed]) => {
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
});
