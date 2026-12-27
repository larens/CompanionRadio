import assert from "node:assert/strict";
import test from "node:test";

import { verifyMusicdlCandidates } from "./musicdl-candidate.js";

const BASE = "http://localhost:3001";

function mockHeaders(map = {}) {
  return {
    get(name) {
      const value = map[String(name).toLowerCase()];
      return value === undefined ? null : value;
    },
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: mockHeaders({ "content-type": "application/json" }),
    json: async () => body,
    body: { cancel: async () => {} },
  };
}

function proxyResponse(status, extraHeaders = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: mockHeaders(extraHeaders),
    body: { cancel: async () => {} },
  };
}

function musicdlSong(overrides = {}) {
  return {
    song_name: "Song",
    singers: "Artist",
    album: "Album",
    source: "KuwoMusicClient",
    duration_s: 200,
    file_size_bytes: 8000000,
    ext: "flac",
    streamUrl: "https://audio.example/song.flac",
    ...overrides,
  };
}

function fetchFor(results, proxy = proxyResponse(206, {
  "content-type": "audio/flac",
  "content-range": "bytes 0-31/8000000",
})) {
  return async (url) => {
    if (url.includes("/search")) return jsonResponse({ ok: true, results });
    if (url.includes("/audio/proxy")) return proxy;
    throw new Error(`unexpected fetch: ${url}`);
  };
}

test("classifies an empty MusicDL search as no-track", async () => {
  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "Song", artist: "Artist" }],
    { musicdlApiBase: BASE, fetchImpl: fetchFor([]) }
  );

  assert.equal(verified.length, 0);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].classification, "no-track");
});

test("classifies a missing MusicDL stream URL as no-url", async () => {
  const song = musicdlSong({ streamUrl: "" });
  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "Song", artist: "Artist" }],
    { musicdlApiBase: BASE, fetchImpl: fetchFor([song], null) }
  );

  assert.equal(verified.length, 0);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].classification, "no-url");
});

test("classifies a failed MusicDL proxy status as url-http", async () => {
  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "Song", artist: "Artist" }],
    { musicdlApiBase: BASE, fetchImpl: fetchFor([musicdlSong()], proxyResponse(404)) }
  );

  assert.equal(verified.length, 0);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].classification, "url-http");
});

test("classifies a non-audio MusicDL proxy content type as url-http", async () => {
  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "Song", artist: "Artist" }],
    { musicdlApiBase: BASE, fetchImpl: fetchFor([musicdlSong()], proxyResponse(200, {
      "content-type": "text/html",
    })) }
  );

  assert.equal(verified.length, 0);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].classification, "url-http");
});

test("uses a verified MusicDL source without calling another API", async () => {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(String(url));
    if (url.includes("/search")) {
      return jsonResponse({ ok: true, results: [musicdlSong()] });
    }
    if (url.includes("/audio/proxy")) {
      return proxyResponse(206, {
        "content-type": "audio/flac",
        "content-range": "bytes 0-31/8000000",
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "Song", artist: "Artist", role: "closer" }],
    { musicdlApiBase: BASE, fetchImpl }
  );

  assert.equal(failures.length, 0);
  assert.equal(verified.length, 1);
  assert.equal(verified[0].provider, "kuwo");
  assert.equal(verified[0].track.name, "Song");
  assert.ok(verified[0].streamUrl.startsWith(`${BASE}/audio/proxy?url=`));
  assert.equal(verified[0].durationMs, 200000);
  assert.equal(verified[0].role, "closer");
  assert.ok(requested.every((url) => url.includes("localhost:3001")));
});

test("accepts a valid 206 MusicDL audio proxy as playable", async () => {
  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "Song", artist: "Artist", role: "similar", reason: "matches the current mood" }],
    { musicdlApiBase: BASE, fetchImpl: fetchFor([musicdlSong()]) }
  );

  assert.equal(failures.length, 0);
  assert.equal(verified.length, 1);
  assert.equal(verified[0].provider, "kuwo");
  assert.ok(verified[0].streamUrl.startsWith(`${BASE}/audio/proxy?url=`));
  assert.ok(verified[0].similarity > 0);
  assert.equal(verified[0].role, "similar");
  assert.equal(verified[0].reason, "matches the current mood");
});

test("discards a model suggestion without a MusicDL match instead of queueing it", async () => {
  const fetchImpl = async (url) => {
    if (url.includes("/search")) {
      const keyword = new URL(url).searchParams.get("keyword");
      if (keyword === "Good GoodArtist") {
        return jsonResponse({
          ok: true,
          results: [musicdlSong({
            song_name: "Good",
            singers: "GoodArtist",
            album: "Good Album",
          })],
        });
      }
      return jsonResponse({ ok: true, results: [] });
    }
    if (url.includes("/audio/proxy")) {
      return proxyResponse(206, {
        "content-type": "audio/flac",
        "content-range": "bytes 0-31/8000000",
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const { verified, failures } = await verifyMusicdlCandidates(
    [
      { name: "Good", artist: "GoodArtist" },
      { name: "Missing", artist: "MissingArtist" },
    ],
    { musicdlApiBase: BASE, fetchImpl }
  );

  assert.equal(verified.length, 1);
  assert.equal(verified[0].name, "Good");
  assert.equal(verified[0].artist, "GoodArtist");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].classification, "no-track");
});

test("verifies candidates with bounded concurrency and preserves suggestion order", async () => {
  let activeSearches = 0;
  let maxActiveSearches = 0;
  const fetchImpl = async (url) => {
    if (url.includes("/search")) {
      activeSearches += 1;
      maxActiveSearches = Math.max(maxActiveSearches, activeSearches);
      const keyword = new URL(url).searchParams.get("keyword") || "";
      const [name, artist] = keyword.split(" ");
      await new Promise((resolve) => setTimeout(resolve, 15 - Number(name.slice(1)) * 2));
      activeSearches -= 1;
      return jsonResponse({
        ok: true,
        results: [musicdlSong({ song_name: name, singers: artist })],
      });
    }
    if (url.includes("/audio/proxy")) {
      return proxyResponse(206, {
        "content-type": "audio/flac",
        "content-range": "bytes 0-31/8000000",
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const suggestions = Array.from({ length: 6 }, (_, index) => ({
    name: `S${index}`,
    artist: `A${index}`,
  }));
  const { verified, failures } = await verifyMusicdlCandidates(suggestions, {
    musicdlApiBase: BASE,
    fetchImpl,
  });

  assert.equal(failures.length, 0);
  assert.deepEqual(
    verified.map((track) => track.name),
    ["S0", "S1", "S2", "S3", "S4", "S5"]
  );
  assert.ok(maxActiveSearches > 1);
  assert.ok(maxActiveSearches <= 3);
});

test("rejects a same-artist result with a different song title", async () => {
  const fetchImpl = fetchFor([
    musicdlSong({
      song_name: "You Don't Know Me",
      singers: "Madeleine Peyroux",
    }),
  ]);
  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "You and Me", artist: "Madeleine Peyroux" }],
    { musicdlApiBase: BASE, fetchImpl }
  );

  assert.equal(verified.length, 0);
  assert.equal(failures[0].classification, "no-track");
});

test("rejects a matching cover by a different artist", async () => {
  const fetchImpl = fetchFor([
    musicdlSong({
      song_name: "Jardin D'hiver",
      singers: "Luz Casal",
    }),
  ]);
  const { verified, failures } = await verifyMusicdlCandidates(
    [{ name: "Jardin d'hiver", artist: "Stacey Kent" }],
    { musicdlApiBase: BASE, fetchImpl }
  );

  assert.equal(verified.length, 0);
  assert.equal(failures[0].classification, "no-track");
});
