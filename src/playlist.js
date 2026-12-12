// Pure HLS playlist helpers. No DOM, no network.
//
// This file runs in the page's main world only so inject.js can stringify
// playlistLib() into Twitch's video worker. The node tests load it too.
// inject.js deletes the global right after reading it.
globalThis.__unbrokenPlaylistLib = function playlistLib() {
  'use strict';

  // Twitch's public web client id (the same one the site sends).
  const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

  // Ad breaks are stitched into the media playlist by the server. Every
  // stitched break carries one of these markers.
  function hasAds(text) {
    return text.includes('stitched') || text.includes('X-TV-TWITCH-AD');
  }

  // usher.ttvnw.net/api/channel/hls/<login>.m3u8 (and /api/v2/...): the master playlist.
  function masterChannel(url) {
    const m = /^https?:\/\/usher\.ttvnw\.net\/api\/(?:v2\/)?channel\/hls\/([^/?#.]+)\.m3u8/i.exec(url);
    return m ? decodeURIComponent(m[1]).toLowerCase() : null;
  }

  // A per-quality media playlist (video-weaver.*.hls.ttvnw.net/v1/playlist/....m3u8).
  function isMediaPlaylist(url) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    return /(^|\.)ttvnw\.net$/.test(u.hostname) && u.hostname !== 'usher.ttvnw.net' && u.pathname.endsWith('.m3u8');
  }

  function parseAttrs(line) {
    const out = {};
    const body = line.slice(line.indexOf(':') + 1);
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(body))) out[m[1]] = m[2].replace(/^"|"$/g, '');
    return out;
  }

  // Master playlist -> [{ url, resolution, frameRate, bandwidth }]
  function parseMaster(text, baseUrl) {
    const lines = text.split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
      const a = parseAttrs(lines[i]);
      let j = i + 1;
      while (j < lines.length && (!lines[j].trim() || lines[j].startsWith('#'))) j++;
      if (j >= lines.length) break;
      let url = lines[j].trim();
      try { url = new URL(url, baseUrl).href; } catch (e) { /* keep as is */ }
      out.push({
        url,
        resolution: a.RESOLUTION || '',
        frameRate: parseFloat(a['FRAME-RATE']) || 0,
        bandwidth: parseInt(a.BANDWIDTH, 10) || 0,
      });
      i = j;
    }
    return out;
  }

  const height = (res) => parseInt(String(res || '').split('x')[1], 10) || 0;

  // Best match in `variants` for the quality the player asked for.
  function pickVariant(variants, want) {
    const video = variants.filter((v) => v.resolution);
    if (!variants.length) return null;
    if (want && want.resolution) {
      const fps = Math.round(want.frameRate || 0);
      const exact = video.find((v) => v.resolution === want.resolution && Math.round(v.frameRate) === fps);
      if (exact) return exact;
      const sameRes = video.find((v) => v.resolution === want.resolution);
      if (sameRes) return sameRes;
      const wh = height(want.resolution);
      if (wh && video.length) {
        return video.slice().sort((a, b) => {
          const d = Math.abs(height(a.resolution) - wh) - Math.abs(height(b.resolution) - wh);
          return d || height(b.resolution) - height(a.resolution);
        })[0];
      }
    }
    return video[0] || variants[0];
  }

  // Cut the ad segments out of a media playlist. Content segments are titled
  // ",live"; stitched ad segments carry another title. Prefetch hints are
  // dropped while ads are present because they can point at ad segments.
  //
  // Segments removed before the first kept one move EXT-X-MEDIA-SEQUENCE up by
  // the same count, so every kept segment keeps its real sequence number and
  // the player lines up again when the clean playlist comes back.
  function stripAds(text) {
    if (!hasAds(text)) return { text, removed: 0 };
    const lines = text.split(/\r?\n/);
    const out = [];
    let removed = 0;
    let leading = 0;
    let keptAny = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXTINF')) {
        if (!line.includes(',live')) {
          if (out.length && out[out.length - 1].startsWith('#EXT-X-PROGRAM-DATE-TIME')) out.pop();
          if (i + 1 < lines.length && !lines[i + 1].startsWith('#')) i++;
          removed++;
          if (!keptAny) leading++;
          continue;
        }
        keptAny = true;
      }
      if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) continue;
      if (line.startsWith('#EXT-X-DATERANGE') && (line.includes('stitched') || line.includes('X-TV-TWITCH-AD'))) continue;
      out.push(line);
    }
    if (leading && keptAny) {
      for (let i = 0; i < out.length; i++) {
        const m = /^#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(out[i]);
        if (m) { out[i] = '#EXT-X-MEDIA-SEQUENCE:' + (Number(m[1]) + leading); break; }
      }
    }
    return { text: out.join('\n'), removed };
  }

  // The page's own access token request, with playerType swapped when it is
  // the one that carries ads ('site'). Handles single and batched GQL bodies.
  // Returns null when nothing changed.
  function forcePlayerType(body, from, to) {
    if (typeof body !== 'string' || !body.includes('PlaybackAccessToken')) return null;
    let j;
    try { j = JSON.parse(body); } catch (e) { return null; }
    let changed = false;
    for (const op of Array.isArray(j) ? j : [j]) {
      const v = op && op.variables;
      if (op && String(op.operationName || '').startsWith('PlaybackAccessToken') && v && v.isLive && v.playerType === from) {
        v.playerType = to;
        changed = true;
      }
    }
    return changed ? JSON.stringify(j) : null;
  }

  // Usher's parent_domains param marks a stream as embedded, which can bring
  // embed ads with it.
  function cleanUsherUrl(url) {
    try {
      const u = new URL(url);
      if (!u.searchParams.has('parent_domains')) return url;
      u.searchParams.delete('parent_domains');
      return u.href;
    } catch (e) { return url; }
  }

  function accessTokenBody(login, playerType, platform) {
    const p = platform || 'web';
    return JSON.stringify({
      operationName: 'PlaybackAccessToken_Template',
      query:
        'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!) {' +
        ' streamPlaybackAccessToken(channelName: $login, params: {platform: "' + p + '", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature __typename }' +
        ' videoPlaybackAccessToken(id: $vodID, params: {platform: "' + p + '", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature __typename } }',
      variables: { isLive: true, login, isVod: false, vodID: '', playerType },
    });
  }

  // Same usher request as the player's, with the backup token swapped in.
  function buildUsherUrl(usherUrl, token) {
    const u = new URL(usherUrl);
    u.searchParams.set('sig', token.signature);
    u.searchParams.set('token', token.value);
    return u.href;
  }

  return { CLIENT_ID, hasAds, masterChannel, isMediaPlaylist, parseMaster, pickVariant, stripAds, forcePlayerType, cleanUsherUrl, accessTokenBody, buildUsherUrl };
};
