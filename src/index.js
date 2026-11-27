const DEFAULT_API_BASE = 'https://lscluster.hockeytech.com/feed/index.php';
const DEFAULT_CLIENT_CODE = 'pwhl';
// Public LeagueStat client key used by the PWHL site; override via PWHL_API_KEY env var if needed.
const DEFAULT_KEY = '446521677c37b74e';

export const FEED_MAP = {
  seasons: {
    feed: 'modulekit',
    view: 'seasons',
    allowedParams: ['lang'],
  },
  scorebar: {
    feed: 'modulekit',
    view: 'scorebar',
    allowedParams: ['numberofdaysahead', 'numberofdaysback', 'season_id', 'team_id', 'lang'],
  },
  schedule: {
    feed: 'modulekit',
    view: 'schedule',
    allowedParams: ['season_id', 'team_id', 'lang'],
  },
  preview: {
    feed: 'modulekit',
    view: 'gamepreview',
    allowedParams: ['game_id', 'lang'],
    requiresGameId: true,
  },
  gamesummary: {
    feed: 'gc',
    tab: 'gamesummary',
    allowedParams: ['game_id', 'lang'],
    requiresGameId: true,
  },
  pxpverbose: {
    feed: 'gc',
    tab: 'pxp',
    allowedParams: ['game_id', 'lang'],
    requiresGameId: true,
  },
};

function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env?.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function jsonResponse(payload, status = 200, env = {}, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(env),
      ...extraHeaders,
    },
  });
}

export function buildUpstreamUrl(requestUrl, env = {}) {
  const feedKey = (requestUrl.searchParams.get('feed') || '').trim().toLowerCase();
  const mapping = FEED_MAP[feedKey];
  if (!mapping) {
    return {
      error: 'Invalid or missing "feed" query parameter.',
      status: 400,
      supportedFeeds: Object.keys(FEED_MAP),
    };
  }

  const gameId = (requestUrl.searchParams.get('game_id') || '').trim();
  if (mapping.requiresGameId && !/^[a-zA-Z0-9_-]+$/.test(gameId)) {
    return {
      error: 'Missing or invalid "game_id" query parameter.',
      status: 400,
    };
  }

  const apiBase = env.PWHL_API_BASE || DEFAULT_API_BASE;
  const clientCode = env.PWHL_CLIENT_CODE || DEFAULT_CLIENT_CODE;
  const key = env.PWHL_API_KEY || DEFAULT_KEY;

  const upstreamUrl = new URL(apiBase);
  upstreamUrl.searchParams.set('feed', mapping.feed);
  if (mapping.tab) {
    upstreamUrl.searchParams.set('tab', mapping.tab);
  }
  if (mapping.view) {
    upstreamUrl.searchParams.set('view', mapping.view);
  }
  upstreamUrl.searchParams.set('client_code', clientCode);
  upstreamUrl.searchParams.set('key', key);
  upstreamUrl.searchParams.set('fmt', 'json');

  const allowed = new Set(mapping.allowedParams || []);
  for (const [k, v] of requestUrl.searchParams.entries()) {
    if (!allowed.has(k) || !v) continue;
    upstreamUrl.searchParams.set(k, v.trim());
  }

  return { feedKey, upstreamUrl };
}

export async function handleApiRequest(url, env = {}, fetchImpl = fetch) {
  const built = buildUpstreamUrl(url, env);
  if (built.error) {
    return jsonResponse(
      {
        error: built.error,
        ...(built.supportedFeeds ? { supportedFeeds: built.supportedFeeds } : {}),
      },
      built.status,
      env
    );
  }

  const { feedKey, upstreamUrl } = built;
  const fetchOptions = {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'pwhl-goalpost-worker/1.0',
    },
    cf: {
      cacheTtl: feedKey === 'scorebar' || feedKey === 'pxpverbose' || feedKey === 'gamesummary' ? 15 : 300,
      cacheEverything: true,
    },
  };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    fetchOptions.signal = AbortSignal.timeout(10000);
  }

  const upstreamRes = await fetchImpl(upstreamUrl.toString(), fetchOptions);
  const bodyText = await upstreamRes.text();

  if (!upstreamRes.ok) {
    return jsonResponse(
      {
        error: `Upstream PWHL feed error: ${upstreamRes.status}`,
        feed: feedKey,
      },
      upstreamRes.status,
      env
    );
  }

  if (!bodyText || !bodyText.trim()) {
    return jsonResponse(
      { error: 'Empty body returned from upstream PWHL feed', feed: feedKey },
      502,
      env
    );
  }

  try {
    JSON.parse(bodyText);
  } catch {
    return jsonResponse(
      { error: 'Invalid JSON returned from upstream PWHL feed', feed: feedKey },
      502,
      env
    );
  }

  return new Response(bodyText, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(env),
      'Cache-Control': 'public, max-age=10',
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(env),
      });
    }

    const url = new URL(request.url);
    if (url.pathname.replace(/\/+$/, '') === '/api/pwhl') {
      if (request.method !== 'GET') {
        return jsonResponse(
          { error: 'Method Not Allowed. Use GET.' },
          405,
          env,
          { Allow: 'GET, OPTIONS' }
        );
      }

      try {
        return await handleApiRequest(url, env);
      } catch (err) {
        return jsonResponse(
          { error: 'Failed to fetch PWHL data', detail: err?.message || String(err) },
          502,
          env
        );
      }
    }

    if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
