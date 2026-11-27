import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const mod = { exports: {} };
vm.runInNewContext(appSource, {
  module: mod,
  exports: mod.exports,
  Math,
  Number,
  String,
  Array,
  Object,
  Date,
  Map,
  Set,
  URL,
  console,
});

const {
  escapeHtml,
  sanitizeAssetId,
  resolvePlayer,
  computeAnalytics,
  getPeriodGoals,
  isHomeEvent,
  selectActiveGoalies,
  buildRecapGoals,
} = mod.exports;

test('escapeHtml escapes special HTML characters', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('xss')">&`), '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;');
  assert.equal(sanitizeAssetId('123/../../evil'), '123evil');
});

test('resolvePlayer falls back to lookup full_name when raw names are blank', () => {
  const lookup = { '42': { player_id: '42', first_name: 'Jane', last_name: 'Doe', full_name: 'Jane Doe', team_code: 'TOR' } };
  const resolved = resolvePlayer({ player_id: '42', first_name: '', last_name: '' }, '42', lookup);
  assert.equal(resolved.full_name, 'Jane Doe');
  assert.equal(resolved.team_code, 'TOR');
});

test('computeAnalytics identifies the actual game-winning goal rather than the final goal', () => {
  const game = {
    ID: '10',
    HomeID: '1',
    VisitorID: '2',
    HomeCode: 'TOR',
    VisitorCode: 'MTL',
    HomeGoals: '4',
    VisitorGoals: '2',
    GameStatus: '4',
  };

  const pxp = [
    { event: 'goal', s: 300, team_id: '1', period: '1st', time: '5:00', goal_scorer: { player_id: '101', full_name: 'First Home' } },
    { event: 'goal', s: 600, team_id: '2', period: '1st', time: '10:00', goal_scorer: { player_id: '201', full_name: 'First Vis' } },
    { event: 'goal', s: 1500, team_id: '1', period: '2nd', time: '5:00', goal_scorer: { player_id: '102', full_name: 'Second Home' } },
    { event: 'goal', s: 2500, team_id: '1', period: '3rd', time: '1:40', goal_scorer: { player_id: '103', full_name: 'GWG Scorer' } },
    { event: 'goal', s: 3000, team_id: '2', period: '3rd', time: '10:00', goal_scorer: { player_id: '202', full_name: 'Second Vis' } },
    { event: 'goal', s: 3550, team_id: '1', period: '3rd', time: '19:10', goal_scorer: { player_id: '104', full_name: 'Empty Netter' } },
  ];

  const analytics = computeAnalytics(pxp, game);
  assert.equal(analytics.gwg?.scorerName, 'GWG Scorer');
});

test('computeAnalytics truncates PP segment when PPG ends a minor penalty early', () => {
  const game = { ID: '11', HomeID: '1', VisitorID: '2', HomeCode: 'TOR', VisitorCode: 'MTL', HomeGoals: '1', VisitorGoals: '0', GameStatus: '4' };
  const pxp = [
    { event: 'penalty', s: 600, team_id: '2', minutes: '2' },
    { event: 'goal', s: 645, team_id: '1', power_play: '1', period: '1st', time: '10:45', goal_scorer: { player_id: '101', full_name: 'PP Scorer' } },
  ];

  const analytics = computeAnalytics(pxp, game);
  assert.equal(analytics.ppSegments.length, 1);
  assert.equal(analytics.ppSegments[0].isHomePP, true);
  assert.equal(analytics.ppSegments[0].end, 645);
});

test('computeAnalytics ignores empty shot coordinates instead of treating them as (0,0)', () => {
  const game = { ID: '12', HomeID: '1', VisitorID: '2', HomeCode: 'TOR', VisitorCode: 'MTL', HomeGoals: '0', VisitorGoals: '0', GameStatus: '2' };
  const pxp = [
    { event: 'shot', s: 100, team_id: '1', x_location: '', y_location: '' },
  ];
  const analytics = computeAnalytics(pxp, game);
  assert.equal(analytics.homeXG, '0.1');
});

test('getPeriodGoals preserves 0 and returns null when period is absent', () => {
  assert.equal(getPeriodGoals({ '1st': 0, '4': 0 }, 4), 0);
  assert.equal(getPeriodGoals({ '1st': 1 }, 4), null);
});

test('isHomeEvent prioritizes team_id and falls back to home flag', () => {
  const game = { HomeID: '10', VisitorID: '20' };
  assert.equal(isHomeEvent({ team_id: '10', home: '0' }, game), true);
  assert.equal(isHomeEvent({ team_id: '20', home: '1' }, game), false);
  assert.equal(isHomeEvent({ home: '1' }, game), true);
});

test('computeAnalytics separates 5v5 xG from power-play xG and captures swing before/after WP', () => {
  const game = { ID: '13', HomeID: '1', VisitorID: '2', HomeCode: 'HAM', VisitorCode: 'DET', HomeGoals: '1', VisitorGoals: '0', GameStatus: '4' };
  const pxp = [
    { event: 'shot', s: 100, team_id: '1', x_location: '500', y_location: '150' },
    { event: 'penalty', s: 200, team_id: '2', minutes: '2' },
    { event: 'shot', s: 240, team_id: '1', x_location: '500', y_location: '150' },
    { event: 'goal', s: 260, team_id: '1', period_id: '1', time_formatted: '4:20', power_play: '1', goal_scorer: { player_id: '55', full_name: 'Hannah Bilka' } },
  ];
  const a = computeAnalytics(pxp, game);
  assert.ok(a.home5v5XG > 0 && a.home5v5XG < a.homeXGNum);
  assert.equal(typeof a.topSwing?.beforeWP, 'number');
  assert.equal(typeof a.topSwing?.afterWP, 'number');
});

test('selectActiveGoalies computes GSAx from opponent xG and shots against', () => {
  const rows = selectActiveGoalies(
    [{ player_id: '7', last_name: 'Osborne', shots_against: '21', goals_against: '2', saves: '19' }],
    '1',
    'HAM',
    2.1,
    {}
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sv, 19);
  assert.equal(rows[0].sa, 21);
  assert.ok(Math.abs(rows[0].gsax - 0.1) < 1e-9);
});

test('buildRecapGoals formats running scores, assists, and PP tags', () => {
  const game = { HomeID: '1', VisitorID: '2', HomeCode: 'HAM', VisitorCode: 'DET' };
  const goals = buildRecapGoals(
    {
      goals: [
        {
          period_id: '1',
          time: '18:59',
          team_code: 'DET',
          power_play: '0',
          goal_scorer: { player_id: '10', first_name: 'Jesse', last_name: 'Compher' },
          assists: [{ last_name: 'Juodikis' }, { last_name: 'Bilka' }],
        },
        {
          period_id: '2',
          time: '7:37',
          team_code: 'HAM',
          power_play: '1',
          goal_scorer: { player_id: '20', first_name: 'Sarah', last_name: 'Hustler' },
          assists: [{ last_name: 'Müller' }],
        },
      ],
    },
    [],
    game
  );
  assert.equal(goals[0].scoreText, 'DET 1-0 HAM');
  assert.equal(goals[0].assistText, 'from Juodikis, Bilka');
  assert.equal(goals[0].tag, '');
  assert.equal(goals[1].scoreText, 'DET 1-1 HAM');
  assert.equal(goals[1].tag, 'PP');
});
