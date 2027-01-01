/** What the one that leaves recovers on its way out is printed before who comes in, so a play that stops there needs the replay's choice. */
export const battles = ({ spare, bench }) => [
  { formatid: 'gen9championsnationaldex', lead: ['team 1', 'team 12'], choices: [['move 1', 'move 1'], ['', 'switch 2'], ['move 2', 'move 1']], most: 4,
    teams: [
      [{ species: 'Tyranitar', ability: 'Unnerve', nature: 'Adamant', evs: { hp: 32, atk: 32 }, moves: ['Pursuit', 'Iron Defense'] }, spare, ...bench],
      [{ species: 'Alomomola', ability: 'Regenerator', item: 'Lum Berry', nature: 'Jolly', evs: { hp: 32, spe: 32 }, moves: ['Flip Turn'] }, { species: 'Blissey', ability: 'Natural Cure', evs: { hp: 32 }, moves: ['Calm Mind'] }, ...bench],
    ],
    guess: ([, [alomomola]]) => Object.assign(alomomola, { item: 'Rocky Helmet' }) },
];
