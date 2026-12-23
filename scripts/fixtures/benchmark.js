// The battles `npm run score` grades the inference on. Every one is a battle
// whose every answer is known: a recording our server ran, a fuzz battle
// played from its number, or a mimic battle - a real public game played again
// with Stat Points we chose. The list is fixed so every run grades the same games
// and its totals mean the same thing. The mimic battles are a sample of real
// play; any other battle is added here only when it catches something no
// battle here catches, with a word on what.
//
// `quick` is the slice an agent runs while it works; `full` is every battle,
// run before a merge. `closed` battles are also graded with no team sheet, from
// each player's screen and, in the full tier, a spectator's; the quick slice
// grades only the closed cases in CLOSED_QUICK. The cases make five tests
// (`TESTS` in `scripts/lib/score-views.mjs`), each graded on its own.

const QUICK = new Set([
  'recordings/local/probes/gen9championsvgc2026regmc-1.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-23.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-302.log.json',
  ...Array.from({ length: 10 }, (_, k) => `fuzz:gen9championsvgc2026regmd:dev:${k + 1}`),
  'fuzz:104', 'fuzz:1005', 'fuzz:1009', 'fuzz:1016',
  'recordings/local/branched/gen9championsvgc2026regmb-199.log.json',
  'mimic:gen9championsvgc2026regmcbo3-2697435503',
  'mimic:gen9championsvgc2026regmcbo3-2710985957',
  'mimic:gen9championsvgc2026regmcbo3-2721660489',
  'mimic:gen9championsvgc2026regmcbo3-2725844217',
  'mimic:gen9championsvgc2026regmdbo3-2730129094',
  'mimic:gen9championsvgc2026regmcbo3-2706771017',
  'mimic:gen9championsvgc2026regmcbo3-2706680632',
  'mimic:gen9championsvgc2026regmcbo3-2706851242',
  'mimic:gen9championsvgc2026regmcbo3-2706949682',
  'mimic:gen9championsvgc2026regmdbo3-2723471021',
  'mimic:gen9championsvgc2026regmdbo3-2723496050',
]);

const TRANSFORM_PROBE = 'recordings/local/probes/gen9championsvgc2026regmd-901.log.json';
const CLOSED = new Set([
  TRANSFORM_PROBE,
  'mimic:gen9championsvgc2026regmdbo3-2723324884',
  'mimic:gen9championsvgc2026regmdbo3-2723148976',
  'mimic:gen9championsvgc2026regmdbo3-2723572696',
  'mimic:gen9championsvgc2026regmdbo3-2723580492',
  'mimic:gen9championsvgc2026regmdbo3-2723402906',
  'mimic:gen9championsvgc2026regmdbo3-2732116941',
  'mimic:gen9championsvgc2026regmdbo3-2732115628',
  'mimic:gen9championsvgc2026regmdbo3-2732134959',
  'mimic:gen9championsvgc2026regmdbo3-2732136599',
  'mimic:gen9championsvgc2026regmdbo3-2732137635',
]);
const CLOSED_QUICK = new Set([
  'fuzz:gen9championsvgc2026regmd:dev:8 p2@p1/closed',
  'mimic:gen9championsvgc2026regmd-2730822192 both@spectator/closed',
  // The cheapest case of each format outside VGC (Champions Doubles OU has none under two minutes).
  'planted:gen3ou:dev:1 p2@p1/closed',
  'planted:gen9ou:dev:1 p2@p1/closed',
  'planted:gen9nationaldex:dev:2 both@spectator/closed',
  'planted:gen9doublesou:dev:4 p1@p2/closed',
  'planted:gen9championsbssregmd:dev:4 p2@p1/closed',
  'fuzz:gen9championsnationaldex:dev:2 p1@p2/closed',
  'planted:gen9championsou:dev:2 p2@p1/closed',
]);

const RECORDINGS = [
  TRANSFORM_PROBE, // a Transform copy flinched with its source's unseen +1 move queued, the source Mega Evolving after the copy
  'recordings/local/probes/gen9championsvgc2026regmc-1.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-12.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-23.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-281.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-295.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-296.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-302.log.json',
  'recordings/local/probes/gen9championsvgc2026regmc-303.log.json',
];

// Generated battles (`replay-plants.mjs`): legal teams drawn from everything
// people run, some items, abilities and moves from outside it, one battle in five up to 60 turns.
// Only the `dev` fold: the held-out audits keep the others.
const generated = (kind, format, count) => Array.from({ length: count }, (_, k) => `${kind}:${format}:dev:${k + 1}`);
const FUZZ = generated('fuzz', 'gen9championsvgc2026regmd', 200);

// The formats outside VGC, whose replays never show a team sheet.
const FORMATS = [
  'gen9championsbssregmd', 'gen9championsou', 'gen9championsdoublesou', 'gen9championsnationaldex',
  'gen9ou', 'gen9nationaldex', 'gen9doublesou', 'gen3ou',
].flatMap(format => [...generated('planted', format, 5), ...generated('fuzz', format, 5)]);
FORMATS.push('planted:gen9ou:dev:1875'); // a Future Sight whose user has left: a trial's Special Attack stayed on it
// Hidden teams a trial search only reaches by changing several things at once, or
// a choice nothing showed: none of these could be rebuilt before 2026-12-23.
FORMATS.push(
  'planted:gen9doublesou:dev:104', 'planted:gen9doublesou:dev:109', 'fuzz:gen9doublesou:dev:110',
  'planted:gen9championsdoublesou:dev:109', 'fuzz:gen9championsdoublesou:dev:101', 'fuzz:gen9championsnationaldex:dev:103',
  'planted:gen9nationaldex:dev:103', 'fuzz:gen9nationaldex:dev:102', 'planted:gen3ou:dev:102',
);

// Mimic battles: 100 game-1s of Reg M-C Bo3 sets uploaded on 2026-10-30
// (`npm run crawl -- --pick 100 --day 2026-10-30`), each in
// recordings/showdown/others-open/.
const MIMIC = [
  'mimic:gen9championsvgc2026regmcbo3-2706771017',
  'mimic:gen9championsvgc2026regmcbo3-2706680632',
  'mimic:gen9championsvgc2026regmcbo3-2706851242',
  'mimic:gen9championsvgc2026regmcbo3-2706949682',
  'mimic:gen9championsvgc2026regmcbo3-2706916493',
  'mimic:gen9championsvgc2026regmcbo3-2706688609',
  'mimic:gen9championsvgc2026regmcbo3-2706544797',
  'mimic:gen9championsvgc2026regmcbo3-2706577848',
  'mimic:gen9championsvgc2026regmcbo3-2707007934',
  'mimic:gen9championsvgc2026regmcbo3-2707023527',
  'mimic:gen9championsvgc2026regmcbo3-2706968287',
  'mimic:gen9championsvgc2026regmcbo3-2706983985',
  'mimic:gen9championsvgc2026regmcbo3-2706727043',
  'mimic:gen9championsvgc2026regmcbo3-2706540958',
  'mimic:gen9championsvgc2026regmcbo3-2706523001',
  'mimic:gen9championsvgc2026regmcbo3-2706985744',
  'mimic:gen9championsvgc2026regmcbo3-2706798245',
  'mimic:gen9championsvgc2026regmcbo3-2706936639',
  'mimic:gen9championsvgc2026regmcbo3-2707018986',
  'mimic:gen9championsvgc2026regmcbo3-2706509511',
  'mimic:gen9championsvgc2026regmcbo3-2706578290',
  'mimic:gen9championsvgc2026regmcbo3-2706991186',
  'mimic:gen9championsvgc2026regmcbo3-2706684409',
  'mimic:gen9championsvgc2026regmcbo3-2706796211',
  'mimic:gen9championsvgc2026regmcbo3-2706723174',
  'mimic:gen9championsvgc2026regmcbo3-2706539114',
  'mimic:gen9championsvgc2026regmcbo3-2706503558',
  'mimic:gen9championsvgc2026regmcbo3-2706717448',
  'mimic:gen9championsvgc2026regmcbo3-2706938927',
  'mimic:gen9championsvgc2026regmcbo3-2706608717',
  'mimic:gen9championsvgc2026regmcbo3-2706916905',
  'mimic:gen9championsvgc2026regmcbo3-2707002371',
  'mimic:gen9championsvgc2026regmcbo3-2706533381',
  'mimic:gen9championsvgc2026regmcbo3-2706961122',
  'mimic:gen9championsvgc2026regmcbo3-2706909653',
  'mimic:gen9championsvgc2026regmcbo3-2706927459',
  'mimic:gen9championsvgc2026regmcbo3-2706962613',
  'mimic:gen9championsvgc2026regmcbo3-2706707161',
  'mimic:gen9championsvgc2026regmcbo3-2706930319',
  'mimic:gen9championsvgc2026regmcbo3-2706794900',
  'mimic:gen9championsvgc2026regmcbo3-2706743441',
  'mimic:gen9championsvgc2026regmcbo3-2706670240',
  'mimic:gen9championsvgc2026regmcbo3-2706817003',
  'mimic:gen9championsvgc2026regmcbo3-2707017405',
  'mimic:gen9championsvgc2026regmcbo3-2706958429',
  'mimic:gen9championsvgc2026regmcbo3-2706780495',
  'mimic:gen9championsvgc2026regmcbo3-2707003882',
  'mimic:gen9championsvgc2026regmcbo3-2706662656',
  'mimic:gen9championsvgc2026regmcbo3-2706966975',
  'mimic:gen9championsvgc2026regmcbo3-2706745137',
  'mimic:gen9championsvgc2026regmcbo3-2706953767',
  'mimic:gen9championsvgc2026regmcbo3-2706943807',
  'mimic:gen9championsvgc2026regmcbo3-2706843884',
  'mimic:gen9championsvgc2026regmcbo3-2706989992',
  'mimic:gen9championsvgc2026regmcbo3-2706758304',
  'mimic:gen9championsvgc2026regmcbo3-2706542953',
  'mimic:gen9championsvgc2026regmcbo3-2706957621',
  'mimic:gen9championsvgc2026regmcbo3-2706960648',
  'mimic:gen9championsvgc2026regmcbo3-2706647431',
  'mimic:gen9championsvgc2026regmcbo3-2706995939',
  'mimic:gen9championsvgc2026regmcbo3-2707009294',
  'mimic:gen9championsvgc2026regmcbo3-2706895711',
  'mimic:gen9championsvgc2026regmcbo3-2706689647',
  'mimic:gen9championsvgc2026regmcbo3-2706850041',
  'mimic:gen9championsvgc2026regmcbo3-2706698546',
  'mimic:gen9championsvgc2026regmcbo3-2706637790',
  'mimic:gen9championsvgc2026regmcbo3-2706780588',
  'mimic:gen9championsvgc2026regmcbo3-2706906590',
  'mimic:gen9championsvgc2026regmcbo3-2706827249',
  'mimic:gen9championsvgc2026regmcbo3-2706584453',
  'mimic:gen9championsvgc2026regmcbo3-2706756200',
  'mimic:gen9championsvgc2026regmcbo3-2706811914',
  'mimic:gen9championsvgc2026regmcbo3-2706956206',
  'mimic:gen9championsvgc2026regmcbo3-2706792032',
  'mimic:gen9championsvgc2026regmcbo3-2706680707',
  'mimic:gen9championsvgc2026regmcbo3-2706999080',
  'mimic:gen9championsvgc2026regmcbo3-2706750121',
  'mimic:gen9championsvgc2026regmcbo3-2706716798',
  'mimic:gen9championsvgc2026regmcbo3-2706513250',
  'mimic:gen9championsvgc2026regmcbo3-2706819244',
  'mimic:gen9championsvgc2026regmcbo3-2707004844',
  'mimic:gen9championsvgc2026regmcbo3-2706771605',
  'mimic:gen9championsvgc2026regmcbo3-2706558323',
  'mimic:gen9championsvgc2026regmcbo3-2706509811',
  'mimic:gen9championsvgc2026regmcbo3-2707012784',
  'mimic:gen9championsvgc2026regmcbo3-2706907659',
  'mimic:gen9championsvgc2026regmcbo3-2706955285',
  'mimic:gen9championsvgc2026regmcbo3-2706776573',
  'mimic:gen9championsvgc2026regmcbo3-2706771294',
  'mimic:gen9championsvgc2026regmcbo3-2706795578',
  'mimic:gen9championsvgc2026regmcbo3-2706767665',
  'mimic:gen9championsvgc2026regmcbo3-2706653207',
  'mimic:gen9championsvgc2026regmcbo3-2706998556',
  'mimic:gen9championsvgc2026regmcbo3-2707006493',
  'mimic:gen9championsvgc2026regmcbo3-2706511879',
  'mimic:gen9championsvgc2026regmcbo3-2707018556',
  'mimic:gen9championsvgc2026regmcbo3-2707014534',
  'mimic:gen9championsvgc2026regmcbo3-2706540698',
  'mimic:gen9championsvgc2026regmcbo3-2707020388',
  'mimic:gen9championsvgc2026regmcbo3-2706560352',
];

// Mimic battles of Reg M-D: 50 game-1s of Bo3 sets uploaded on 2026-12-03, the
// regulation's second day (`npm run crawl -- --pick 50 --day 2026-12-03`), each
// in recordings/showdown/others-open/. The quick slice has two with Commander.
const MIMIC_MD = [
  'mimic:gen9championsvgc2026regmdbo3-2723324884',
  'mimic:gen9championsvgc2026regmdbo3-2723148976',
  'mimic:gen9championsvgc2026regmdbo3-2723572696',
  'mimic:gen9championsvgc2026regmdbo3-2723580492',
  'mimic:gen9championsvgc2026regmdbo3-2723585684',
  'mimic:gen9championsvgc2026regmdbo3-2723402906',
  'mimic:gen9championsvgc2026regmdbo3-2723434176',
  'mimic:gen9championsvgc2026regmdbo3-2723526806',
  'mimic:gen9championsvgc2026regmdbo3-2723632742',
  'mimic:gen9championsvgc2026regmdbo3-2723156102',
  'mimic:gen9championsvgc2026regmdbo3-2723654191',
  'mimic:gen9championsvgc2026regmdbo3-2723398531',
  'mimic:gen9championsvgc2026regmdbo3-2723371513',
  'mimic:gen9championsvgc2026regmdbo3-2723632125',
  'mimic:gen9championsvgc2026regmdbo3-2723304710',
  'mimic:gen9championsvgc2026regmdbo3-2723651992',
  'mimic:gen9championsvgc2026regmdbo3-2723101740',
  'mimic:gen9championsvgc2026regmdbo3-2723473142',
  'mimic:gen9championsvgc2026regmdbo3-2723364436',
  'mimic:gen9championsvgc2026regmdbo3-2723472217',
  'mimic:gen9championsvgc2026regmdbo3-2723497958',
  'mimic:gen9championsvgc2026regmdbo3-2723528941',
  'mimic:gen9championsvgc2026regmdbo3-2723498604',
  'mimic:gen9championsvgc2026regmdbo3-2723651571',
  'mimic:gen9championsvgc2026regmdbo3-2723571083',
  'mimic:gen9championsvgc2026regmdbo3-2723389103',
  'mimic:gen9championsvgc2026regmdbo3-2723387048',
  'mimic:gen9championsvgc2026regmdbo3-2723457617',
  'mimic:gen9championsvgc2026regmdbo3-2723659804',
  'mimic:gen9championsvgc2026regmdbo3-2723377705',
  'mimic:gen9championsvgc2026regmdbo3-2723666036',
  'mimic:gen9championsvgc2026regmdbo3-2723440934',
  'mimic:gen9championsvgc2026regmdbo3-2723091785',
  'mimic:gen9championsvgc2026regmdbo3-2723525551',
  'mimic:gen9championsvgc2026regmdbo3-2723528291',
  'mimic:gen9championsvgc2026regmdbo3-2723131558',
  'mimic:gen9championsvgc2026regmdbo3-2723288676',
  'mimic:gen9championsvgc2026regmdbo3-2723547995',
  'mimic:gen9championsvgc2026regmdbo3-2723344483',
  'mimic:gen9championsvgc2026regmdbo3-2723383805',
  'mimic:gen9championsvgc2026regmdbo3-2723496050',
  'mimic:gen9championsvgc2026regmdbo3-2723412788',
  'mimic:gen9championsvgc2026regmdbo3-2723652694',
  'mimic:gen9championsvgc2026regmdbo3-2723453148',
  'mimic:gen9championsvgc2026regmdbo3-2723412223',
  'mimic:gen9championsvgc2026regmdbo3-2723130677',
  'mimic:gen9championsvgc2026regmdbo3-2723158964',
  'mimic:gen9championsvgc2026regmdbo3-2723277021',
  'mimic:gen9championsvgc2026regmdbo3-2723583298',
  'mimic:gen9championsvgc2026regmdbo3-2723471021',
];

// Reg M-D, 14–18 December 2026. Each day in order, 10 Bo1 then 15 Bo3
// (all game numbers), in ascending SHA-256 order of replay id. At least
// three turns, teams accepted by Showdown, skipping any player or packed team already in this sample.
// The first of each format on the first day goes in the quick slice too.
const DECEMBER = [
  'mimic:gen9championsvgc2026regmd-2729029399',
  'mimic:gen9championsvgc2026regmd-2728891239',
  'mimic:gen9championsvgc2026regmd-2728616376',
  'mimic:gen9championsvgc2026regmd-2728972612',
  'mimic:gen9championsvgc2026regmd-2728638367',
  'mimic:gen9championsvgc2026regmd-2728597021',
  'mimic:gen9championsvgc2026regmd-2728593343',
  'mimic:gen9championsvgc2026regmd-2728957019',
  'mimic:gen9championsvgc2026regmd-2728633567',
  'mimic:gen9championsvgc2026regmd-2728949735',
  'mimic:gen9championsvgc2026regmdbo3-2729079320',
  'mimic:gen9championsvgc2026regmdbo3-2729105904',
  'mimic:gen9championsvgc2026regmdbo3-2729015666',
  'mimic:gen9championsvgc2026regmdbo3-2728883292',
  'mimic:gen9championsvgc2026regmdbo3-2729046802',
  'mimic:gen9championsvgc2026regmdbo3-2728770664',
  'mimic:gen9championsvgc2026regmdbo3-2728776114',
  'mimic:gen9championsvgc2026regmdbo3-2728957127',
  'mimic:gen9championsvgc2026regmdbo3-2729003318',
  'mimic:gen9championsvgc2026regmdbo3-2728817135',
  'mimic:gen9championsvgc2026regmdbo3-2728600423',
  'mimic:gen9championsvgc2026regmdbo3-2728831761',
  'mimic:gen9championsvgc2026regmdbo3-2728663399',
  'mimic:gen9championsvgc2026regmdbo3-2729077957',
  'mimic:gen9championsvgc2026regmdbo3-2728580501',
  'mimic:gen9championsvgc2026regmd-2729163071',
  'mimic:gen9championsvgc2026regmd-2729388687',
  'mimic:gen9championsvgc2026regmd-2729482634',
  'mimic:gen9championsvgc2026regmd-2729313514',
  'mimic:gen9championsvgc2026regmd-2729666052',
  'mimic:gen9championsvgc2026regmd-2729197091',
  'mimic:gen9championsvgc2026regmd-2729580189',
  'mimic:gen9championsvgc2026regmd-2729236572',
  'mimic:gen9championsvgc2026regmd-2729575626',
  'mimic:gen9championsvgc2026regmd-2729391560',
  'mimic:gen9championsvgc2026regmdbo3-2729579763',
  'mimic:gen9championsvgc2026regmdbo3-2729620264',
  'mimic:gen9championsvgc2026regmdbo3-2729425276',
  'mimic:gen9championsvgc2026regmdbo3-2729377711',
  'mimic:gen9championsvgc2026regmdbo3-2729525731',
  'mimic:gen9championsvgc2026regmdbo3-2729439844',
  'mimic:gen9championsvgc2026regmdbo3-2729335659',
  'mimic:gen9championsvgc2026regmdbo3-2729385721',
  'mimic:gen9championsvgc2026regmdbo3-2729211124',
  'mimic:gen9championsvgc2026regmdbo3-2729574696',
  'mimic:gen9championsvgc2026regmdbo3-2729612520',
  'mimic:gen9championsvgc2026regmdbo3-2729539390',
  'mimic:gen9championsvgc2026regmdbo3-2729206787',
  'mimic:gen9championsvgc2026regmdbo3-2729207578',
  'mimic:gen9championsvgc2026regmdbo3-2729626847',
  'mimic:gen9championsvgc2026regmd-2730118670',
  'mimic:gen9championsvgc2026regmd-2729950413',
  'mimic:gen9championsvgc2026regmd-2729755674',
  'mimic:gen9championsvgc2026regmd-2729757692',
  'mimic:gen9championsvgc2026regmd-2729957217',
  'mimic:gen9championsvgc2026regmd-2729767308',
  'mimic:gen9championsvgc2026regmd-2729811293',
  'mimic:gen9championsvgc2026regmd-2729674706',
  'mimic:gen9championsvgc2026regmd-2730109046',
  'mimic:gen9championsvgc2026regmd-2730096986',
  'mimic:gen9championsvgc2026regmdbo3-2729680527',
  'mimic:gen9championsvgc2026regmdbo3-2730050956',
  'mimic:gen9championsvgc2026regmdbo3-2730016065',
  'mimic:gen9championsvgc2026regmdbo3-2729686898',
  'mimic:gen9championsvgc2026regmdbo3-2729943033',
  'mimic:gen9championsvgc2026regmdbo3-2730185812',
  'mimic:gen9championsvgc2026regmdbo3-2730089493',
  'mimic:gen9championsvgc2026regmdbo3-2730194860',
  'mimic:gen9championsvgc2026regmdbo3-2729889075',
  'mimic:gen9championsvgc2026regmdbo3-2730129976',
  'mimic:gen9championsvgc2026regmdbo3-2729682122',
  'mimic:gen9championsvgc2026regmdbo3-2729948365',
  'mimic:gen9championsvgc2026regmdbo3-2730078514',
  'mimic:gen9championsvgc2026regmdbo3-2729684123',
  'mimic:gen9championsvgc2026regmdbo3-2729765402',
  'mimic:gen9championsvgc2026regmd-2730501884',
  'mimic:gen9championsvgc2026regmd-2730342785',
  'mimic:gen9championsvgc2026regmd-2730688388',
  'mimic:gen9championsvgc2026regmd-2730485678',
  'mimic:gen9championsvgc2026regmd-2730677860',
  'mimic:gen9championsvgc2026regmd-2730278220',
  'mimic:gen9championsvgc2026regmd-2730205921',
  'mimic:gen9championsvgc2026regmd-2730310273',
  'mimic:gen9championsvgc2026regmd-2730210365',
  'mimic:gen9championsvgc2026regmd-2730411426',
  'mimic:gen9championsvgc2026regmdbo3-2730689526',
  'mimic:gen9championsvgc2026regmdbo3-2730287461',
  'mimic:gen9championsvgc2026regmdbo3-2730686379',
  'mimic:gen9championsvgc2026regmdbo3-2730698257',
  'mimic:gen9championsvgc2026regmdbo3-2730252562',
  'mimic:gen9championsvgc2026regmdbo3-2730204628',
  'mimic:gen9championsvgc2026regmdbo3-2730594543',
  'mimic:gen9championsvgc2026regmdbo3-2730251133',
  'mimic:gen9championsvgc2026regmdbo3-2730513208',
  'mimic:gen9championsvgc2026regmdbo3-2730204074',
  'mimic:gen9championsvgc2026regmdbo3-2730525175',
  'mimic:gen9championsvgc2026regmdbo3-2730239329',
  'mimic:gen9championsvgc2026regmdbo3-2730538367',
  'mimic:gen9championsvgc2026regmdbo3-2730697151',
  'mimic:gen9championsvgc2026regmdbo3-2730238045',
  'mimic:gen9championsvgc2026regmd-2730773780',
  'mimic:gen9championsvgc2026regmd-2730930014',
  'mimic:gen9championsvgc2026regmd-2730774408',
  'mimic:gen9championsvgc2026regmd-2730985934',
  'mimic:gen9championsvgc2026regmd-2730960546',
  'mimic:gen9championsvgc2026regmd-2731009240',
  'mimic:gen9championsvgc2026regmd-2730822192',
  'mimic:gen9championsvgc2026regmd-2730932943',
  'mimic:gen9championsvgc2026regmd-2730760313',
  'mimic:gen9championsvgc2026regmd-2731228475',
  'mimic:gen9championsvgc2026regmdbo3-2731210825',
  'mimic:gen9championsvgc2026regmdbo3-2730753312',
  'mimic:gen9championsvgc2026regmdbo3-2730955920',
  'mimic:gen9championsvgc2026regmdbo3-2731057138',
  'mimic:gen9championsvgc2026regmdbo3-2731237758',
  'mimic:gen9championsvgc2026regmdbo3-2731119194',
  'mimic:gen9championsvgc2026regmdbo3-2731100351',
  'mimic:gen9championsvgc2026regmdbo3-2731005292',
  'mimic:gen9championsvgc2026regmdbo3-2731198473',
  'mimic:gen9championsvgc2026regmdbo3-2731191322',
  'mimic:gen9championsvgc2026regmdbo3-2730752519',
  'mimic:gen9championsvgc2026regmdbo3-2730853625',
  'mimic:gen9championsvgc2026regmdbo3-2731158478',
  'mimic:gen9championsvgc2026regmdbo3-2731155033',
  'mimic:gen9championsvgc2026regmdbo3-2731143414',
];
QUICK.add(DECEMBER[0]);
QUICK.add(DECEMBER[10]);

// Battles that catch a planted bug no battle above caught (`npm run mutate`,
// sample 270 of seed 1 at 7f44a5f, hunted on fuzz 1001-1030): each named
// with the mutants it catches and how.
const PLANTED = [
  // Sample 270 of seed 4 at 3628fa4: caught only by these two of the old quick slice.
  'recordings/local/branched/gen9championsvgc2026regmb-199.log.json', // evidence.mjs:2033 deleted removes a real spread
  'fuzz:104', // speed.mjs:107 ===→!==: gives up
  'fuzz:1002', // speed.mjs:387 ===→!==, speed.mjs:159 and 163 deleted, speed.mjs:417 ===→!==: keeps more spreads
  'fuzz:1005', // evidence.mjs:1006 ===→!== removes a real spread
  'fuzz:1008', // knowledge.mjs:759 <→<= keeps more spreads; infer.mjs:326 ===→!==, knowledge.mjs:433 + 1→+ 0: keeps more
  'fuzz:1009', // infer.mjs:553, infer.mjs:563 !==→===, infer.mjs:780, knowledge.mjs:782 deleted: gives up; evidence.mjs:676 deleted, knowledge.mjs:433 + 1→+ 0: keeps more
  'fuzz:1012', // speed.mjs:404 deleted, speed.mjs:404 !==→===: crashes; evidence.mjs:3673 deleted: keeps more
  'fuzz:1013', // evidence.mjs:1029 &&→||, evidence.mjs:1086 &&→||: crashes
  'fuzz:1016', // evidence.mjs:751 deleted removes a real spread; evidence.mjs:2396 deleted, evidence.mjs:721 drop !, knowledge.mjs:433 + 1→+ 0: keeps more
  'fuzz:1020', // evidence.mjs:3488 ||→&&, evidence.mjs:3499 deleted, evidence.mjs:252 deleted: gives up
  // Hunted on fuzz 1031-1090 at d2c6742, among the 172 the first hunt left:
  'fuzz:1040', // knowledge.mjs:477 deleted: crashes; speed.mjs:587 deleted, knowledge.mjs:305 deleted remove a real spread; knowledge.mjs:309 deleted: crashes
  'fuzz:1042', // evidence.mjs:3517 drop !: gives up
  // Sample 270 of seed 2 at 9a4c807, its four that only did better hunted on fuzz 1001-1030:
  'fuzz:1001', // evidence.mjs:3652 &&→|| removes a real spread; evidence.mjs:3673 deleted: keeps more
  // and the 171 that changed nothing on the quick slice, hunted on fuzz 1001-1030:
  'fuzz:1007', // knowledge.mjs:679 deleted: crashes
  // and the 162 those left, hunted on fuzz 1031-1090:
  'fuzz:1043', // evidence.mjs:1265 deleted: keeps more spreads
  'fuzz:1054', // infer.mjs:243 true→false: gives up
  'fuzz:1061', // evidence.mjs:161 &&→||, speed.mjs:655 <→<=: remove a real spread
  'fuzz:1070', // evidence.mjs:1780 deleted, evidence.mjs:83 <=→<: remove a real spread
  'fuzz:1086', // knowledge.mjs:632 <→<= keeps more spreads
  // Hunted on fuzz 301-500 at 1d53882:
  'fuzz:307', // evidence.mjs fireEdge full-HP check deleted: removes a real spread
  'fuzz:344', // infer.mjs fallback and build `by` deleted: gives up
  'fuzz:369', // evidence.mjs Damage runEvent inverted: keeps more spreads
  'fuzz:407', // knowledge.mjs closestSpread !kn.keys[k] deleted: gives up
];

// Games a corpus sweep found the rebuild or the inference failing on
// (`npm run score -- --mimic-dir`), each in recordings/showdown/others-open/
// and named with what it exposed.
const SWEPT = [
  // Keep the slow outliers separate from December's independent sample.
  'mimic:gen9championsvgc2026regmcbo3-2710985957', // a non-critical damage probe with another die in base power
  'mimic:gen9championsvgc2026regmdbo3-2731663782', // an earlier Speed tie and a hidden priority together explain a refusal
  'mimic:gen9championsvgc2026regmc-2696088172', // an earlier spread hit hides which move the simulator refused
  'mimic:gen9championsvgc2026regmcbo3-2691984203', // a visible target and a hidden priority both determine the order
  'mimic:gen9championsvgc2026regmcbo3-2693949624', // a recoil mismatch after a knockout and a stat write
  'mimic:gen9championsvgc2026regmcbo3-2701363921', // an ally heals as the last replacement enters
  'mimic:gen9championsvgc2026regmcbo3-2720543885', // the same pair of spreads must fit hits on consecutive turns
  'mimic:gen9championsvgc2026regmcbo3-2721218544', // a weather knockout needs both the order and the HP
  'mimic:gen9championsvgc2026regmc-2720299542', // an actor has left the queue by the time the refusal is seen
  'mimic:gen9championsvgc2026regmdbo3-2725965183', // a damage line in place of an immunity
  'mimic:gen9championsvgc2026regmdbo3-2726604383', // recoil on consecutive hits against a Substitute
  'mimic:gen9championsvgc2026regmdbo3-2728031168', // drain depends on what an earlier hit left
  'mimic:gen9championsvgc2026regmdbo3-2729471310', // the Substitute's own handler calculates the heal
  'mimic:gen9championsvgc2026regmcbo3-2696385809', // mirrored trapping effects and repeated order shuffles
  'mimic:gen9championsvgc2026regmcbo3-2709604032', // an action tie and a named refusal
  'mimic:gen9championsvgc2026regmdbo3-2730996458', // a disguised lead and a drain from a transformed target
  'mimic:smogtours-gen9championsvgc2026regmcbo3-976487', // a power callback reads two speeds over a large damage table
  'mimic:gen9championsvgc2026regmcbo3-2718604690', // successive hits and a poisoned target's end-of-turn heal
  'mimic:gen9championsvgc2026regmcbo3-2721660489', // an outgoing heal followed by the same name in disguise
  'mimic:gen9championsvgc2026regmcbo3-2725844217', // the category is chosen before redirection
  'mimic:gen9championsvgc2026regmdbo3-2723929663', // a freeze changes the status on a terrain heal
  'mimic:gen9championsvgc2026regmdbo3-2730619066', // a terrain heal after a missed poison
  'mimic:gen9championsvgc2026regmcbo3-2691342223', // an unseen choice shifts the first two rolls
  'mimic:gen9championsvgc2026regmcbo3-2697435503', // a heal after a missing status line still rules out full HP
  'mimic:gen9championsvgc2026regmcbo3-2700086573', // an action tie and an earlier duration
  'mimic:gen9championsvgc2026regmcbo3-2720080053', // a hidden choice changes the die after an unwanted secondary
  'mimic:gen9championsvgc2026regmcbo3-2721463505', // a team consistency table too wide to finish
  'mimic:gen9championsvgc2026regmd-2728782324', // a refused choice that the replay names
  'mimic:gen9championsvgc2026regmdbo3-2730129094', // the same pair act in opposite orders after changing forme
  'mimic:gen9championsvgc2026regmcbo3-2693359885', // a late order that earlier sorts constrain
  'mimic:gen9championsvgc2026regmdbo3-2722812798', // many HP histories for a Substitute
  'mimic:gen9championsvgc2026regmdbo3-2723057005', // a double replacement after the two leads exchanged places in the order
  'mimic:gen9championsvgc2026regmdbo3-2723703781', // competing readings of a disguised switch
  'mimic:gen9championsvgc2026regmdbo3-2724401361', // both sides guessed through repeated joint searches
  'mimic:gen9championsvgc2026regmdbo3-2727688736', // a move announced just before its action line
  'mimic:gen9championsvgc2026regmdbo3-2731136986', // a charge target stored through a slot swap
  'mimic:gen9championsvgc2026regmcbo3-2701697350', // 2026-10-20: Acupressure on the partner, a target the rebuild never offered
  'mimic:gen9championsvgc2026regmcbo3-2701439305', // 2026-10-20: a hit to exactly 1 HP with the Focus Sash kept, probed apart from the sash's roll
  'mimic:gen9championsvgc2026regmcbo3-2701411559', // 2026-10-20: a flinched Follow Me found under the first search's dice before the budget ran out
  'mimic:gen9championsvgc2026regmcbo3-2698960530', // 2026-10-15: Dire Claw's status pick, and an HP two hits back
  'mimic:gen9championsvgc2026regmcbo3-2699035058', // 2026-10-15: a Giga Drain through the Substitute an Orthworm's Shed Tail made
  'mimic:gen9championsvgc2026regmcbo3-2708011359', // 2026-11-02: Eelevate's boost after a knockout names Mega Eelektross's highest stat
  'mimic:gen9championsvgc2026regmcbo3-2707900624', // 2026-11-02: a Speed that reorders an earlier turn moves the dice handed on from it
  'mimic:gen9championsvgc2026regmcbo3-2700691516', // 2026-10-18: a Flame Body burn at the cutoff, not an end-of-turn handler's own line
  'mimic:gen9championsvgc2026regmcbo3-2703448982', // 2026-10-23: a Sitrus Berry silent on a knocked-out Incineroar before Revival Blessing
  'mimic:gen9championsvgc2026regmcbo3-2699273348', // 2026-10-16: a switch-in order past a Trace whose copied ability hangs on a die
  'mimic:gen9championsvgc2026regmcbo3-2690914785', // 2026-10-01: the leads' ability order before turn 1, searched by the fallback through turn 1
  'mimic:gen9championsvgc2026regmc-2702579306', // 2026-10-22: next guesses chosen inside the orders the rebuild itself ran in
  'mimic:gen9championsvgc2026regmc-2692932942', // 2026-10-05: a targeted move that Imprison turns into Struggle, written with a target
  'mimic:gen9championsvgc2026regmcbo3-2698084073', // 2026-10-14: a hit on a Transformed Ditto when a pinned guess leaves the stat's owner no spread
  'mimic:gen9championsvgc2026regmcbo3-2696763978', // 2026-10-11: a three-way switch-in where Psychic Surge stayed silent before Grassy Surge and Intimidate
  'mimic:gen9championsvgc2026regmcbo3-2703274968', // 2026-10-23: Grassy Terrain and Leftovers at equal Residual order where subOrder breaks a Speed tie
  'mimic:gen9championsvgc2026regmcbo3-2705400321', // 2026-10-28: an action that already opened before the cutoff, ordered against those behind it
  'mimic:gen9championsvgc2026regmcbo3-2697078591', // 2026-10-12: a verified Residual handler ordered before the handler the replay shows at the cutoff
  'mimic:gen9championsvgc2026regmcbo3-2697644605', // 2026-10-13: a Focus Sash the scaffold fired at the cutoff where the replay printed the hit's HP line directly
  'mimic:gen9championsvgc2026regmcbo3-2698749318', // 2026-10-15: Disguise changing Mimikyu's forme before dealing its eighth of max HP
  'mimic:gen9championsvgc2026regmcbo3-2694740900', // 2026-10-08: a drain heal off a Substitute on a Pokemon whose own HP is shown exactly
  'mimic:gen9championsvgc2026regmcbo3-2691851791', // 2026-10-02: Parabolic Charge's drain narrowed by later exact displays and passed back to its first target
  'mimic:gen9championsvgc2026regmcbo3-2695828443', // 2026-10-09: Beat Up's bench hits read as bands, ending the proof even where the path kept the scaffold's HP
  'mimic:gen9championsvgc2026regmcbo3-2706304976', // 2026-10-29: a second hit on a Shed Tail Substitute ending the proof before its unmodeled break check
  'mimic:gen9championsvgc2026regmc-2704181244', // 2026-10-25: a guess chosen outside scaffoldOrders ending the proof before the turn whose order it reversed
  'mimic:gen9championsvgc2026regmc-2707833650', // 2026-11-01: a Pokemon revived onto the bench by Revival Blessing and sent in later in the same turn
  'mimic:gen9championsvgc2026regmcbo3-2710347095', // 2026-11-07: an Encored Electro Shot carrying the hidden choice's target into the execution turn
  'mimic:gen9championsvgc2026regmcbo3-2708420838', // 2026-11-03: Zoroark switching in for a lead that moves to the back slot Illusion copies
  'mimic:gen9championsvgc2026regmcbo3-2705100409', // 2026-10-26: an earlier draw shifting a same-turn pin onto Sylveon's burn roll
  'mimic:gen9championsvgc2026regmcbo3-2696353204', // 2026-10-11: a flinched Indeedee-F whose unseen Trick Room needs probes left after Rock Slide's dice settle
  'mimic:gen9championsvgc2026regmcbo3-2707163383', // 2026-10-31: Archaludon's Leftovers matched past its earlier Grassy Terrain heal at a Residual cutoff
  'mimic:gen9championsvgc2026regmcbo3-2695573428', // 2026-10-09: flipping Dire Claw's secondary off shifts Poison Touch past Flame Body onto a new ordinal
  'mimic:gen9championsvgc2026regmcbo3-2694712442', // 2026-10-08: flipping both Muddy Water secondaries off reaches Make It Rain's line on fields before its miss settles
  'mimic:gen9championsvgc2026regmcbo3-2705120655', // 2026-10-26: reusing a disputed pair's probe result so Scarf Arbok halves between base and Mega Staraptor
  'mimic:gen9championsvgc2026regmcbo3-2692349682', // 2026-10-04: rebuilding when an earlier actor's Speed on a turn with an unseen choice lets another priority bracket fit
  'mimic:gen9championsvgc2026regmcbo3-2691905905', // 2026-10-02: Mirror Coat fainting Garchomp on an identical split pair still ends the proof at the secret half's index
  'mimic:gen9championsvgc2026regmcbo3-2704070734', // 2026-10-24: Golisopod leaving via end-of-turn Emergency Exit before replacing a fainted partner in the next wave
  'mimic:gen9championsvgc2026regmcbo3-2700875531', // 2026-10-19: a flinched Sneasler's unseen Fake Out speed-tying before Kingambit's Sucker Punch
  'mimic:gen9championsvgc2026regmc-2708661540', // 2026-11-03: Throat Chop blocking Incineroar's unseen Parting Shot behind a flinched Garchomp
  'mimic:gen9championsvgc2026regmcbo3-2702518412', // 2026-10-22: Blaze Delphox into Multiscale Dragonite collapsing equivalent source and target HP states
  'mimic:gen9championsvgc2026regmcbo3-2704557458', // 2026-10-25: recoil off a Substitute an Electroweb wore down two turns before, a die judged against the later turns' dice as they were
  'mimic:gen9championsvgc2026regmcbo3-2712822452', // 2026-11-12: a locked Electro Shot whose charge turn's dice change with its target
  // 2026-12-21: the closed cases that gave up, of 400 unseen games.
  'mimic:gen9championsvgc2026regmdbo3-2732116941', // a move order no surviving Speed allows
  'mimic:gen9championsvgc2026regmdbo3-2732115628', // a switch order no surviving Speed allows
  'mimic:gen9championsvgc2026regmdbo3-2732134959', // a Mega Evolution where the rebuild announces Intimidate
  'mimic:gen9championsvgc2026regmdbo3-2732136599', // a move where the rebuild announces Intimidate
  'mimic:gen9championsvgc2026regmdbo3-2732137635', // a move where the rebuild announces Drizzle
];

// Include explicitly graded synthetic battles outside the benchmark list.
const gradeBattleDate = id => id === TRANSFORM_PROBE ? '2026-12-06'
  : /^(?:fuzz|planted|mimic):/.test(id) ? '2026-12-07' : null;

// Closed team sheets: one Reg M-D game in three, and the first 20 generated battles.
const CLOSED_SAMPLE = new Set([...[...MIMIC_MD, ...DECEMBER].filter((_, k) => k % 3 === 0), ...FUZZ.slice(0, 20)]);

// Closed battles that take a machine an hour or more with neither side known: a
// run cannot wait for them. Take one out once it ends sooner.
const ENDLESS = new Set([
  ...[8, 10].map(n => `fuzz:gen9championsvgc2026regmd:dev:${n}`),
  'mimic:gen9championsvgc2026regmdbo3-2723571083',
]);

const BATTLES = [...RECORDINGS, ...FUZZ, ...MIMIC, ...MIMIC_MD, ...DECEMBER, ...PLANTED, ...SWEPT, ...FORMATS].map(id => ({
  id,
  quick: QUICK.has(id),
  closed: CLOSED.has(id) || CLOSED_SAMPLE.has(id),
  endless: ENDLESS.has(id),
  closedQuick: [...CLOSED_QUICK].filter(key => key.startsWith(`${id} `)).map(key => key.slice(id.length + 1)),
}));

module.exports = { BATTLES, gradeBattleDate };
