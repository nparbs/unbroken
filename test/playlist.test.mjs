import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/playlist.js', import.meta.url), 'utf8');
const PL = new Function(`${src}; const f = globalThis.__unbrokenPlaylistLib; delete globalThis.__unbrokenPlaylistLib; return f();`)();

const MASTER = `#EXTM3U
#EXT-X-TWITCH-INFO:NODE="video-edge-1",MANIFEST-NODE-TYPE="weaver_cluster"
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="chunked",NAME="1080p60 (source)",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.64002A,mp4a.40.2",VIDEO="chunked",FRAME-RATE=60.000
https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/AAA.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="720p60",NAME="720p60",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=3400000,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000
https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/BBB.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="480p30",NAME="480p",AUTOSELECT=YES,DEFAULT=YES
#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=852x480,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="480p30",FRAME-RATE=30.000
https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/CCC.m3u8
#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="audio_only",NAME="audio_only",AUTOSELECT=NO,DEFAULT=NO
#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2",VIDEO="audio_only"
https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/DDD.m3u8`;

const CLEAN = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-PROGRAM-DATE-TIME:2026-12-11T10:00:00.000Z
#EXTINF:2.000,live
https://video-edge.example/100.ts
#EXT-X-PROGRAM-DATE-TIME:2026-12-11T10:00:02.000Z
#EXTINF:2.000,live
https://video-edge.example/101.ts
#EXT-X-TWITCH-PREFETCH:https://video-edge.example/102.ts`;

const WITH_ADS = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad",START-DATE="2026-12-11T10:00:00.000Z",DURATION=30.0,X-TV-TWITCH-AD-POD-LENGTH="1"
#EXT-X-PROGRAM-DATE-TIME:2026-12-11T10:00:00.000Z
#EXTINF:2.000,Amazon|8675309
https://video-edge.example/ad-0.ts
#EXT-X-PROGRAM-DATE-TIME:2026-12-11T10:00:02.000Z
#EXTINF:2.000,Amazon|8675309
https://video-edge.example/ad-1.ts
#EXT-X-DISCONTINUITY
#EXT-X-PROGRAM-DATE-TIME:2026-12-11T10:00:04.000Z
#EXTINF:2.000,live
https://video-edge.example/102.ts
#EXT-X-TWITCH-PREFETCH:https://video-edge.example/ad-2.ts`;

test('detects stitched ads', () => {
  assert.equal(PL.hasAds(CLEAN), false);
  assert.equal(PL.hasAds(WITH_ADS), true);
});

test('recognises master and media playlist URLs', () => {
  assert.equal(PL.masterChannel('https://usher.ttvnw.net/api/channel/hls/SomeStreamer.m3u8?sig=x&token=y'), 'somestreamer');
  assert.equal(PL.masterChannel('https://usher.ttvnw.net/api/v2/channel/hls/abc_123.m3u8?a=1'), 'abc_123');
  assert.equal(PL.masterChannel('https://usher.ttvnw.net/vod/123.m3u8'), null);
  assert.equal(PL.isMediaPlaylist('https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/AAA.m3u8'), true);
  assert.equal(PL.isMediaPlaylist('https://usher.ttvnw.net/api/channel/hls/x.m3u8'), false);
  assert.equal(PL.isMediaPlaylist('https://video-edge.ttvnw.net/v1/segment/abc.ts'), false);
  assert.equal(PL.isMediaPlaylist('https://evil.example/ttvnw.net/a.m3u8'), false);
});

test('parses master playlist variants', () => {
  const v = PL.parseMaster(MASTER, 'https://usher.ttvnw.net/api/channel/hls/x.m3u8');
  assert.equal(v.length, 4);
  assert.deepEqual(v[0], { url: 'https://video-weaver.fra05.hls.ttvnw.net/v1/playlist/AAA.m3u8', resolution: '1920x1080', frameRate: 60, bandwidth: 6000000 });
  assert.equal(v[3].resolution, '');
});

test('picks the closest variant', () => {
  const v = PL.parseMaster(MASTER, 'https://x/');
  assert.equal(PL.pickVariant(v, { resolution: '1280x720', frameRate: 60 }).url.endsWith('BBB.m3u8'), true);
  assert.equal(PL.pickVariant(v, { resolution: '1280x720', frameRate: 30 }).url.endsWith('BBB.m3u8'), true);
  assert.equal(PL.pickVariant(v, { resolution: '640x360', frameRate: 30 }).url.endsWith('CCC.m3u8'), true);
  assert.equal(PL.pickVariant(v, null).url.endsWith('AAA.m3u8'), true);
  assert.equal(PL.pickVariant([], null), null);
});

test('cuts ad segments, their timestamps, ad tags and prefetch', () => {
  const { text, removed } = PL.stripAds(WITH_ADS);
  assert.equal(removed, 2);
  assert.equal(PL.hasAds(text), false);
  assert.ok(!text.includes('ad-0.ts') && !text.includes('ad-1.ts') && !text.includes('ad-2.ts'));
  assert.ok(text.includes('102.ts'));
  assert.ok(text.includes('#EXT-X-PROGRAM-DATE-TIME:2026-12-11T10:00:04.000Z'));
  assert.ok(!text.includes('10:00:00.000Z') && !text.includes('10:00:02.000Z'));
  // two ad segments cut from the front: the kept segment keeps its real number (102)
  assert.ok(text.includes('#EXT-X-MEDIA-SEQUENCE:102'));
});

test('ads cut from the end leave the media sequence alone', () => {
  const tail = CLEAN.replace('#EXT-X-TWITCH-PREFETCH:https://video-edge.example/102.ts',
    '#EXT-X-DATERANGE:ID="stitched-ad-2",CLASS="twitch-stitched-ad"\n#EXTINF:2.000,Amazon|1\nhttps://video-edge.example/ad-9.ts');
  const { text, removed } = PL.stripAds(tail);
  assert.equal(removed, 1);
  assert.ok(text.includes('#EXT-X-MEDIA-SEQUENCE:100'));
  assert.ok(!text.includes('ad-9.ts'));
});

test('an all-ads playlist keeps its media sequence', () => {
  const all = WITH_ADS.replace('#EXTINF:2.000,live', '#EXTINF:2.000,Amazon|1');
  const { text, removed } = PL.stripAds(all);
  assert.equal(removed, 3);
  assert.ok(text.includes('#EXT-X-MEDIA-SEQUENCE:100'));
});

test('swaps the page token playerType site -> popout, live only', () => {
  const op = (playerType, isLive = true) => ({ operationName: 'PlaybackAccessToken', variables: { isLive, login: 'x', isVod: !isLive, vodID: '', playerType, platform: 'web' }, extensions: {} });
  const one = JSON.parse(PL.forcePlayerType(JSON.stringify(op('site')), 'site', 'popout'));
  assert.equal(one.variables.playerType, 'popout');
  const batch = JSON.parse(PL.forcePlayerType(JSON.stringify([{ operationName: 'Other', variables: {} }, op('site')]), 'site', 'popout'));
  assert.equal(batch[1].variables.playerType, 'popout');
  assert.equal(PL.forcePlayerType(JSON.stringify(op('embed')), 'site', 'popout'), null);
  assert.equal(PL.forcePlayerType(JSON.stringify(op('site', false)), 'site', 'popout'), null, 'VODs untouched');
  assert.equal(PL.forcePlayerType('{"operationName":"ChannelShell"}', 'site', 'popout'), null);
  assert.equal(PL.forcePlayerType('not json PlaybackAccessToken', 'site', 'popout'), null);
});

test('drops parent_domains from usher URLs', () => {
  assert.equal(PL.cleanUsherUrl('https://usher.ttvnw.net/api/channel/hls/x.m3u8?a=1&parent_domains=foo.com&b=2'), 'https://usher.ttvnw.net/api/channel/hls/x.m3u8?a=1&b=2');
  const plain = 'https://usher.ttvnw.net/api/channel/hls/x.m3u8?a=1';
  assert.equal(PL.cleanUsherUrl(plain), plain);
});

test('leaves clean playlists untouched', () => {
  assert.deepEqual(PL.stripAds(CLEAN), { text: CLEAN, removed: 0 });
});

test('builds backup usher URL keeping the original params', () => {
  const u = new URL(PL.buildUsherUrl('https://usher.ttvnw.net/api/channel/hls/x.m3u8?allow_source=true&sig=old&token=old&p=5', { signature: 'S', value: '{"a":1}' }));
  assert.equal(u.searchParams.get('sig'), 'S');
  assert.equal(u.searchParams.get('token'), '{"a":1}');
  assert.equal(u.searchParams.get('allow_source'), 'true');
  assert.equal(u.searchParams.get('p'), '5');
});

test('access token body asks for the given player type', () => {
  const b = JSON.parse(PL.accessTokenBody('somestreamer', 'embed'));
  assert.equal(b.variables.login, 'somestreamer');
  assert.equal(b.variables.playerType, 'embed');
  assert.match(b.query, /streamPlaybackAccessToken/);
  assert.match(b.query, /platform: "web"/);
  assert.match(JSON.parse(PL.accessTokenBody('x', 'autoplay', 'android')).query, /platform: "android"/);
});
