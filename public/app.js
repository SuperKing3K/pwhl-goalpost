let games = [];
let currentGame = null;
let cachedSummary = null;
let cachedPxp = [];
let cachedPreview = null;
let statsSubTab = 'winprob';
let playsFilter = 'all';
let rinkFilter = 'all';
let recapGoalPage = 0;
let pollTimer = null;
let countdownTimer = null;
let firebaseStream = null;
let loadSeq = 0;
let seasonSeq = 0;

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeAssetId(value) {
  return String(value ?? '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function isTruthyFlag(val) {
  return val === '1' || val === 1 || val === true || val === 'true';
}

function isHomeEvent(ev, game) {
  if (!ev || !game) return false;
  const homeId = String(game.HomeID || '').trim();
  const visId = String(game.VisitorID || '').trim();
  const evTeamId = String(ev.team_id ?? '').trim();
  if (homeId && evTeamId) {
    if (evTeamId === homeId) return true;
    if (visId && evTeamId === visId) return false;
  }
  return isTruthyFlag(ev.home);
}

function formatPeriodLabel(pNum) {
  if (pNum === 1) return '1st';
  if (pNum === 2) return '2nd';
  if (pNum === 3) return '3rd';
  if (pNum === 4) return 'OT';
  return `${pNum - 3}OT`;
}

async function fetchFeed(feed, params = {}) {
  const u = new URL('/api/pwhl', window.location.origin);
  u.searchParams.set('feed', feed);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  }
  const res = await fetch(u.toString());
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return res.json();
}

function normalizeGame(raw) {
  const id = String(raw.ID ?? raw.id ?? raw.game_id ?? '').trim();
  const visitorId = String(
    raw.VisitorID ?? raw.visitor_id ?? raw.visiting_team_id ?? raw.visitorTeamId ?? ''
  ).trim();
  const homeId = String(
    raw.HomeID ?? raw.home_id ?? raw.home_team_id ?? raw.homeTeamId ?? ''
  ).trim();
  const visitorCode = raw.VisitorCode ?? raw.visitor_code ?? raw.visiting_team_code ?? 'VIS';
  const homeCode = raw.HomeCode ?? raw.home_code ?? raw.home_team_code ?? 'HOM';
  const visitorNick = raw.VisitorNickname ?? raw.visitor_nickname ?? raw.visiting_team_city ?? visitorCode;
  const homeNick = raw.HomeNickname ?? raw.home_nickname ?? raw.home_team_city ?? homeCode;
  const status = String(raw.GameStatus ?? raw.status ?? (raw.final === '1' ? '4' : '1'));
  const statusStr = raw.GameStatusString ?? raw.game_status ?? (status === '4' ? 'Final' : status === '2' ? 'In Progress' : 'Scheduled');

  return {
    ID: id,
    SeasonID: String(raw.SeasonID ?? raw.season_id ?? '').trim(),
    Date: raw.Date ?? raw.date_played ?? '',
    GameDateISO8601: raw.GameDateISO8601 ?? raw.date_time_played ?? '',
    VisitorID: visitorId,
    HomeID: homeId,
    VisitorCode: visitorCode,
    HomeCode: homeCode,
    VisitorNickname: visitorNick,
    HomeNickname: homeNick,
    VisitorGoals: raw.VisitorGoals ?? raw.visitor_goals ?? raw.visiting_goal_count ?? 0,
    HomeGoals: raw.HomeGoals ?? raw.home_goals ?? raw.home_goal_count ?? 0,
    GameStatus: status,
    GameStatusString: statusStr,
    VenueName: raw.VenueName ?? raw.venue_name ?? '',
    PeriodName: raw.PeriodName ?? '',
    Clock: raw.Clock ?? ''
  };
}

function addSeasonOption(selectEl, sid, label) {
  if (!selectEl || !sid) return;
  const val = `season:${String(sid).trim()}`;
  if ([...selectEl.options].some(o => o.value === val)) return;
  const opt = document.createElement('option');
  opt.value = val;
  opt.textContent = label || `Season ${sid}`;
  selectEl.appendChild(opt);
}

function setRealtimeStatus(connected) {
  const dot = document.getElementById('rtDot');
  if (!dot) return;
  dot.classList.toggle('connected', Boolean(connected));
  dot.title = connected ? 'Firebase Live Feed: Connected' : 'Firebase Live Feed: Disconnected';
  dot.setAttribute('aria-label', connected ? 'Live feed connected' : 'Live feed disconnected');
}

function setupEventListeners() {
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.view));
  });

  document.getElementById('view-stats')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-stats-tab]');
    if (!btn) return;
    statsSubTab = btn.dataset.statsTab;
    renderStats();
  });

  document.getElementById('view-rink')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-rink-filter]');
    if (!btn) return;
    rinkFilter = btn.dataset.rinkFilter;
    renderRink();
  });

  document.getElementById('view-plays')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-plays-filter]');
    if (!btn) return;
    playsFilter = btn.dataset.playsFilter;
    renderPlays();
  });

  document.getElementById('view-recap')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-recap-goal-page]');
    if (!btn || btn.disabled) return;
    if (btn.dataset.recapGoalPage === 'prev') recapGoalPage = Math.max(0, recapGoalPage - 1);
    else if (btn.dataset.recapGoalPage === 'next') recapGoalPage += 1;
    renderRecap();
  });

  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.classList.contains('team-logo')) {
      const fallback = document.createElement('div');
      fallback.className = 'logo-fallback';
      fallback.textContent = img.dataset.fallbackCode || '';
      img.replaceWith(fallback);
    } else if (img.hasAttribute('data-hide-on-error')) {
      img.remove();
    }
  }, true);
}

async function init() {
  setupEventListeners();

  const seasonSelect = document.getElementById('seasonSelect');
  const gameSelect = document.getElementById('gameSelect');

  seasonSelect.addEventListener('change', e => loadSeasonGames(e.target.value));
  gameSelect.addEventListener('change', e => loadGame(String(e.target.value)));

  fetchFeed('seasons').then(sData => {
    const list =
      sData?.SiteKit?.Seasons ||
      sData?.Seasons ||
      sData?.data?.seasons ||
      (Array.isArray(sData) ? sData : []);
    if (Array.isArray(list) && list.length) {
      list.forEach(s => {
        const sid = s.id ?? s.season_id;
        const label = s.season_name ?? s.name ?? s.title ?? `Season ${sid}`;
        addSeasonOption(seasonSelect, sid, label);
      });
    }
  }).catch(() => {});

  await loadSeasonGames('scorebar');
}

async function loadSeasonGames(mode) {
  cleanupTimers();
  const seq = ++seasonSeq;
  const gameSelect = document.getElementById('gameSelect');
  const seasonSelect = document.getElementById('seasonSelect');
  gameSelect.innerHTML = '<option>Loading games...</option>';

  try {
    let rawGames = [];
    if (mode === 'scorebar') {
      const data = await fetchFeed('scorebar');
      if (seq !== seasonSeq) return;
      rawGames = data?.SiteKit?.Scorebar || [];
      const activeSeason = data?.SiteKit?.Parameters?.season_id;
      if (activeSeason) addSeasonOption(seasonSelect, activeSeason, `Season ${activeSeason}`);
    } else {
      const sid = mode.replace('season:', '');
      const data = await fetchFeed('schedule', { season_id: sid });
      if (seq !== seasonSeq) return;
      rawGames = data?.SiteKit?.Schedule || data?.Schedule || [];
    }

    games = rawGames.map(normalizeGame).filter(g => g.ID);
    games.forEach(g => {
      if (g.SeasonID) addSeasonOption(seasonSelect, g.SeasonID, `Season ${g.SeasonID}`);
    });
    gameSelect.innerHTML = '';

    if (!games.length) {
      gameSelect.innerHTML = '<option>No games found</option>';
      document.getElementById('scoreboard').innerHTML = '<div class="empty" style="grid-column:1/-1;">No games available for this selection.</div>';
      document.querySelectorAll('.view').forEach(v => {
        v.innerHTML = '<div class="empty">No game selected.</div>';
      });
      return;
    }

    let defaultIdx = games.findIndex(g => g.GameStatus === '2');
    if (defaultIdx === -1) {
      for (let i = games.length - 1; i >= 0; i--) {
        if (games[i].GameStatus === '4') { defaultIdx = i; break; }
      }
    }
    if (defaultIdx === -1) defaultIdx = 0;

    games.forEach((g, idx) => {
      const opt = document.createElement('option');
      opt.value = g.ID;
      opt.textContent = `${g.Date} — ${g.VisitorCode} @ ${g.HomeCode} (${g.GameStatusString})`;
      if (idx === defaultIdx) opt.selected = true;
      gameSelect.appendChild(opt);
    });

    await loadGame(games[defaultIdx].ID);
  } catch (err) {
    if (seq !== seasonSeq) return;
    console.error(err);
    gameSelect.innerHTML = '<option>Failed to load games</option>';
  }
}

function cleanupTimers() {
  clearInterval(pollTimer);
  clearInterval(countdownTimer);
  pollTimer = null;
  countdownTimer = null;
  if (firebaseStream) {
    firebaseStream.close();
    firebaseStream = null;
  }
  setRealtimeStatus(false);
}

async function checkPregameStart(gameId, seq) {
  try {
    const sumRes = await fetchFeed('gamesummary', { game_id: gameId });
    if (seq !== loadSeq) return;
    const meta = sumRes?.GC?.Gamesummary?.meta;
    if (meta && (String(meta.status) === '2' || String(meta.status) === '4' || meta.final === '1')) {
      currentGame.GameStatus = meta.final === '1' ? '4' : String(meta.status);
      currentGame.GameStatusString = meta.game_status || (currentGame.GameStatus === '4' ? 'Final' : 'In Progress');
      await loadGame(gameId);
    }
  } catch (_) {}
}

async function loadGame(gameId) {
  cleanupTimers();
  const seq = ++loadSeq;
  const targetId = String(gameId);
  currentGame = games.find(g => String(g.ID) === targetId);
  if (!currentGame) return;

  const selectEl = document.getElementById('gameSelect');
  if (selectEl && String(selectEl.value) !== targetId) selectEl.value = targetId;

  cachedSummary = null;
  cachedPxp = [];
  cachedPreview = null;
  recapGoalPage = 0;

  renderHeader(currentGame, seq);
  document.querySelectorAll('.view').forEach(v => {
    v.innerHTML = '<div class="empty">Loading game data...</div>';
  });

  if (currentGame.GameStatus === '1') {
    switchTab('recap');
    try {
      const pv = await fetchFeed('preview', { game_id: targetId });
      if (seq !== loadSeq) return;
      cachedPreview = pv?.GC?.Preview || null;
    } catch (_) {}
    if (seq === loadSeq) {
      renderAllViews();
      pollTimer = setInterval(() => {
        if (!currentGame?.GameDateISO8601) return;
        const startMs = new Date(currentGame.GameDateISO8601).getTime();
        if (!Number.isNaN(startMs) && Date.now() >= startMs - 60000) {
          checkPregameStart(targetId, seq);
        }
      }, 30000);
    }
    return;
  }

  await refreshGameData(targetId, seq);

  if (seq === loadSeq && currentGame.GameStatus === '2') {
    connectFirebase(targetId, seq);
    pollTimer = setInterval(() => refreshGameData(targetId, seq), 45000);
  }
}

function switchTab(name) {
  if (!name) return;
  document.querySelectorAll('.nav-btn').forEach(el => {
    const active = el.dataset.view === name;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.view').forEach(el => {
    el.classList.toggle('active', el.id === `view-${name}`);
  });
}

function buildPlayerLookup(summary) {
  const map = {};
  if (!summary || typeof summary !== 'object') return map;
  const addList = arr => {
    if (!Array.isArray(arr)) return;
    arr.forEach(p => {
      const pid = p?.player_id ?? p?.id;
      if (!pid) return;
      const first = p.first_name || '';
      const last = p.last_name || '';
      const full = p.player_name || p.name || `${first} ${last}`.trim() || `Player #${pid}`;
      map[String(pid)] = {
        player_id: String(pid),
        first_name: first,
        last_name: last || full,
        full_name: full,
        team_code: p.team_code || ''
      };
    });
  };
  addList(summary.visitor_team_lineup?.players);
  addList(summary.home_team_lineup?.players);
  addList(summary.visitor_team_lineup?.goalies);
  addList(summary.home_team_lineup?.goalies);
  addList(summary.three_stars);
  return map;
}

function resolvePlayer(rawObj, playerId, lookup) {
  if (rawObj && typeof rawObj === 'object') {
    const pid = String(rawObj.player_id ?? rawObj.id ?? playerId ?? '');
    const cached = pid ? lookup[pid] : null;
    const trimmed = `${rawObj.first_name || ''} ${rawObj.last_name || ''}`.trim();
    return {
      player_id: pid || cached?.player_id || '',
      first_name: rawObj.first_name ?? cached?.first_name ?? '',
      last_name: rawObj.last_name ?? cached?.last_name ?? '',
      full_name: rawObj.player_name || rawObj.name || trimmed || cached?.full_name || '',
      team_code: rawObj.team_code ?? cached?.team_code ?? ''
    };
  }
  const pid = String(playerId ?? '').trim();
  if (pid && lookup[pid]) return lookup[pid];
  return pid ? { player_id: pid, first_name: '', last_name: `#${pid}`, full_name: `#${pid}`, team_code: '' } : null;
}

function normalizePxpEvents(rawPxp, lookup) {
  if (!Array.isArray(rawPxp)) return [];
  return rawPxp.map(ev => {
    const scorerId = ev.goal_scorer_id ?? ev.scorer_id ?? (ev.event === 'goal' ? ev.player_id : null);
    const shooterId = ev.player_id ?? ev.shooter_id;
    const penPlayerId = ev.player_penalized_id ?? ev.penalized_player_id ?? ev.player_id;
    const hitterId = ev.hitter_id ?? ev.player_id;
    const blockerId = ev.blocker_id ?? ev.player_id;

    return {
      ...ev,
      goal_scorer: resolvePlayer(ev.goal_scorer, scorerId, lookup),
      assist1_player: resolvePlayer(ev.assist1_player, ev.assist1_player_id ?? ev.assist1_id, lookup),
      assist2_player: resolvePlayer(ev.assist2_player, ev.assist2_player_id ?? ev.assist2_id, lookup),
      player: resolvePlayer(ev.player, shooterId, lookup),
      player_penalized_info: resolvePlayer(ev.player_penalized_info, penPlayerId, lookup),
      hitter: resolvePlayer(ev.hitter, hitterId, lookup),
      blocker: resolvePlayer(ev.blocker, blockerId, lookup)
    };
  });
}

async function refreshGameData(gameId, seq = loadSeq) {
  const [sumOutcome, pxpOutcome] = await Promise.allSettled([
    fetchFeed('gamesummary', { game_id: gameId }),
    fetchFeed('pxpverbose', { game_id: gameId })
  ]);
  if (seq !== loadSeq) return;

  if (sumOutcome.status === 'rejected' && pxpOutcome.status === 'rejected') {
    console.error('Data sync error:', sumOutcome.reason, pxpOutcome.reason);
    document.querySelectorAll('.view').forEach(v => {
      v.innerHTML = '<div class="empty">Could not load stats for this game.</div>';
    });
    return;
  }

  if (sumOutcome.status === 'fulfilled') {
    cachedSummary = sumOutcome.value?.GC?.Gamesummary || null;
  }

  const meta = cachedSummary?.meta;
  const metaVis = meta?.visiting_team ?? cachedSummary?.visitor?.team_id;
  const metaHome = meta?.home_team ?? cachedSummary?.home?.team_id;
  if (!currentGame.VisitorID && metaVis) currentGame.VisitorID = String(metaVis);
  if (!currentGame.HomeID && metaHome) currentGame.HomeID = String(metaHome);

  if (meta) {
    if (meta.visiting_goal_count !== undefined) currentGame.VisitorGoals = meta.visiting_goal_count;
    if (meta.home_goal_count !== undefined) currentGame.HomeGoals = meta.home_goal_count;
    if (meta.final === '1' || String(meta.status) === '4') {
      currentGame.GameStatus = '4';
      currentGame.GameStatusString = meta.game_status || 'Final';
      cleanupTimers();
    }
  }

  const lookup = buildPlayerLookup(cachedSummary);
  if (pxpOutcome.status === 'fulfilled') {
    const rawPxp = pxpOutcome.value?.GC?.Pxp ?? pxpOutcome.value?.GC?.Pxpverbose ?? [];
    cachedPxp = normalizePxpEvents(rawPxp, lookup);
  } else {
    cachedPxp = [];
  }

  renderHeader(currentGame, seq);
  renderAllViews();
}

function applyFirebasePayload(raw, gameId, seq) {
  if (!raw || typeof raw !== 'object') return;
  const path = typeof raw.path === 'string' ? raw.path : '/';
  const data = raw.data !== undefined ? raw.data : raw;
  if (data === null || data === undefined) return;

  let patch = {};
  if (path === '/' && typeof data === 'object') {
    patch = data;
  } else if (path !== '/') {
    const key = path.replace(/^\/+/, '').split('/')[0];
    if (key) patch = { [key]: data };
  } else {
    return;
  }

  let goalScored = false;
  if (patch.visitor_goals !== undefined && String(patch.visitor_goals) !== String(currentGame.VisitorGoals)) {
    currentGame.VisitorGoals = patch.visitor_goals;
    goalScored = true;
  }
  if (patch.home_goals !== undefined && String(patch.home_goals) !== String(currentGame.HomeGoals)) {
    currentGame.HomeGoals = patch.home_goals;
    goalScored = true;
  }
  if (patch.period_name || patch.period) {
    currentGame.PeriodName = patch.period_name || `P${patch.period}`;
  }
  if (patch.clock !== undefined) currentGame.Clock = patch.clock;
  if (patch.game_status_string) currentGame.GameStatusString = patch.game_status_string;
  if (patch.game_status !== undefined) {
    const nextStatus = String(patch.game_status);
    if (nextStatus === '4') {
      currentGame.GameStatus = '4';
      cleanupTimers();
      refreshGameData(gameId, seq);
      return;
    }
  }

  renderHeader(currentGame, seq);
  if (goalScored) refreshGameData(gameId, seq);
}

function connectFirebase(gameId, seq = loadSeq) {
  const safeId = sanitizeAssetId(gameId);
  if (!safeId) return;
  const fbUrl = `https://leaguestat-b9523.firebaseio.com/pwhl/${safeId}.json`;
  try {
    firebaseStream = new EventSource(fbUrl);
    firebaseStream.onopen = () => setRealtimeStatus(true);
    const onMsg = e => {
      if (seq !== loadSeq || !e.data || e.data === 'null') return;
      try {
        const raw = JSON.parse(e.data);
        applyFirebasePayload(raw, gameId, seq);
      } catch (_) {}
    };
    firebaseStream.addEventListener('put', onMsg);
    firebaseStream.addEventListener('patch', onMsg);
    firebaseStream.onerror = () => setRealtimeStatus(false);
  } catch (_) {}
}

function logoHtml(teamId, code) {
  const safeId = sanitizeAssetId(teamId);
  const safeCode = escapeHtml(code);
  if (!safeId) return `<div class="logo-fallback">${safeCode}</div>`;
  const src = `https://assets.leaguestat.com/pwhl/logos/${safeId}.png`;
  return `<img class="team-logo" data-fallback-code="${safeCode}" src="${src}" alt="${safeCode}" />`;
}

function renderHeader(g, seq = loadSeq) {
  clearInterval(countdownTimer);
  countdownTimer = null;

  const isLive = g.GameStatus === '2';
  const isPregame = g.GameStatus === '1';
  const vSog = cachedSummary?.shots_on_goal?.visitor?.total;
  const hSog = cachedSummary?.shots_on_goal?.home?.total;

  const clockText = isLive && (g.PeriodName || g.Clock)
    ? `${g.PeriodName || ''} ${g.Clock || ''}`.trim() : '';

  document.getElementById('scoreboard').innerHTML = `
    <div class="team visitor">
      ${logoHtml(g.VisitorID, g.VisitorCode)}
      <div>
        <div class="team-code">${escapeHtml(g.VisitorCode)}</div>
        <div class="team-sub">${escapeHtml(g.VisitorNickname || '')}</div>
      </div>
      ${isPregame ? '' : `<div class="team-score">${escapeHtml(g.VisitorGoals)}</div>`}
    </div>
    <div class="score-box">
      <span class="badge ${isLive ? 'live' : ''}">${escapeHtml(g.GameStatusString)}</span>
      ${isPregame
        ? '<div class="countdown" id="countdown">--:--:--</div>'
        : (vSog !== undefined && hSog !== undefined
          ? `<div class="shots-pill">SHOTS ${escapeHtml(vSog)}-${escapeHtml(hSog)}</div>`
          : '')
      }
      ${clockText ? `<div class="clock-pill">${escapeHtml(clockText)}</div>` : ''}
      ${g.VenueName ? `<div class="team-sub">${escapeHtml(g.VenueName)}</div>` : ''}
    </div>
    <div class="team home">
      ${isPregame ? '' : `<div class="team-score">${escapeHtml(g.HomeGoals)}</div>`}
      <div>
        <div class="team-code">${escapeHtml(g.HomeCode)}</div>
        <div class="team-sub">${escapeHtml(g.HomeNickname || '')}</div>
      </div>
      ${logoHtml(g.HomeID, g.HomeCode)}
    </div>
  `;

  if (isPregame && g.GameDateISO8601) {
    const target = new Date(g.GameDateISO8601).getTime();
    if (!Number.isNaN(target)) {
      const tick = () => {
        if (seq !== loadSeq) return;
        const diff = target - Date.now();
        const el = document.getElementById('countdown');
        if (!el) return;
        if (diff <= 0) {
          el.textContent = 'Puck Drop Soon';
          return;
        }
        const h = String(Math.floor(diff / 3600000)).padStart(2, '0');
        const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
        const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
        el.textContent = `T-${h}:${m}:${s}`;
      };
      tick();
      countdownTimer = setInterval(tick, 1000);
    }
  }
}

function renderAllViews() {
  renderRecap();
  renderScore();
  renderPlays();
  renderPlayers();
  renderStats();
  renderRink();
}

function hasValidCoords(ev) {
  return (
    ev.x_location !== '' && ev.x_location !== null && ev.x_location !== undefined &&
    ev.y_location !== '' && ev.y_location !== null && ev.y_location !== undefined &&
    Number.isFinite(Number(ev.x_location)) && Number.isFinite(Number(ev.y_location))
  );
}

function computeAnalytics(pxp, game) {
  function calcShotXG(ev) {
    if (!hasValidCoords(ev)) return 0.05;
    const x = Number(ev.x_location);
    const y = Number(ev.y_location);
    // LeagueStat period coordinates flip ends, so measure distance to the nearest net.
    const netX = x > 300 ? 545 : 55;
    const dx = Math.abs(netX - x);
    const dy = Math.abs(150 - y);
    const dist = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, Math.max(dx, 1));
    const logit = -0.85 - 0.014 * dist - 0.85 * angle + (ev.quality === '1' || ev.quality === '5' ? 0.55 : 0);
    return Math.max(0.015, Math.min(0.65, 1 / (1 + Math.exp(-logit))));
  }

  function calcHomeWP(scoreDiff, elapsedSec, totalSec, ppDiff) {
    const remFrac = Math.max(0.005, (totalSec - elapsedSec) / totalSec);
    const leverage = 0.72 / Math.sqrt(remFrac);
    const z = (scoreDiff * leverage) + (ppDiff * 0.22);
    return 1 / (1 + Math.exp(-z));
  }

  const maxSec = Math.max(3600, ...pxp.map(e => Number(e.s) || 0));
  let homeGoals = 0, visGoals = 0;
  let homeXG = 0, visXG = 0;
  let home5v5XG = 0, vis5v5XG = 0;
  let homeLowWP = 0.5, homeLowTime = '1st 0:00', homeLowScore = '0-0';
  let visFavTicks = 0, totalTicks = 0;

  const activePens = [];
  const ppSegments = [];
  const goalieXGA = {};
  const pressureBuckets = Array.from({ length: Math.ceil(maxSec / 120) }, () => ({ h: 0, v: 0 }));
  const timeline = [{ s: 0, wp: 0.5 }];
  const swings = [];
  const playerWPA = {};

  const addPlayerWPA = (player, delta) => {
    if (!player || !player.player_id) return;
    const id = String(player.player_id);
    const displayName = player.full_name || `${player.first_name || ''} ${player.last_name || ''}`.trim() || `#${id}`;
    const parts = displayName.split(/\s+/).filter(Boolean);
    const initials = parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`
      : displayName.slice(0, 2).toUpperCase();
    if (!playerWPA[id]) {
      playerWPA[id] = { id, name: displayName, initials, wpa: 0 };
    }
    playerWPA[id].wpa += delta;
  };

  const sorted = [...pxp].sort((a, b) => (Number(a.s) || 0) - (Number(b.s) || 0));

  for (const ev of sorted) {
    const s = Math.min(maxSec, Math.max(0, Number(ev.s) || 0));
    const isHome = isHomeEvent(ev, game);

    for (let i = activePens.length - 1; i >= 0; i--) {
      if (activePens[i].end <= s) activePens.splice(i, 1);
    }

    if (ev.event === 'penalty') {
      const mins = parseFloat(ev.minutes) || 2;
      const end = Math.min(maxSec, s + mins * 60);
      const seg = { isHomePP: !isHome, start: s, end };
      activePens.push({ isHome, end, mins, seg });
      ppSegments.push(seg);
    }

    if (ev.event === 'shot') {
      const xg = calcShotXG(ev);
      const bIdx = Math.min(pressureBuckets.length - 1, Math.floor(s / 120));
      const isEven5v5 = activePens.length === 0 && !isTruthyFlag(ev.empty_net);
      if (isHome) {
        homeXG += xg;
        if (isEven5v5) home5v5XG += xg;
        pressureBuckets[bIdx].h += xg;
      } else {
        visXG += xg;
        if (isEven5v5) vis5v5XG += xg;
        pressureBuckets[bIdx].v += xg;
      }
      const gid = ev.goalie_id ?? ev.player_goalie_id;
      if (gid) {
        goalieXGA[String(gid)] = (goalieXGA[String(gid)] || 0) + xg;
      }
    }

    if (ev.event === 'goal') {
      const ppDiff = activePens.filter(p => !p.isHome).length - activePens.filter(p => p.isHome).length;
      const beforeWP = calcHomeWP(homeGoals - visGoals, s, maxSec, ppDiff);
      if (isHome) homeGoals++; else visGoals++;

      if (isTruthyFlag(ev.power_play)) {
        const idx = activePens.findIndex(p => p.isHome !== isHome && p.mins < 5);
        if (idx !== -1) {
          const [ended] = activePens.splice(idx, 1);
          if (ended.seg && ended.seg.end > s) ended.seg.end = s;
        }
      }

      const newPpDiff = activePens.filter(p => !p.isHome).length - activePens.filter(p => p.isHome).length;
      const afterWP = calcHomeWP(homeGoals - visGoals, s, maxSec, newPpDiff);
      const delta = afterWP - beforeWP;

      timeline.push({ s, wp: beforeWP });
      timeline.push({
        s, wp: afterWP, isGoal: true, isHome, scorer: ev.goal_scorer,
        scoreStr: homeGoals === visGoals ? `${homeGoals}-${visGoals}` : `${isHome ? game.HomeCode : game.VisitorCode} ${visGoals}-${homeGoals}`
      });

      const scorerName = ev.goal_scorer?.full_name
        || `${ev.goal_scorer?.first_name || ''} ${ev.goal_scorer?.last_name || ''}`.trim()
        || 'Unknown';
      const periodNum = Number(ev.period_id);
      const periodText = Number.isFinite(periodNum) && periodNum > 0
        ? formatPeriodLabel(periodNum)
        : (ev.period || `P${ev.period_id || '?'}`);

      swings.push({
        mag: Math.abs(delta), delta, beforeWP, afterWP, isHome,
        homeGoalsAfter: homeGoals,
        visGoalsAfter: visGoals,
        scorerName,
        period: periodText,
        time: ev.time_formatted || ev.time || ''
      });

      const teamDelta = isHome ? delta : -delta;
      addPlayerWPA(ev.goal_scorer, teamDelta * 0.65);
      addPlayerWPA(ev.assist1_player, teamDelta * 0.2);
      addPlayerWPA(ev.assist2_player, teamDelta * 0.15);
    }
  }

  const isFinished = game.GameStatus === '4' || game.GameStatus === '3';
  const finalHome = isFinished ? Number(game.HomeGoals) : homeGoals;
  const finalVis = isFinished ? Number(game.VisitorGoals) : visGoals;
  const homeWon = finalHome > finalVis;
  const visWon = finalVis > finalHome;

  swings.forEach(sw => {
    sw.isGWG = isFinished && (
      (homeWon && sw.isHome && sw.homeGoalsAfter === finalVis + 1) ||
      (visWon && !sw.isHome && sw.visGoalsAfter === finalHome + 1)
    );
  });

  const denseTimeline = [];
  let ptr = 0, curGoalsH = 0, curGoalsV = 0;
  for (let t = 0; t <= maxSec; t += 60) {
    while (ptr < timeline.length && timeline[ptr].s <= t) {
      denseTimeline.push(timeline[ptr]);
      if (timeline[ptr].isGoal) {
        if (timeline[ptr].isHome) curGoalsH++; else curGoalsV++;
      }
      ptr++;
    }
    const tickPpDiff = ppSegments.reduce((acc, seg) => {
      if (t >= seg.start && t < seg.end) return acc + (seg.isHomePP ? 1 : -1);
      return acc;
    }, 0);
    const wp = calcHomeWP(curGoalsH - curGoalsV, t, maxSec, tickPpDiff);
    denseTimeline.push({ s: t, wp });
    if (wp < homeLowWP) {
      homeLowWP = wp;
      const pNum = Math.floor(t / 1200) + 1;
      const m = Math.floor((t % 1200) / 60);
      homeLowTime = `${formatPeriodLabel(pNum)} ${m}:00`;
      homeLowScore = `${game.VisitorCode} ${curGoalsV}-${curGoalsH}`;
    }
    if (wp < 0.5) visFavTicks++;
    totalTicks++;
  }

  if (isFinished && finalHome !== finalVis) {
    denseTimeline.push({ s: maxSec, wp: finalHome > finalVis ? 1 : 0 });
  }

  swings.sort((a, b) => b.mag - a.mag);
  const movers = Object.values(playerWPA).sort((a, b) => b.wpa - a.wpa).slice(0, 3);
  const gwg = swings.find(sw => sw.isGWG) || null;

  return {
    maxSec,
    homeXG: homeXG.toFixed(1),
    visXG: visXG.toFixed(1),
    homeXGNum: homeXG,
    visXGNum: visXG,
    home5v5XG,
    vis5v5XG,
    goalieXGA,
    timeline: denseTimeline, ppSegments, pressureBuckets,
    topSwing: swings[0] || null, homeLowPct: Math.round(homeLowWP * 100),
    homeLowTime, homeLowScore,
    visFavPct: totalTicks ? Math.round((visFavTicks / totalTicks) * 100) : 50,
    movers, gwg,
    excitement: swings.length >= 4 ? 'Top 15%' : swings.length >= 2 ? 'Top 35%' : 'Steady'
  };
}

function buildWinProbChartSvg(a, game, opts = {}) {
  const W = opts.width || 680;
  const H = opts.height || 190;
  const MID = H / 2;
  const vCode = escapeHtml(game.VisitorCode);
  const hCode = escapeHtml(game.HomeCode);

  const pts = a.timeline.map(p => `${((p.s / a.maxSec) * W).toFixed(1)},${(p.wp * H).toFixed(1)}`).join(' ');
  const areaPts = `0,${MID} ${pts} ${W},${MID}`;

  const goalNodes = a.timeline.filter(p => p.isGoal).map(p => {
    const x = Math.min(W - 18, Math.max(18, (p.s / a.maxSec) * W));
    const y = Math.min(H - 18, Math.max(18, p.wp * H));
    const pid = sanitizeAssetId(p.scorer?.player_id);
    const labelY = p.isHome ? Math.min(H - 5, y + 22) : Math.max(11, y - 15);
    return `
      <g>
        <circle cx="${x}" cy="${y}" r="11" fill="#181b24" stroke="#ef4444" stroke-width="2" />
        ${pid ? `<image href="https://assets.leaguestat.com/pwhl/240x240/${pid}.jpg" x="${x - 9.5}" y="${y - 9.5}" width="19" height="19" clip-path="circle(9.5px at 9.5px 9.5px)" />` : ''}
        <text x="${x}" y="${labelY}" text-anchor="middle" fill="#f87171" font-size="9.5" font-weight="800">${escapeHtml(p.scoreStr)}</text>
      </g>
    `;
  }).join('');

  const ppSvgRects = (yHome, yVis) => a.ppSegments.map(seg => {
    const x1 = (seg.start / a.maxSec) * W;
    const w = Math.max(6, ((seg.end - seg.start) / a.maxSec) * W);
    const y = seg.isHomePP ? yHome : yVis;
    const color = seg.isHomePP ? '#ef4444' : '#60a5fa';
    return `<rect x="${x1}" y="${y}" width="${w}" height="4" rx="2" fill="${color}" opacity="0.85" />`;
  }).join('');

  const hasOT = a.maxSec > 3600;
  const div1 = (1200 / a.maxSec) * W;
  const div2 = (2400 / a.maxSec) * W;
  const div3 = hasOT ? (3600 / a.maxSec) * W : null;
  const periodLabels = hasOT
    ? `<span style="width:${(1200 / a.maxSec) * 100}%; text-align:center;">1ST</span><span style="width:${(1200 / a.maxSec) * 100}%; text-align:center;">2ND</span><span style="width:${(1200 / a.maxSec) * 100}%; text-align:center;">3RD</span><span style="flex:1; text-align:center;">OT</span>`
    : '<span>1ST</span><span>2ND</span><span>3RD</span>';

  const chartSvg = `
    <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:auto; display:block; overflow:visible;">
      <line x1="0" y1="${MID}" x2="${W}" y2="${MID}" stroke="#2a2f3d" stroke-width="1" />
      <line x1="${div1}" y1="0" x2="${div1}" y2="${H}" stroke="#2a2f3d" stroke-dasharray="3,3" />
      <line x1="${div2}" y1="0" x2="${div2}" y2="${H}" stroke="#2a2f3d" stroke-dasharray="3,3" />
      ${div3 ? `<line x1="${div3}" y1="0" x2="${div3}" y2="${H}" stroke="#2a2f3d" stroke-dasharray="3,3" />` : ''}
      <text x="6" y="16" fill="#ef4444" font-size="10" font-weight="800">${vCode}</text>
      <text x="6" y="${H - 10}" fill="#ef4444" font-size="10" font-weight="800">${hCode}</text>
      <polygon points="${areaPts}" fill="#ef4444" opacity="0.22" />
      <polyline fill="none" stroke="#ffffff" stroke-width="2" points="${pts}" />
      ${goalNodes}
      ${opts.separatePpStrip ? '' : ppSvgRects(H - 5, 1)}
    </svg>
    <div style="display:flex; justify-content:${hasOT ? 'flex-start' : 'space-around'}; font-size:0.68rem; color:var(--muted); font-weight:800; margin-top:0.35rem;">
      ${periodLabels}
    </div>
  `;

  if (!opts.separatePpStrip) return { chartSvg, ppSvg: '' };

  const ppSvg = `
    <svg viewBox="0 0 ${W} 8" style="width:100%; height:8px; display:block;">
      ${ppSvgRects(2, 2)}
    </svg>
  `;
  return { chartSvg, ppSvg };
}

function renderStats() {
  const el = document.getElementById('view-stats');
  if (!cachedPxp.length) {
    el.innerHTML = '<div class="empty">Play-by-play analytics unavailable for this game.</div>';
    return;
  }

  const a = computeAnalytics(cachedPxp, currentGame);
  const hCode = escapeHtml(currentGame.HomeCode);
  const vCode = escapeHtml(currentGame.VisitorCode);
  const hGoalsNum = Number(currentGame.HomeGoals);
  const vGoalsNum = Number(currentGame.VisitorGoals);
  const isFinished = currentGame.GameStatus === '4' || currentGame.GameStatus === '3';

  if (statsSubTab === 'teamstats') {
    const vSog = Number(cachedSummary?.shots_on_goal?.visitor?.total || 0);
    const hSog = Number(cachedSummary?.shots_on_goal?.home?.total || 0);
    const vHits = cachedPxp.filter(e => e.event === 'hit' && !isHomeEvent(e, currentGame)).length;
    const hHits = cachedPxp.filter(e => e.event === 'hit' && isHomeEvent(e, currentGame)).length;
    const vBlk = cachedPxp.filter(e => e.event === 'blocked_shot' && String(e.blocker_team_id) === String(currentGame.VisitorID)).length;
    const hBlk = cachedPxp.filter(e => e.event === 'blocked_shot' && String(e.blocker_team_id) === String(currentGame.HomeID)).length;
    const vFo = cachedPxp.filter(e => e.event === 'faceoff' && !isTruthyFlag(e.home_win)).length;
    const hFo = cachedPxp.filter(e => e.event === 'faceoff' && isTruthyFlag(e.home_win)).length;

    const bar = (label, vVal, hVal) => {
      const tot = (Number(vVal) + Number(hVal)) || 1;
      const vPct = (Number(vVal) / tot) * 100;
      return `
        <div class="bar-row">
          <div class="bar-labels"><span>${escapeHtml(vVal)}</span><span style="color:var(--muted);">${escapeHtml(label)}</span><span>${escapeHtml(hVal)}</span></div>
          <div class="bar-track">
            <div class="bar-v" style="width:${vPct}%"></div>
            <div class="bar-h" style="width:${100 - vPct}%"></div>
          </div>
        </div>
      `;
    };

    el.innerHTML = `
      <div class="sub-header">
        <span class="team-tag">${vCode}</span>
        <div class="pill-group">
          <button class="pill-btn" data-stats-tab="winprob">WIN PROB</button>
          <button class="pill-btn active" data-stats-tab="teamstats">TEAM STATS</button>
        </div>
        <span class="team-tag">${hCode}</span>
      </div>
      <div class="stat-card" style="padding:1.15rem;">
        ${bar('Expected Goals (xG)', a.visXG, a.homeXG)}
        ${bar('Shots on Goal', vSog, hSog)}
        ${bar('Faceoffs Won', vFo, hFo)}
        ${bar('Hits', vHits, hHits)}
        ${bar('Blocked Shots', vBlk, hBlk)}
      </div>
    `;
    return;
  }

  const { chartSvg } = buildWinProbChartSvg(a, currentGame, { height: 190 });

  const pW = 680, pH = 54, pMid = pH / 2;
  const slotW = pW / Math.max(1, a.pressureBuckets.length);
  const pressureSvg = a.pressureBuckets.map((b, i) => {
    const net = b.v - b.h;
    const barH = Math.min(pMid - 2, Math.abs(net) * 65);
    const y = net >= 0 ? pMid - barH : pMid;
    return `<rect x="${i * slotW + 2}" y="${y}" width="${Math.max(3, slotW - 4)}" height="${Math.max(1, barH)}" fill="#ef4444" opacity="0.85" rx="1" />`;
  }).join('');

  const swing = a.topSwing;
  const swingPct = swing ? `+${Math.round(swing.mag * 100)}%` : '-';
  let outcomeText = '';
  if (hGoalsNum === vGoalsNum) {
    outcomeText = isFinished ? 'Ended tied.' : 'Score is currently tied.';
  } else {
    const leaderCode = hGoalsNum > vGoalsNum ? hCode : vCode;
    outcomeText = isFinished ? `${leaderCode} took the win.` : `${leaderCode} currently leads.`;
  }

  el.innerHTML = `
    <div class="sub-header">
      <span class="team-tag">${hCode}</span>
      <div class="pill-group">
        <button class="pill-btn active" data-stats-tab="winprob">WIN PROB</button>
        <button class="pill-btn" data-stats-tab="teamstats">TEAM STATS</button>
      </div>
      <span class="team-tag">${vCode}</span>
    </div>

    <div class="grid-2-desktop">
      <div>
        ${swing ? `
          <div class="turned-banner">
            <div class="turned-label">WHERE IT TURNED</div>
            <div class="turned-title">${escapeHtml(swing.scorerName)}, ${escapeHtml(swing.period)} ${escapeHtml(swing.time)}</div>
            <div class="turned-sub">Swung win probability by ${swingPct}. ${outcomeText}</div>
          </div>
        ` : ''}

        <div class="chart-box">
          ${chartSvg}
        </div>

        <div class="section-title" style="display:flex; justify-content:space-between;">
          <span>PRESSURE</span>
          <span style="font-weight:600; text-transform:none;">xG per 2 min · ${vCode} up, ${hCode} down</span>
        </div>
        <div class="chart-box" style="padding:0.5rem;">
          <svg viewBox="0 0 ${pW} ${pH}" style="width:100%; height:auto; display:block;">
            <line x1="0" y1="${pMid}" x2="${pW}" y2="${pMid}" stroke="#2a2f3d" stroke-width="1" />
            ${pressureSvg}
          </svg>
        </div>
      </div>

      <div>
        <div class="grid-3" style="grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));">
          <div class="stat-card"><div class="stat-label">EXCITEMENT</div><div class="stat-val">${escapeHtml(a.excitement)}</div><div class="stat-sub">of PWHL games</div></div>
          <div class="stat-card"><div class="stat-label">BIGGEST SWING</div><div class="stat-val red">${swingPct}</div><div class="stat-sub">${swing ? `${escapeHtml(swing.scorerName)} ${escapeHtml(swing.period)} ${escapeHtml(swing.time)}` : '-'}</div></div>
          <div class="stat-card"><div class="stat-label">${hCode} LOW POINT</div><div class="stat-val red">${a.homeLowPct}%</div><div class="stat-sub">${escapeHtml(a.homeLowTime)}, ${escapeHtml(a.homeLowScore)}</div></div>
          <div class="stat-card"><div class="stat-label">CHANCES</div><div class="stat-val red">${escapeHtml(a.homeXG)} · ${escapeHtml(a.visXG)}</div><div class="stat-sub">xG ${hCode} · ${vCode}</div></div>
          <div class="stat-card"><div class="stat-label">${vCode} FAVOURED</div><div class="stat-val red">${a.visFavPct}%</div><div class="stat-sub">of the game</div></div>
          <div class="stat-card"><div class="stat-label">GAME-WINNER</div><div class="stat-val" style="font-size:1.05rem;">${a.gwg ? escapeHtml(a.gwg.scorerName) : '-'}</div><div class="stat-sub">${a.gwg ? `${escapeHtml(a.gwg.period)} ${escapeHtml(a.gwg.time)}` : '-'}</div></div>
        </div>

        ${a.movers.length ? `
          <div class="section-title">BIGGEST MOVERS</div>
          <div class="grid-3" style="grid-template-columns: 1fr;">
            ${a.movers.map(m => `
              <div class="mover-card">
                <div class="avatar">
                  ${sanitizeAssetId(m.id) ? `<img src="https://assets.leaguestat.com/pwhl/240x240/${sanitizeAssetId(m.id)}.jpg" data-hide-on-error alt="" />` : ''}
                  ${escapeHtml(m.initials)}
                </div>
                <div>
                  <div style="font-size:0.84rem; font-weight:800;">${escapeHtml(m.name)}</div>
                  <div style="font-size:0.78rem; font-weight:800; color:var(--accent);">+${Math.max(1, Math.round(m.wpa * 100))}%</div>
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function renderRink() {
  const el = document.getElementById('view-rink');
  const shots = cachedPxp.filter(e => e.event === 'shot' || e.event === 'blocked_shot');
  if (!shots.length) {
    el.innerHTML = '<div class="empty">Shot coordinate map unavailable for this game.</div>';
    return;
  }

  const hasOTShots = shots.some(s => Number(s.period_id) >= 4);
  if (rinkFilter === 'ot' && !hasOTShots) rinkFilter = 'all';

  const filtered = shots.filter(s => {
    if (rinkFilter === 'goals') return s.event === 'shot' && Boolean(s.game_goal_id);
    if (rinkFilter === '1' || rinkFilter === '2' || rinkFilter === '3') return String(s.period_id) === rinkFilter;
    if (rinkFilter === 'ot') return Number(s.period_id) >= 4;
    return true;
  });

  const safeHomeId = sanitizeAssetId(currentGame.HomeID);
  const homeLogoUrl = safeHomeId
    ? `https://assets.leaguestat.com/pwhl/logos/${safeHomeId}.png`
    : '';

  const dots = filtered.map(s => {
    if (!hasValidCoords(s)) return '';
    let x = Number(s.x_location);
    let y = Number(s.y_location);
    const isHome = isHomeEvent(s, currentGame);
    if (!isHome && x > 300) { x = 600 - x; y = 300 - y; }
    if (isHome && x < 300) { x = 600 - x; y = 300 - y; }
    const isGoal = s.event === 'shot' && Boolean(s.game_goal_id);
    const isBlocked = s.event === 'blocked_shot';
    const color = isGoal ? '#10b981' : isHome ? '#ef4444' : '#60a5fa';
    const r = isGoal ? 7 : 4.5;
    const label = escapeHtml(`${s.player?.full_name || s.player?.last_name || ''} (${s.time_formatted || s.time})`);
    return isBlocked
      ? `<text x="${x}" y="${y}" fill="#94a3b8" font-size="10" text-anchor="middle" dominant-baseline="central"><title>${label} - Blocked</title>×</text>`
      : `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" stroke="#0b0d12" stroke-width="1.2" opacity="0.9"><title>${label}</title></circle>`;
  }).join('');

  el.innerHTML = `
    <div class="sub-header">
      <span style="font-size:0.82rem; font-weight:700; color:var(--muted);">
        <span style="color:#60a5fa;">● ${escapeHtml(currentGame.VisitorCode)}</span> &nbsp;
        <span style="color:#ef4444;">● ${escapeHtml(currentGame.HomeCode)}</span> &nbsp;
        <span style="color:#10b981;">● Goal</span> &nbsp;<span>× Block</span>
      </span>
      <div class="pill-group">
        <button class="pill-btn ${rinkFilter === 'all' ? 'active' : ''}" data-rink-filter="all">ALL</button>
        <button class="pill-btn ${rinkFilter === 'goals' ? 'active' : ''}" data-rink-filter="goals">GOALS</button>
        <button class="pill-btn ${rinkFilter === '1' ? 'active' : ''}" data-rink-filter="1">P1</button>
        <button class="pill-btn ${rinkFilter === '2' ? 'active' : ''}" data-rink-filter="2">P2</button>
        <button class="pill-btn ${rinkFilter === '3' ? 'active' : ''}" data-rink-filter="3">P3</button>
        ${hasOTShots ? `<button class="pill-btn ${rinkFilter === 'ot' ? 'active' : ''}" data-rink-filter="ot">OT</button>` : ''}
      </div>
    </div>
    <div class="chart-box" style="padding:0.85rem;">
      <svg viewBox="0 0 600 300" style="width:100%; max-height:62dvh; height:auto; display:block;">
        <rect x="2" y="2" width="596" height="296" rx="56" fill="#13161f" stroke="#334155" stroke-width="2.5" />
        <line x1="300" y1="2" x2="300" y2="298" stroke="#ef4444" stroke-width="2" opacity="0.6" />
        <line x1="210" y1="2" x2="210" y2="298" stroke="#3b82f6" stroke-width="2" opacity="0.5" />
        <line x1="390" y1="2" x2="390" y2="298" stroke="#3b82f6" stroke-width="2" opacity="0.5" />
        <line x1="55" y1="18" x2="55" y2="282" stroke="#ef4444" stroke-width="1.5" opacity="0.5" />
        <line x1="545" y1="18" x2="545" y2="282" stroke="#ef4444" stroke-width="1.5" opacity="0.5" />
        <circle cx="300" cy="150" r="42" fill="none" stroke="#3b82f6" stroke-width="1.5" opacity="0.5" />
        ${homeLogoUrl ? `
          <image
            href="${homeLogoUrl}"
            x="252"
            y="102"
            width="96"
            height="96"
            opacity="0.28"
            preserveAspectRatio="xMidYMid meet"
            style="pointer-events:none;"
          />
        ` : ''}
        <circle cx="300" cy="150" r="4" fill="#3b82f6" opacity="0.75" />
        <circle cx="115" cy="85" r="34" fill="none" stroke="#ef4444" stroke-width="1.2" opacity="0.4" />
        <circle cx="115" cy="215" r="34" fill="none" stroke="#ef4444" stroke-width="1.2" opacity="0.4" />
        <circle cx="485" cy="85" r="34" fill="none" stroke="#ef4444" stroke-width="1.2" opacity="0.4" />
        <circle cx="485" cy="215" r="34" fill="none" stroke="#ef4444" stroke-width="1.2" opacity="0.4" />
        ${dots}
      </svg>
    </div>
  `;
}

function teamCodeFromId(id, game = currentGame) {
  if (!id || !game) return '';
  if (String(id) === String(game.HomeID)) return game.HomeCode;
  if (String(id) === String(game.VisitorID)) return game.VisitorCode;
  return '';
}

function buildPlayerStatsMap(summary) {
  const map = {};
  if (!summary || typeof summary !== 'object') return map;
  const addSkaters = arr => {
    if (!Array.isArray(arr)) return;
    arr.forEach(p => {
      const pid = p?.player_id ?? p?.id;
      if (!pid) return;
      const g = Number(p.goals ?? 0);
      const a = Number(p.assists ?? 0);
      map[String(pid)] = { statLine: `${g}G ${a}A` };
    });
  };
  const addGoalies = arr => {
    if (!Array.isArray(arr)) return;
    arr.forEach(g => {
      const pid = g?.player_id ?? g?.id;
      if (!pid) return;
      const sa = Number(g.shots_against ?? g.shots ?? 0);
      const sv = Number(g.saves ?? Math.max(0, sa - Number(g.goals_against ?? 0)));
      map[String(pid)] = { statLine: `${sv} SV` };
    });
  };
  addSkaters(summary.visitor_team_lineup?.players);
  addSkaters(summary.home_team_lineup?.players);
  addGoalies(summary.visitor_team_lineup?.goalies);
  addGoalies(summary.home_team_lineup?.goalies);
  return map;
}

function selectActiveGoalies(goalies, teamId, teamCode, totalTeamXGA, goalieXGA) {
  if (!Array.isArray(goalies) || !goalies.length) return [];
  const active = goalies.filter(g =>
    Number(g.shots_against ?? g.shots ?? 0) > 0 ||
    Number(g.goals_against ?? 0) > 0 ||
    isTruthyFlag(g.played)
  );
  const chosen = active.length ? active : [goalies[0]];
  const totalTeamSA = chosen.reduce((sum, g) => sum + Number(g.shots_against ?? g.shots ?? 0), 0);

  return chosen.map(g => {
    const pid = String(g.player_id ?? g.id ?? '');
    const sa = Number(g.shots_against ?? g.shots ?? 0);
    const ga = Number(g.goals_against ?? 0);
    const sv = Number(g.saves ?? Math.max(0, sa - ga));
    let xga = pid && goalieXGA[pid] !== undefined ? goalieXGA[pid] : null;
    if (xga === null && totalTeamXGA !== null) {
      xga = totalTeamSA > 0 ? totalTeamXGA * (sa / totalTeamSA) : totalTeamXGA / chosen.length;
    }
    return {
      teamId,
      teamCode,
      lastName: g.last_name || g.player_name || g.name || 'Goalie',
      sv,
      sa,
      gsax: xga !== null ? xga - ga : null
    };
  });
}

function buildRecapGoals(summary, pxp, game) {
  const rawGoals = summary?.goals?.length
    ? summary.goals
    : pxp.filter(e => e.event === 'goal');

  let vCount = 0;
  let hCount = 0;

  return rawGoals.map(g => {
    const isHome = g.team_code
      ? String(g.team_code) === String(game.HomeCode)
      : (g.team_id ? String(g.team_id) === String(game.HomeID) : isTruthyFlag(g.home));
    if (isHome) hCount++; else vCount++;

    const scorerObj = g.goal_scorer || {};
    const scorerPid = sanitizeAssetId(scorerObj.player_id);
    const scorerLast = scorerObj.last_name
      || (scorerObj.full_name ? scorerObj.full_name.split(/\s+/).slice(-1)[0] : '')
      || 'Unknown';
    const initials = [scorerObj.first_name?.[0], scorerObj.last_name?.[0]].filter(Boolean).join('').toUpperCase()
      || scorerLast.slice(0, 2).toUpperCase();

    const assistsList = Array.isArray(g.assists) && g.assists.length
      ? g.assists
      : [g.assist1_player, g.assist2_player].filter(Boolean);
    const assistNames = assistsList
      .map(a => a.last_name || (a.full_name ? a.full_name.split(/\s+/).slice(-1)[0] : '') || '')
      .filter(Boolean);

    const periodNum = Number(g.period_id);
    const periodLabel = Number.isFinite(periodNum) && periodNum > 0
      ? formatPeriodLabel(periodNum)
      : (g.period || `P${g.period_id || '?'}`);

    const typeUpper = String(g.goal_type_name || '').toUpperCase();
    let tag = '';
    if (isTruthyFlag(g.power_play) || typeUpper === 'PP' || typeUpper === 'PPG' || typeUpper.includes('POWER')) tag = 'PP';
    else if (isTruthyFlag(g.short_handed) || typeUpper === 'SH' || typeUpper === 'SHG' || typeUpper.includes('SHORT')) tag = 'SH';
    else if (isTruthyFlag(g.empty_net) || typeUpper === 'EN' || typeUpper === 'ENG' || typeUpper.includes('EMPTY')) tag = 'EN';

    return {
      scorerPid,
      scorerLast,
      initials,
      periodLabel,
      time: g.time_formatted || g.time || '',
      assistText: assistNames.length ? `from ${assistNames.join(', ')}` : 'Unassisted',
      scoreText: `${game.VisitorCode} ${vCount}-${hCount} ${game.HomeCode}`,
      tag
    };
  });
}

function renderRecap() {
  const el = document.getElementById('view-recap');
  if (currentGame.GameStatus === '1') {
    const pv = cachedPreview;
    if (!pv) { el.innerHTML = '<div class="empty">Pregame matchup details unavailable.</div>'; return; }
    const vS = pv.visitor_team_stats || {}, hS = pv.home_team_stats || {};
    el.innerHTML = `
      <div class="section-title">Matchup Comparison</div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Metric</th><th>${escapeHtml(currentGame.VisitorCode)}</th><th>${escapeHtml(currentGame.HomeCode)}</th></tr></thead>
          <tbody>
            <tr><td>Record</td><td>${escapeHtml(vS.record || '-')}</td><td>${escapeHtml(hS.record || '-')}</td></tr>
            <tr><td>Power Play %</td><td>${vS.power_play_pct ? `${escapeHtml(vS.power_play_pct)}%` : '-'}</td><td>${hS.power_play_pct ? `${escapeHtml(hS.power_play_pct)}%` : '-'}</td></tr>
            <tr><td>Penalty Kill %</td><td>${vS.penalty_kill_pct ? `${escapeHtml(vS.penalty_kill_pct)}%` : '-'}</td><td>${hS.penalty_kill_pct ? `${escapeHtml(hS.penalty_kill_pct)}%` : '-'}</td></tr>
          </tbody>
        </table>
      </div>
    `;
    return;
  }

  if (!cachedSummary && !cachedPxp.length) {
    el.innerHTML = '<div class="empty">Game recap unavailable for this matchup.</div>';
    return;
  }

  const a = cachedPxp.length ? computeAnalytics(cachedPxp, currentGame) : null;
  const hCode = escapeHtml(currentGame.HomeCode);
  const vCode = escapeHtml(currentGame.VisitorCode);
  const hGoalsNum = Number(currentGame.HomeGoals);
  const vGoalsNum = Number(currentGame.VisitorGoals);
  const isFinished = currentGame.GameStatus === '4' || currentGame.GameStatus === '3';

  let swingTitle = 'No major swings yet';
  let swingSub = 'Win probability updates as goals are scored.';
  if (a?.topSwing) {
    const sw = a.topSwing;
    const fromPct = Math.round((sw.isHome ? sw.beforeWP : 1 - sw.beforeWP) * 100);
    const toPct = Math.round((sw.isHome ? sw.afterWP : 1 - sw.afterWP) * 100);
    const swingTeam = sw.isHome ? hCode : vCode;
    let outcome = '';
    if (hGoalsNum === vGoalsNum) {
      outcome = isFinished ? 'Ended tied.' : 'Score is tied.';
    } else {
      const winnerCode = hGoalsNum > vGoalsNum ? hCode : vCode;
      if (!isFinished) outcome = `${winnerCode} leads.`;
      else outcome = winnerCode !== swingTeam ? `${winnerCode} still won it.` : `${winnerCode} won it.`;
    }
    swingTitle = `${escapeHtml(sw.scorerName)}, ${escapeHtml(sw.period)} ${escapeHtml(sw.time)}`;
    swingSub = `Took ${swingTeam} from ${fromPct}% to ${toPct}%. ${outcome}`;
  }

  const chartParts = a ? buildWinProbChartSvg(a, currentGame, { height: 245, separatePpStrip: true }) : null;

  const stars = (cachedSummary?.three_stars || []).slice(0, 3);
  const starStats = buildPlayerStatsMap(cachedSummary);

  const goalieRows = [
    ...selectActiveGoalies(
      cachedSummary?.visitor_team_lineup?.goalies,
      currentGame.VisitorID,
      currentGame.VisitorCode,
      a ? a.homeXGNum : null,
      a ? a.goalieXGA : {}
    ),
    ...selectActiveGoalies(
      cachedSummary?.home_team_lineup?.goalies,
      currentGame.HomeID,
      currentGame.HomeCode,
      a ? a.visXGNum : null,
      a ? a.goalieXGA : {}
    )
  ];

  const v5v5 = a ? a.vis5v5XG : 0;
  const h5v5 = a ? a.home5v5XG : 0;
  const tot5v5 = v5v5 + h5v5;
  const v5v5Pct = tot5v5 > 0 ? Math.round((v5v5 / tot5v5) * 100) : 50;
  const h5v5Pct = 100 - v5v5Pct;
  const xgShareLabel = tot5v5 > 0
    ? `${v5v5Pct >= h5v5Pct ? vCode : hCode} ${Math.max(v5v5Pct, h5v5Pct)}%`
    : 'EVEN';

  const allGoals = buildRecapGoals(cachedSummary, cachedPxp, currentGame);
  const pageSize = 4;
  const maxPage = Math.max(0, Math.ceil(allGoals.length / pageSize) - 1);
  if (recapGoalPage > maxPage) recapGoalPage = maxPage;
  const startIdx = recapGoalPage * pageSize;
  const pageGoals = allGoals.slice(startIdx, startIdx + pageSize);
  const rangeText = allGoals.length
    ? `${startIdx + 1} - ${startIdx + pageGoals.length} OF ${allGoals.length}`
    : '0 OF 0';

  el.innerHTML = `
    <div class="recap-grid">
      <div class="recap-col">
        <div class="recap-callout">
          <div class="recap-callout-title">${swingTitle}</div>
          <div class="recap-callout-sub">${swingSub}</div>
        </div>
        <div class="recap-chart-head">
          <span>HOW IT SWUNG</span>
          <span>${vCode} WIN CHANCE</span>
        </div>
        <div class="recap-chart-card">
          ${chartParts ? `
            <div>${chartParts.chartSvg}</div>
            <div class="pp-strip">
              <span class="pp-strip-label">PP</span>
              <div>${chartParts.ppSvg}</div>
            </div>
          ` : '<div class="empty">Play-by-play win probability unavailable.</div>'}
        </div>
      </div>

      <div class="recap-col">
        ${stars.length ? `
          <div class="stars-row">
            ${stars.map((st, idx) => {
              const pid = sanitizeAssetId(st.player_id);
              const last = st.last_name || st.full_name || 'Player';
              const initials = [st.first_name?.[0], st.last_name?.[0]].filter(Boolean).join('').toUpperCase() || last.slice(0, 2).toUpperCase();
              const statLine = (pid && starStats[pid]?.statLine) || st.team_code || teamCodeFromId(st.team_id) || '';
              return `
                <div class="star-card">
                  <span class="star-rank">${'★'.repeat(idx + 1)}</span>
                  <div class="star-avatar">
                    ${pid ? `<img src="https://assets.leaguestat.com/pwhl/240x240/${pid}.jpg" data-hide-on-error alt="" />` : ''}
                    ${escapeHtml(initials)}
                  </div>
                  <div class="star-name">${escapeHtml(last)}</div>
                  <div class="star-stat">${escapeHtml(statLine)}</div>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}

        ${goalieRows.length ? `
          <div class="recap-card">
            <div class="recap-card-head">
              <span>GOALIES</span>
              <span>VS EXPECTED</span>
            </div>
            ${goalieRows.map(gr => `
              <div class="goalie-row">
                <div class="goalie-info">
                  ${logoHtml(gr.teamId, gr.teamCode)}
                  <span>${escapeHtml(gr.lastName)}</span>
                </div>
                <div class="goalie-metrics">
                  <span class="goalie-saves">${gr.sv}/${gr.sa}</span>
                  ${gr.gsax !== null
                    ? `<span class="goalie-gsax ${gr.gsax >= 0 ? 'pos' : 'neg'}">${gr.gsax >= 0 ? '+' : ''}${gr.gsax.toFixed(1)}</span>`
                    : '<span class="goalie-gsax">-</span>'}
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <div class="recap-card">
          <div class="recap-card-head">
            <span>5V5 XG</span>
            <span>${xgShareLabel}</span>
          </div>
          <div class="xg-bar-track">
            <div class="xg-bar-v" style="width:${v5v5Pct}%"></div>
            <div class="xg-bar-h" style="width:${h5v5Pct}%"></div>
          </div>
          <div class="xg-vals">
            <span>${a ? v5v5.toFixed(2) : '-'}</span>
            <span>${a ? h5v5.toFixed(2) : '-'}</span>
          </div>
        </div>

        <div class="recap-card goals-card">
          <div class="recap-card-head">
            <span>GOALS</span>
            <div class="goals-pager">
              <span>${rangeText}</span>
              ${allGoals.length > pageSize ? `
                <button class="pager-btn" data-recap-goal-page="prev" aria-label="Previous goals" ${recapGoalPage === 0 ? 'disabled' : ''}>▲</button>
                <button class="pager-btn" data-recap-goal-page="next" aria-label="Next goals" ${recapGoalPage >= maxPage ? 'disabled' : ''}>▼</button>
              ` : ''}
            </div>
          </div>
          ${pageGoals.length ? pageGoals.map(gl => `
            <div class="goal-item">
              <div class="goal-left">
                <div class="goal-avatar">
                  ${gl.scorerPid ? `<img src="https://assets.leaguestat.com/pwhl/240x240/${gl.scorerPid}.jpg" data-hide-on-error alt="" />` : ''}
                  ${escapeHtml(gl.initials)}
                </div>
                <div style="min-width:0;">
                  <div class="goal-main"><strong>${escapeHtml(gl.scorerLast)}</strong> · <span style="color:var(--muted);">${escapeHtml(gl.periodLabel)} ${escapeHtml(gl.time)}</span></div>
                  <div class="goal-assists">${escapeHtml(gl.assistText)}</div>
                </div>
              </div>
              <div class="goal-right">
                <span>${escapeHtml(gl.scoreText)}</span>
                ${gl.tag ? `<span class="goal-tag">${escapeHtml(gl.tag)}</span>` : ''}
              </div>
            </div>
          `).join('') : '<div class="empty" style="padding:1rem 0;">No goals recorded.</div>'}
        </div>
      </div>
    </div>
  `;
}

function getPeriodGoals(sideObj, pNum) {
  if (!sideObj) return null;
  const ord = pNum === 1 ? '1st' : pNum === 2 ? '2nd' : pNum === 3 ? '3rd' : pNum === 4 ? 'OT' : pNum === 5 ? 'SO' : `${pNum}th`;
  const val = sideObj[pNum] ?? sideObj[String(pNum)] ?? sideObj[ord];
  return val === undefined || val === null || val === '' ? null : val;
}

function renderScore() {
  const el = document.getElementById('view-score');
  const gs = cachedSummary;
  if (!gs) { el.innerHTML = '<div class="empty">Box score unavailable for this game.</div>'; return; }
  const pens = gs.penalties || [];

  const vGoalsByP = gs.goals_by_period?.visitor;
  const hGoalsByP = gs.goals_by_period?.home;
  const vOt = getPeriodGoals(vGoalsByP, 4);
  const hOt = getPeriodGoals(hGoalsByP, 4);
  const vSo = getPeriodGoals(vGoalsByP, 5);
  const hSo = getPeriodGoals(hGoalsByP, 5);
  const hasSO = vSo !== null || hSo !== null;

  el.innerHTML = `
    <div class="section-title">Line Score</div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Team</th><th>1</th><th>2</th><th>3</th><th>OT</th>${hasSO ? '<th>SO</th>' : ''}<th>SOG</th><th>Total</th></tr></thead>
        <tbody>
          <tr>
            <td><strong>${escapeHtml(currentGame.VisitorCode)}</strong></td>
            <td>${escapeHtml(getPeriodGoals(vGoalsByP, 1) ?? 0)}</td>
            <td>${escapeHtml(getPeriodGoals(vGoalsByP, 2) ?? 0)}</td>
            <td>${escapeHtml(getPeriodGoals(vGoalsByP, 3) ?? 0)}</td>
            <td>${escapeHtml(vOt ?? '-')}</td>
            ${hasSO ? `<td>${escapeHtml(vSo ?? '-')}</td>` : ''}
            <td>${escapeHtml(gs.shots_on_goal?.visitor?.total ?? 0)}</td>
            <td><strong>${escapeHtml(currentGame.VisitorGoals)}</strong></td>
          </tr>
          <tr>
            <td><strong>${escapeHtml(currentGame.HomeCode)}</strong></td>
            <td>${escapeHtml(getPeriodGoals(hGoalsByP, 1) ?? 0)}</td>
            <td>${escapeHtml(getPeriodGoals(hGoalsByP, 2) ?? 0)}</td>
            <td>${escapeHtml(getPeriodGoals(hGoalsByP, 3) ?? 0)}</td>
            <td>${escapeHtml(hOt ?? '-')}</td>
            ${hasSO ? `<td>${escapeHtml(hSo ?? '-')}</td>` : ''}
            <td>${escapeHtml(gs.shots_on_goal?.home?.total ?? 0)}</td>
            <td><strong>${escapeHtml(currentGame.HomeGoals)}</strong></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="section-title">Penalties</div>
    ${pens.length ? pens.map(p => {
      const periodLabel = p.period_id ? `P${p.period_id}` : (p.period || '');
      const timeLabel = p.time_off_formatted || p.time || '';
      const penTeam = p.team_code
        || p.player_penalized_info?.team_code
        || teamCodeFromId(p.team_id)
        || (isTruthyFlag(p.home) ? currentGame.HomeCode : p.home === '0' || p.home === 0 ? currentGame.VisitorCode : '');
      const skater = p.player_penalized_info?.full_name
        || [p.player_penalized_info?.first_name, p.player_penalized_info?.last_name].filter(Boolean).join(' ')
        || p.player_penalized_info?.last_name
        || 'Unknown';
      const desc = p.lang_penalty_description || p.penalty_description || p.description || 'Penalty';
      const mins = p.minutes_formatted || (p.minutes ? `${p.minutes}:00` : '');

      return `
        <div class="event event-pen">
          <div class="event-time">${escapeHtml([periodLabel, timeLabel].filter(Boolean).join(' ') || '-')}</div>
          <div>
            ${penTeam ? `<strong>${escapeHtml(penTeam)}:</strong> ` : ''}
            ${escapeHtml(skater)} — ${escapeHtml(desc)}${mins ? ` (${escapeHtml(mins)})` : ''}
          </div>
        </div>
      `;
    }).join('') : '<div class="empty">No penalties called.</div>'}
  `;
}

function renderPlays() {
  const el = document.getElementById('view-plays');
  if (!cachedPxp.length) { el.innerHTML = '<div class="empty">Play-by-play unavailable for this game.</div>'; return; }
  const list = [...cachedPxp].reverse().filter(ev => {
    if (playsFilter === 'goals') return ev.event === 'goal';
    if (playsFilter === 'penalties') return ev.event === 'penalty';
    if (playsFilter === 'shots') return ev.event === 'shot';
    return ['goal', 'penalty', 'shot', 'hit', 'faceoff'].includes(ev.event);
  }).slice(0, 100);

  el.innerHTML = `
    <div class="sub-header">
      <span class="section-title" style="margin:0;">Play-by-Play Log</span>
      <div class="pill-group">
        <button class="pill-btn ${playsFilter === 'all' ? 'active' : ''}" data-plays-filter="all">ALL</button>
        <button class="pill-btn ${playsFilter === 'goals' ? 'active' : ''}" data-plays-filter="goals">GOALS</button>
        <button class="pill-btn ${playsFilter === 'penalties' ? 'active' : ''}" data-plays-filter="penalties">PENALTIES</button>
        <button class="pill-btn ${playsFilter === 'shots' ? 'active' : ''}" data-plays-filter="shots">SHOTS</button>
      </div>
    </div>
    ${list.map(ev => {
      const isGoal = ev.event === 'goal', isPen = ev.event === 'penalty';
      let text = '';
      if (isGoal) {
        const gTeam = ev.goal_scorer?.team_code || ev.team_code || teamCodeFromId(ev.team_id) || '';
        const gName = ev.goal_scorer?.full_name || [ev.goal_scorer?.first_name, ev.goal_scorer?.last_name].filter(Boolean).join(' ') || ev.goal_scorer?.last_name || 'Unknown';
        text = `<strong>GOAL${gTeam ? ` (${escapeHtml(gTeam)})` : ''}:</strong> ${escapeHtml(gName)}`;
      } else if (isPen) {
        const pTeam = ev.player_penalized_info?.team_code || ev.team_code || teamCodeFromId(ev.team_id) || '';
        const pName = ev.player_penalized_info?.full_name || ev.player_penalized_info?.last_name || 'Unknown';
        text = `<strong>PENALTY${pTeam ? ` (${escapeHtml(pTeam)})` : ''}:</strong> ${escapeHtml(pName)} — ${escapeHtml(ev.lang_penalty_description || '')}`;
      } else if (ev.event === 'shot') {
        const sTeam = ev.player?.team_code || teamCodeFromId(ev.team_id) || '';
        text = `Shot${sTeam ? ` (${escapeHtml(sTeam)})` : ''}: ${escapeHtml(ev.player?.full_name || ev.player?.last_name || '')} (${escapeHtml(ev.shot_quality_description || 'On net')})`;
      } else if (ev.event === 'hit') {
        const hTeam = ev.hitter?.team_code || teamCodeFromId(ev.team_id) || '';
        text = `Hit${hTeam ? ` (${escapeHtml(hTeam)})` : ''}: ${escapeHtml(ev.hitter?.full_name || ev.hitter?.last_name || '')}`;
      } else if (ev.event === 'faceoff') {
        const foWinner = isTruthyFlag(ev.home_win) ? (ev.player_home?.last_name || '') : (ev.player_visitor?.last_name || '');
        text = `Faceoff won by ${escapeHtml(foWinner)}`;
      }
      return `<div class="event ${isGoal ? 'event-goal' : isPen ? 'event-pen' : ''}"><div class="event-time">P${escapeHtml(ev.period_id || ev.period || '?')} ${escapeHtml(ev.time_formatted || ev.time || '')}</div><div>${text}</div></div>`;
    }).join('')}
  `;
}

function renderPlayers() {
  const el = document.getElementById('view-players');
  const gs = cachedSummary;
  if (!gs) { el.innerHTML = '<div class="empty">Player stats unavailable for this game.</div>'; return; }

  const renderRoster = (title, players) => {
    if (!Array.isArray(players) || !players.length) return '';
    return `
      <div>
        <div class="section-title">${escapeHtml(title)}</div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Player</th><th>G</th><th>A</th><th>PTS</th><th>SOG</th><th>PIM</th></tr></thead>
            <tbody>
              ${players.map(p => `
                <tr>
                  <td>${escapeHtml(p.jersey_number || '-')}</td>
                  <td><strong>${escapeHtml(p.first_name || '')} ${escapeHtml(p.last_name || '')}</strong> <span style="color:var(--muted); font-size:0.75rem;">${escapeHtml(p.position_str || '')}</span></td>
                  <td>${escapeHtml(p.goals ?? 0)}</td>
                  <td>${escapeHtml(p.assists ?? 0)}</td>
                  <td><strong>${escapeHtml(p.points ?? ((Number(p.goals) || 0) + (Number(p.assists) || 0)))}</strong></td>
                  <td>${escapeHtml(p.shots ?? p.shots_on_goal ?? 0)}</td>
                  <td>${escapeHtml(p.penalty_minutes ?? 0)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  };

  const renderGoalies = (title, goalies) => {
    if (!Array.isArray(goalies) || !goalies.length) return '';
    return `
      <div>
        <div class="section-title">${escapeHtml(title)}</div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th>Goalie</th><th>SA</th><th>SV</th><th>GA</th><th>SV%</th><th>TOI</th></tr></thead>
            <tbody>
              ${goalies.map(g => {
                const sa = Number(g.shots_against ?? g.shots ?? 0);
                const sv = Number(g.saves ?? Math.max(0, sa - Number(g.goals_against ?? 0)));
                const ga = Number(g.goals_against ?? Math.max(0, sa - sv));
                const svPct = g.save_pct ?? g.save_percentage ?? (sa > 0 ? (sv / sa).toFixed(3).replace(/^0/, '') : '-');
                const toi = g.time_on_ice_formatted ?? g.toi ?? '-';
                return `
                  <tr>
                    <td>${escapeHtml(g.jersey_number || '-')}</td>
                    <td><strong>${escapeHtml(g.first_name || '')} ${escapeHtml(g.last_name || '')}</strong></td>
                    <td>${escapeHtml(sa)}</td>
                    <td>${escapeHtml(sv)}</td>
                    <td>${escapeHtml(ga)}</td>
                    <td>${escapeHtml(svPct)}</td>
                    <td>${escapeHtml(toi)}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  };

  const vName = currentGame.VisitorNickname || currentGame.VisitorCode;
  const hName = currentGame.HomeNickname || currentGame.HomeCode;

  el.innerHTML = `
    <div class="roster-grid">
      ${renderRoster(`${vName} Skaters`, gs.visitor_team_lineup?.players)}
      ${renderRoster(`${hName} Skaters`, gs.home_team_lineup?.players)}
      ${renderGoalies(`${vName} Goalies`, gs.visitor_team_lineup?.goalies)}
      ${renderGoalies(`${hName} Goalies`, gs.home_team_lineup?.goalies)}
    </div>
  `;
}

if (typeof document !== 'undefined') {
  init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    escapeHtml,
    sanitizeAssetId,
    isTruthyFlag,
    isHomeEvent,
    formatPeriodLabel,
    normalizeGame,
    buildPlayerLookup,
    resolvePlayer,
    computeAnalytics,
    getPeriodGoals,
    teamCodeFromId,
    buildPlayerStatsMap,
    selectActiveGoalies,
    buildRecapGoals
  };
}
