// End to end without a browser: run playlist.js + inject.js in a fake page,
// create the player worker, then run the wrapped worker source in a fake
// worker scope against a mocked Twitch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ORIGINAL_WORKER = 'self.__twitchLoaded = true;';

function makePage() {
  const blobs = new Map();
  let n = 0;
  const created = [];
  class FakeWorker {
    constructor(url) { this.url = url; this.listeners = []; created.push(this); }
    addEventListener(t, fn) { if (t === 'message') this.listeners.push(fn); }
    postMessage(msg) { this.sent = (this.sent || []).concat(msg); }
  }
  const page = {
    location: { href: 'https://www.twitch.tv/somestreamer', origin: 'https://www.twitch.tv' },
    document: { cookie: 'unique_id=dev123; other=1', querySelector: () => null },
    Worker: FakeWorker,
    Blob: class { constructor(parts) { this.text = parts.join(''); } },
    URL: Object.assign(function (...a) { return new URL(...a); }, {
      createObjectURL: (b) => { const u = `blob:https://www.twitch.tv/${++n}`; blobs.set(u, b.text); return u; },
    }),
    XMLHttpRequest: class {
      open(_m, url) { this.url = url; }
      send() { this.status = 200; this.responseText = ORIGINAL_WORKER; }
    },
    Request: class {},
    fetch: async (input, init) => { page.__fetchCalls.push({ input, init }); return new Response('{}'); },
    __fetchCalls: [],
    setInterval: () => 0, // the stall watchdog: not run in tests
    setTimeout: () => 0,
    console: { debug() {}, log: console.log },
    addEventListener() {},
    postMessage() {},
    getComputedStyle: () => ({ position: 'relative' }),
  };
  page.URL.prototype = URL.prototype;
  page.window = page;
  page.globalThis = page;
  vm.createContext(page);
  vm.runInContext(read('../src/playlist.js'), page);
  vm.runInContext(read('../src/inject.js'), page);
  return { page, blobs, created };
}

const master = (tag) => `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,FRAME-RATE=60.000
https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/${tag}-1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3400000,RESOLUTION=1280x720,FRAME-RATE=60.000
https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/${tag}-720.m3u8`;
const media = (name, ads) => `#EXTM3U
#EXT-X-MEDIA-SEQUENCE:10
${ads ? '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n#EXTINF:2.000,Amazon|1\nhttps://edge/ad.ts\n' : ''}#EXTINF:2.000,live
https://edge/${name}.ts`;

function runWorker(src, routes) {
  const calls = [];
  const posted = [];
  const listeners = [];
  const self = {
    fetch: async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      calls.push({ url, init });
      for (const [re, fn] of routes) if (re.test(url)) return fn(url, init);
      return new Response('not found', { status: 404 });
    },
    addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); },
    postMessage: (m) => posted.push(m),
  };
  self.self = self;
  const ctx = vm.createContext(Object.assign(self, { Response, Headers, URL, JSON, Date, Math, Map, Promise }));
  vm.runInContext(src, ctx);
  return { self, calls, posted, listeners };
}

test('wraps Twitch workers and leaves others alone', () => {
  const { page, blobs, created } = makePage();
  new page.Worker('blob:https://www.twitch.tv/abc');
  new page.Worker('https://example.com/w.js');
  assert.match(created[0].url, /^blob:https:\/\/www\.twitch\.tv\/\d+$/);
  assert.ok(blobs.get(created[0].url).endsWith(ORIGINAL_WORKER));
  assert.equal(created[1].url, 'https://example.com/w.js');
  page.window.Worker = class {}; // page tries to restore the original
  assert.match(String(page.window.Worker), /native code/);
});

test('ad break: swaps in a clean backup stream, then back', async () => {
  const { page, blobs, created } = makePage();
  new page.Worker('blob:https://www.twitch.tv/abc');
  let adsOnMain = true;
  let gqlBodies = [];
  const w = runWorker(blobs.get(created[0].url), [
    [/usher\.ttvnw\.net.*token=BACKUP-embed/, () => new Response(master('bk'))],
    [/usher\.ttvnw\.net/, () => new Response(master('main'))],
    [/gql\.twitch\.tv/, (_u, init) => {
      const body = JSON.parse(init.body);
      gqlBodies.push({ type: body.variables.playerType, headers: init.headers });
      return Response.json({ data: { streamPlaybackAccessToken: { value: 'BACKUP-' + body.variables.playerType, signature: 'sig' } } });
    }],
    [/main-720\.m3u8/, () => new Response(media('main', adsOnMain))],
    [/bk-720\.m3u8/, () => new Response(media('backup', false))],
  ]);
  assert.equal(w.self.__twitchLoaded, true, 'original worker code still runs');

  await (await w.self.fetch('https://usher.ttvnw.net/api/channel/hls/somestreamer.m3u8?sig=a&token=b')).text();
  const during = await (await w.self.fetch('https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/main-720.m3u8')).text();
  assert.ok(during.includes('backup.ts'), 'got the backup playlist');
  assert.ok(!during.includes('stitched'));
  assert.equal(gqlBodies[0].type, 'embed');
  assert.equal(gqlBodies[0].headers['X-Device-Id'], 'dev123', 'device id from the cookie');
  const events = w.posted.filter((m) => m.type !== 'log');
  assert.deepEqual(events.map((m) => m.type), ['adStart', 'mode']);
  assert.equal(events[1].mode, 'backup');
  assert.ok(w.posted.some((m) => m.type === 'log' && /embed: clean/.test(m.msg)), 'logs which backup worked');

  adsOnMain = false;
  const after = await (await w.self.fetch('https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/main-720.m3u8')).text();
  assert.ok(after.includes('main.ts'));
  assert.equal(w.posted.filter((m) => m.type !== 'log').at(-1).type, 'adEnd');
});

test('ad break with no clean backup: ads are cut', async () => {
  const { page, blobs, created } = makePage();
  new page.Worker('blob:https://www.twitch.tv/abc');
  const w = runWorker(blobs.get(created[0].url), [
    [/usher\.ttvnw\.net/, () => new Response(master('main'))],
    [/gql\.twitch\.tv/, () => new Response('nope', { status: 500 })],
    [/main-720\.m3u8/, () => new Response(media('main', true))],
  ]);
  await (await w.self.fetch('https://usher.ttvnw.net/api/channel/hls/somestreamer.m3u8')).text();
  const out = await (await w.self.fetch('https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/main-720.m3u8')).text();
  assert.ok(out.includes('main.ts'));
  assert.ok(!out.includes('ad.ts'));
  const mode = w.posted.filter((m) => m.type === 'mode').at(-1);
  assert.equal(mode.mode, 'strip');
  assert.equal(mode.removed, 1);
  assert.ok(w.posted.some((m) => m.type === 'log' && /token HTTP 500/.test(m.msg)), 'logs why the backup failed');
});

test('disabled: playlists pass through untouched', async () => {
  const { page, blobs, created } = makePage();
  new page.Worker('blob:https://www.twitch.tv/abc');
  const w = runWorker(blobs.get(created[0].url), [
    [/main-720\.m3u8/, () => new Response(media('main', true))],
  ]);
  const evt = { data: { __unbroken: true, type: 'settings', enabled: false }, stopImmediatePropagation() {} };
  w.listeners.forEach((fn) => fn(evt));
  const out = await (await w.self.fetch('https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/main-720.m3u8')).text();
  assert.ok(out.includes('ad.ts'));
});

test('master request drops parent_domains', async () => {
  const { page, blobs, created } = makePage();
  new page.Worker('blob:https://www.twitch.tv/abc');
  const w = runWorker(blobs.get(created[0].url), [[/usher\.ttvnw\.net/, () => new Response(master('main'))]]);
  await (await w.self.fetch('https://usher.ttvnw.net/api/channel/hls/somestreamer.m3u8?sig=a&parent_domains=x.com&token=b')).text();
  assert.equal(w.calls[0].url, 'https://usher.ttvnw.net/api/channel/hls/somestreamer.m3u8?sig=a&token=b');
});

test('page fetch: PlaybackAccessToken asks for popout, other GQL untouched', async () => {
  const { page } = makePage();
  const seen = [];
  // inject.js captured the original fetch at load, so swap the one it calls
  const calls = [];
  page.window.__seen = calls;
  const body = JSON.stringify({ operationName: 'PlaybackAccessToken', variables: { isLive: true, login: 'x', isVod: false, vodID: '', playerType: 'site', platform: 'web' } });
  await page.window.fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-Id': 'abc' }, body });
  await page.window.fetch('https://gql.twitch.tv/gql', { method: 'POST', body: '{"operationName":"ChannelShell"}' });
  seen.push(...page.__fetchCalls);
  assert.equal(JSON.parse(seen[0].init.body).variables.playerType, 'popout');
  assert.equal(seen[1].init.body, '{"operationName":"ChannelShell"}');
});
