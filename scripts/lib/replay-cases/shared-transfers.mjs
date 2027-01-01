// One donor feeds three successive occupants. The last heal distinguishes
// maxima that fit the first two. In OU the middle recipient also needs
// an item that the first and last recipients don't hold.
export const battles = ['gen9ou', 'gen3ou'].map(formatid => {
  const old = formatid === 'gen3ou';
  const [hp, other, donor] = old ? [16, 56, 200] : [64, 96, 112];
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
      }
    },
    maxTrials: 6,
  };
});
