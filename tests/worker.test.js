import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { buildUpstreamUrl, handleApiRequest } from '../src/index.js';

test('buildUpstreamUrl rejects unknown or missing feeds', () => {
  const missing = buildUpstreamUrl(new URL('https://example.com/api/pwhl'));
  assert.equal(missing.status, 400);

  const unknown = buildUpstreamUrl(new URL('https://example.com/api/pwhl?feed=invalid'));
  assert.equal(unknown.status, 400);
});

test('buildUpstreamUrl enforces game_id on game-scoped feeds', () => {
  const missingId = buildUpstreamUrl(new URL('https://example.com/api/pwhl?feed=gamesummary'));
  assert.equal(missingId.status, 400);

  const badId = buildUpstreamUrl(new URL('https://example.com/api/pwhl?feed=pxpverbose&game_id=../bad'));
  assert.equal(badId.status, 400);

  const valid = buildUpstreamUrl(new URL('https://example.com/api/pwhl?feed=gamesummary&game_id=123'));
  assert.equal(valid.upstreamUrl.searchParams.get('game_id'), '123');
});

test('buildUpstreamUrl blocks overriding protected upstream parameters', () => {
  const url = new URL(
    'https://example.com/api/pwhl?feed=scorebar&key=evil&client_code=nhl&view=hacked&fmt=xml&season_id=8'
  );
  const { upstreamUrl } = buildUpstreamUrl(url, { PWHL_API_KEY: 'secret', PWHL_CLIENT_CODE: 'pwhl' });
  assert.equal(upstreamUrl.searchParams.get('key'), 'secret');
  assert.equal(upstreamUrl.searchParams.get('client_code'), 'pwhl');
  assert.equal(upstreamUrl.searchParams.get('view'), 'scorebar');
  assert.equal(upstreamUrl.searchParams.get('fmt'), 'json');
  assert.equal(upstreamUrl.searchParams.get('season_id'), '8');
});

test('worker rejects non-GET methods on /api/pwhl with 405', async () => {
  const req = new Request('https://example.com/api/pwhl?feed=scorebar', { method: 'POST' });
  const res = await worker.fetch(req, {});
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'GET, OPTIONS');
});

test('handleApiRequest returns 502 when upstream returns invalid JSON', async () => {
  const fakeFetch = async () => new Response('<html>PHP Error</html>', { status: 200 });
  const res = await handleApiRequest(new URL('https://example.com/api/pwhl?feed=scorebar'), {}, fakeFetch);
  assert.equal(res.status, 502);
  const data = await res.json();
  assert.match(data.error, /Invalid JSON/);
});

test('handleApiRequest proxies valid JSON with security headers', async () => {
  const fakeFetch = async () => new Response('{"SiteKit":{"Scorebar":[]}}', { status: 200 });
  const res = await handleApiRequest(new URL('https://example.com/api/pwhl?feed=scorebar'), {}, fakeFetch);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(await res.json(), { SiteKit: { Scorebar: [] } });
});
