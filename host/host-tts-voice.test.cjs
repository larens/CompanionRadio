const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const originalStdinOn = process.stdin.on;
process.stdin.on = function noopStdinOn() {
  return process.stdin;
};
const host = require("./host.cjs");
process.stdin.on = originalStdinOn;

function withDataDir(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "companion-radio-tts-"));
  const originalDataDir = process.env.COMPANION_RADIO_DATA_DIR;
  const originalLegacyDataDir = process.env.CLAUDEFM_DATA_DIR;
  process.env.COMPANION_RADIO_DATA_DIR = dataDir;
  delete process.env.CLAUDEFM_DATA_DIR;
  try {
    return fn(dataDir);
  } finally {
    if (originalDataDir === undefined) delete process.env.COMPANION_RADIO_DATA_DIR;
    else process.env.COMPANION_RADIO_DATA_DIR = originalDataDir;
    if (originalLegacyDataDir === undefined) delete process.env.CLAUDEFM_DATA_DIR;
    else process.env.CLAUDEFM_DATA_DIR = originalLegacyDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test("voice defaults to 冰糖 and normalizes English voice ids case-insensitively", () => {
  assert.equal(host.DEFAULT_MIMO_TTS_VOICE, "冰糖");
  assert.equal(host.normalizeMimoTtsVoice(""), "冰糖");
  assert.equal(host.normalizeMimoTtsVoice("unknown"), "冰糖");
  assert.equal(host.normalizeMimoTtsVoice("mia"), "Mia");
  assert.equal(host.normalizeMimoTtsVoice("冰糖"), "冰糖");
});

test("tts voice setting persists in tts-config.json without dropping other fields", () => {
  withDataDir((dataDir) => {
    const configPath = path.join(dataDir, "tts-config.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ api_key: "test-key", style: "warm", voice: "白桦" }),
      "utf8"
    );

    assert.equal(host.getTtsVoiceSetting(), "白桦");
    const result = host.setTtsVoiceSetting("mia");
    assert.deepEqual(result, { ok: true, voice: "Mia" });
    assert.equal(host.getTtsVoiceSetting(), "Mia");

    const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
    assert.equal(saved.voice, "Mia");
    assert.equal(saved.api_key, "test-key");
    assert.equal(saved.style, "warm");
  });
});

test("tts voice setting rejects unsupported voices and defaults without a config file", () => {
  withDataDir((dataDir) => {
    assert.equal(host.getTtsVoiceSetting(), "冰糖");
    const result = host.setTtsVoiceSetting("not-a-voice");
    assert.equal(result.ok, false);
    assert.equal(fs.existsSync(path.join(dataDir, "tts-config.json")), false);
  });
});

test("tts cache paths differ per voice for identical text", () => {
  withDataDir(() => {
    const bingtang = host.getTtsCachePath("你好", "冰糖");
    const mia = host.getTtsCachePath("你好", "Mia");
    assert.equal(bingtang, host.getTtsCachePath("你好", "冰糖"));
    assert.notEqual(bingtang, mia);
  });
});
