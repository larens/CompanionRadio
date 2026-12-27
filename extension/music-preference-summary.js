function stripParens(text) {
  let value = String(text || "");
  for (let i = 0; i < 4; i += 1) {
    value = value.replace(/[（(][^（）()]*[）)]/gu, " ");
  }
  return value;
}

function splitTokens(text) {
  return String(text || "")
    .replace(/[。；;]+/gu, "、")
    .split(/[、，,/｜|]+/u)
    .map((token) => String(token || "").trim())
    .filter(Boolean);
}

function cleanLabel(token) {
  return String(token || "")
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/gu, "")
    .replace(/(按具体曲目筛选|硬性规避|降权|方向)$/u, "")
    .replace(/系$/u, "")
    .trim();
}

function uniqueLabels(tokens, limit = 8) {
  const out = [];
  for (const raw of tokens) {
    const token = cleanLabel(raw);
    if (!token || token.length > 14) continue;
    if (!out.includes(token)) out.push(token);
    if (out.length >= limit) break;
  }
  return out;
}

function extractArtists(value) {
  const names = [];
  const text = String(value || "");
  let matched;
  const re = /[（(]([^）)]*)[）)]/gu;
  while ((matched = re.exec(text))) {
    for (const item of String(matched[1] || "").split(/[、,，]/u)) {
      const name = cleanLabel(item);
      if (name && name.length <= 24 && !names.includes(name)) names.push(name);
    }
  }
  if (!names.length) {
    for (const item of splitTokens(text)) {
      const name = cleanLabel(item);
      if (name && name.length <= 24 && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

function extractGenres(value) {
  const groups = String(value || "").split(/[；;]/u);
  const out = [];
  for (const group of groups) {
    const head = stripParens(group);
    for (const item of splitTokens(head)) {
      const token = cleanLabel(item);
      if (token && token.length <= 20 && !out.includes(token)) out.push(token);
      if (out.length >= 10) return out;
    }
  }
  return out;
}

function listText(items, limit = 6) {
  return (Array.isArray(items) ? items : []).slice(0, limit).join("、");
}

function topProfileKeys(map, limit = 6) {
  return Object.entries(map && typeof map === "object" ? map : {})
    .map(([key, value]) => [String(key || "").trim(), Number(value)])
    .filter(([key, value]) => key && Number.isFinite(value) && value > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key]) => key);
}

export function parseMusicMemory(memoryContent) {
  const fields = {
    genresLiked: "",
    genresAvoid: "",
    moods: "",
    scenes: "",
    artists: "",
    languages: "",
    avoid: "",
    tempo: "",
    instruments: "",
    updatedAt: "",
  };

  for (const rawLine of String(memoryContent || "").split(/\r?\n/gu)) {
    const line = rawLine.trim();
    const match = line.match(/^-\s*([^：:]+)[：:]\s*(.*)$/u);
    if (!match) continue;
    const label = String(match[1] || "").trim();
    const value = String(match[2] || "").trim();
    if (!value) continue;
    if (label === "偏好" && !fields.genresLiked) fields.genresLiked = value;
    else if (label === "排斥" && !fields.genresAvoid) fields.genresAvoid = value;
    else if (label === "常听情绪") fields.moods = value;
    else if (label === "场景适配") fields.scenes = value;
    else if (label === "常驻喜欢歌手") fields.artists = value;
    else if (label === "偏好语种") fields.languages = value;
    else if (label === "排斥歌手/语种") fields.avoid = value;
    else if (label === "节奏偏好") fields.tempo = value;
    else if (label === "乐器偏好") fields.instruments = value;
    else if (label === "记录更新时间") fields.updatedAt = value;
  }
  return fields;
}

export function buildMusicPreferenceSummary({ memoryContent = "", profile = null, lang = "zh" } = {}) {
  const isEn = lang === "en";
  const fields = parseMusicMemory(memoryContent);
  const profileSource = profile && typeof profile === "object" ? profile : {};

  let genres = extractGenres(fields.genresLiked);
  if (!genres.length) genres = topProfileKeys(profileSource.genres, 6);
  const artists = extractArtists(fields.artists);
  if (!artists.length) artists.push(...topProfileKeys(profileSource.artists, 6));
  const languages = uniqueLabels(splitTokens(stripParens(fields.languages)), 5);
  const moods = uniqueLabels(splitTokens(stripParens(fields.moods)), 5);
  const tempo = uniqueLabels(splitTokens(stripParens(fields.tempo)), 4);
  const instruments = uniqueLabels(splitTokens(stripParens(fields.instruments)), 5);
  const scenes = uniqueLabels(splitTokens(stripParens(fields.scenes)), 6);
  const avoid = uniqueLabels(
    [...splitTokens(stripParens(fields.avoid)), ...splitTokens(stripParens(fields.genresAvoid))]
      .filter((token) => !/按具体曲目筛选|具体曲目/u.test(token)),
    5
  );

  const paragraphs = [];
  if (isEn) {
    const taste = [];
    if (genres.length) taste.push(`you gravitate toward ${listText(genres, 7)}`);
    if (artists.length) taste.push(`favorite artists include ${listText(artists, 7)}`);
    if (languages.length) taste.push(`you mostly listen in ${listText(languages, 5)}`);
    if (taste.length) paragraphs.push(`${taste.join("; ")}.`);

    const texture = [];
    if (moods.length) texture.push(`the mood often leans ${listText(moods, 5)}`);
    if (tempo.length) texture.push(`tempo preferences are ${listText(tempo, 4)}`);
    if (instruments.length) texture.push(`favorite instruments and arrangements include ${listText(instruments, 5)}`);
    if (texture.length) paragraphs.push(`${texture.join("; ")}.`);
    if (avoid.length) paragraphs.push(`You tend to avoid ${listText(avoid, 5)}.`);
    if (scenes.length) paragraphs.push(`Music fits into scenes such as ${listText(scenes, 6)}.`);
  } else {
    const taste = [];
    if (genres.length) taste.push(`你偏爱${listText(genres, 7)}这类声音`);
    if (artists.length) taste.push(`常听的歌手和音乐人包括${listText(artists, 7)}`);
    if (languages.length) taste.push(`语种上以${listText(languages, 5)}为主`);
    if (taste.length) paragraphs.push(`${taste.join("；")}。`);

    const texture = [];
    if (moods.length) texture.push(`氛围偏好${listText(moods, 5)}`);
    if (tempo.length) texture.push(`节奏上更喜欢${listText(tempo, 4)}`);
    if (instruments.length) texture.push(`常听的乐器和编制有${listText(instruments, 5)}`);
    if (texture.length) paragraphs.push(`${texture.join("；")}。`);
    if (avoid.length) paragraphs.push(`你明确不太喜欢${listText(avoid, 5)}，推荐时会尽量避开。`);
    if (scenes.length) paragraphs.push(`这些音乐常出现在${listText(scenes, 6)}等场景里。`);
  }

  const discovery = Number(profileSource.discovery);
  if (Number.isFinite(discovery) && discovery >= 0) {
    if (discovery >= 0.5) {
      paragraphs.push(isEn
        ? "You are also open to fresh, less familiar sounds."
        : "你也愿意尝试一些新鲜、小众的声音。");
    } else {
      paragraphs.push(isEn
        ? "You lean toward familiar, comforting music while keeping some room for discovery."
        : "整体上你更享受熟悉、稳定的陪伴感，同时保留一点探索空间。");
    }
  }

  if (!paragraphs.length) {
    return isEn
      ? "There is not enough listening history yet. This description will become clearer as you listen and chat more."
      : "目前的听歌记录还不多，多听几首歌、多和电台聊聊，这里会逐渐形成你的音乐喜好描述。";
  }

  if (fields.updatedAt) {
    paragraphs.push(isEn
      ? `(Profile updated: ${fields.updatedAt})`
      : `（画像更新于 ${fields.updatedAt}）`);
  }
  return paragraphs.join("\n\n");
}
