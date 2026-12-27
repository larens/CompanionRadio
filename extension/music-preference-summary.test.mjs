import assert from "node:assert/strict";
import test from "node:test";
import { buildMusicPreferenceSummary, parseMusicMemory } from "./music-preference-summary.js";

const SAMPLE_MEMORY = `# 用户音乐记忆画像档案
## 基础信息
- 记录更新时间：2026-12-27

## 核心音乐偏好标签
### 风格流派
- 偏好：治愈放松系；爵士系（冷爵士、Bossa Nova）；Dreamy Pop、民谣
- 排斥：吵闹快节奏

### 情绪氛围
- 常听情绪：治愈 / 放松 / 怀旧
- 场景适配：通勤 / 工作专注 / 睡前

### 歌手&语种
- 常驻喜欢歌手：华语（莫文蔚、房东的猫）；欧美爵士（Norah Jones、Melody Gardot）
- 偏好语种：国语 / 英语 / 纯音乐
- 排斥歌手/语种：费玉清（硬性规避）；Erik Satie降权

### 节奏&曲风特质
- 节奏偏好：慢节奏（睡前） / 中速偏轻快（通勤）
- 乐器偏好：钢琴 / 原声吉他
`;

test("parses preference fields from music.md", () => {
  const fields = parseMusicMemory(SAMPLE_MEMORY);
  assert.equal(fields.updatedAt, "2026-12-27");
  assert.match(fields.genresLiked, /爵士系/);
  assert.match(fields.artists, /Norah Jones/);
});

test("builds a natural-language Chinese music taste summary", () => {
  const summary = buildMusicPreferenceSummary({
    memoryContent: SAMPLE_MEMORY,
    profile: { discovery: 0.35, artists: { "Norah Jones": 0.8 } },
    lang: "zh",
  });
  assert.match(summary, /治愈放松/);
  assert.match(summary, /爵士/);
  assert.match(summary, /Norah Jones/);
  assert.match(summary, /莫文蔚/);
  assert.match(summary, /通勤/);
  assert.match(summary, /费玉清/);
  assert.match(summary, /画像更新于 2026-12-27/);
  assert.doesNotMatch(summary, /^# 用户音乐记忆画像档案/m);
  assert.doesNotMatch(summary, /偏好：/);
});

test("builds an English summary and handles empty memory cleanly", () => {
  const summary = buildMusicPreferenceSummary({
    memoryContent: SAMPLE_MEMORY,
    profile: { discovery: 0.6 },
    lang: "en",
  });
  assert.match(summary, /favorite artists include/);
  assert.match(summary, /open to fresh/);

  const empty = buildMusicPreferenceSummary({ memoryContent: "", profile: null, lang: "zh" });
  assert.match(empty, /听歌记录还不多/);
});
