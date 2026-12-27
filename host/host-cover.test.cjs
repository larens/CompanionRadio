const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const originalStdinOn = process.stdin.on;
process.stdin.on = function noopStdinOn() {
  return process.stdin;
};
const host = require("./host.cjs");
process.stdin.on = originalStdinOn;

test("cached covers return stable ids and survive outside the host media server", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "companion-radio-cover-"));
  const originalDataDir = process.env.COMPANION_RADIO_DATA_DIR;
  const originalLegacyDataDir = process.env.CLAUDEFM_DATA_DIR;
  process.env.COMPANION_RADIO_DATA_DIR = dataDir;
  delete process.env.CLAUDEFM_DATA_DIR;

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(pngBytes);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    const track = { name: "Test Song", artist: "Test Artist" };
    const saved = await host.cacheTrackCover(track, `http://127.0.0.1:${port}/cover.png`);
    assert.equal(saved.ok, true);
    assert.match(saved.id, /^[a-f0-9]{40}$/);

    const covers = await host.getCachedCoverUrls([track, { name: "Missing", artist: "Nobody" }]);
    assert.deepEqual(covers, {
      ok: true,
      covers: { "testsong|testartist": saved.id },
    });

    const resolved = await host.resolveTrackCover(track);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.cached, true);
    assert.equal(resolved.id, saved.id);

    const coverFiles = fs.readdirSync(path.join(dataDir, "cache", "covers"));
    assert.equal(coverFiles.length, 1);
    assert.ok(coverFiles[0].startsWith(saved.id));
  } finally {
    server.close();
    if (originalDataDir === undefined) delete process.env.COMPANION_RADIO_DATA_DIR;
    else process.env.COMPANION_RADIO_DATA_DIR = originalDataDir;
    if (originalLegacyDataDir === undefined) delete process.env.CLAUDEFM_DATA_DIR;
    else process.env.CLAUDEFM_DATA_DIR = originalLegacyDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
