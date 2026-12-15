const axios = require("axios");
const logger = require("../utils/logger");

const BASE_URL = (process.env.OTAKUDESU_BASE_URL || "https://otakudesu.store").replace(/\/+$/, "");
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const http = axios.create({
  baseURL: BASE_URL,
  timeout: 18000,
  maxRedirects: 4,
  headers: {
    "User-Agent": USER_AGENT,
    Accept: "application/json, text/html;q=0.9, */*;q=0.8",
  },
});

const CATALOG_TTL_MS = 5 * 60 * 1000;
const DETAIL_TTL_MS = 15 * 60 * 1000;
const WATCH_TTL_MS = 60 * 1000;
const PAGE_SIZE = 12;

const DAY_NAMES = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];
const DAY_LABELS = {
  monday: "Monday",
  tuesday: "Tuesday",
  wednesday: "Wednesday",
  thursday: "Thursday",
  friday: "Friday",
  saturday: "Saturday",
  sunday: "Sunday",
};

const catalogCache = { data: null, fetchedAt: 0, inflight: null };
const detailCache = new Map(); // slug -> { data, fetchedAt }
const detailInflight = new Map(); // slug -> Promise
const watchCache = new Map(); // `${slug}|${episodeId}` -> { data, fetchedAt }
const watchInflight = new Map();
let hydrateInflight = null;

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.expose = true;
  return err;
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function slugifyGenre(name) {
  return (
    normalizeText(name)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "lainnya"
  );
}

function isValidSlug(value) {
  return /^[a-z0-9][a-z0-9-]{0,200}$/i.test(String(value || ""));
}

function isValidEpisodeId(value) {
  return /^(local-)?\d+$/i.test(String(value || ""));
}

function mapStatus(rawStatus) {
  const status = String(rawStatus || "").toLowerCase();
  if (["current", "ongoing", "airing"].includes(status)) return "Ongoing";
  if (["finished", "completed", "complete", "ended"].includes(status)) return "Completed";
  return rawStatus ? String(rawStatus) : "Completed";
}

function scoreToString(score) {
  if (score === null || score === undefined || score === "") return null;
  const num = Number(score);
  if (!Number.isFinite(num) || num <= 0) return null;
  return String(num);
}

function splitSynopsis(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function genreListFrom(rawGenres) {
  const list = Array.isArray(rawGenres) ? rawGenres : [];
  const seen = new Set();
  const result = [];
  for (const genre of list) {
    const title =
      typeof genre === "string" ? genre : genre && (genre.title || genre.name || "");
    const cleanTitle = String(title || "").trim();
    if (!cleanTitle) continue;
    const genreId = slugifyGenre(
      typeof genre === "object" && genre && genre.genreId ? genre.genreId : cleanTitle,
    );
    if (seen.has(genreId)) continue;
    seen.add(genreId);
    result.push({ title: cleanTitle, genreId });
  }
  return result;
}

function extractList(rawSchedule) {
  const schedule = {};
  if (Array.isArray(rawSchedule)) {
    for (const day of DAY_NAMES) schedule[day] = [];
    for (const entry of rawSchedule) {
      const day = normalizeText(entry && (entry.day || entry.name));
      if (!DAY_NAMES.includes(day)) continue;
      const list = Array.isArray(entry.anime_list)
        ? entry.anime_list
        : Array.isArray(entry.animeList)
          ? entry.animeList
          : Array.isArray(entry.items)
            ? entry.items
            : [];
      schedule[day].push(...list);
    }
    return schedule;
  }
  if (rawSchedule && typeof rawSchedule === "object") {
    for (const day of DAY_NAMES) {
      const list = rawSchedule[day];
      schedule[day] = Array.isArray(list) ? list : [];
    }
    return schedule;
  }
  for (const day of DAY_NAMES) schedule[day] = [];
  return schedule;
}

async function buildCatalog(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const ongoing = Array.isArray(source.ongoing) ? source.ongoing : [];
  const top = Array.isArray(source.top) ? source.top : [];
  const movies = Array.isArray(source.movies) ? source.movies : [];
  const upcoming = Array.isArray(source.upcoming) ? source.upcoming : [];
  const schedule = extractList(source.schedule);

  const bySlug = new Map();
  const allItems = [
    ...ongoing,
    ...top,
    ...movies,
    ...upcoming,
    ...DAY_NAMES.flatMap((day) => schedule[day]),
  ];
  for (const item of allItems) {
    if (!item || !item.slug || !item.title) continue;
    // Item pertama (ongoing/top) lebih kaya data daripada item schedule.
    if (!bySlug.has(item.slug)) bySlug.set(item.slug, item);
  }

  return {
    ongoing,
    top,
    movies,
    upcoming,
    schedule,
    bySlug,
    fetchedAt: Date.now(),
  };
}

async function fetchCatalog() {
  if (catalogCache.data && Date.now() - catalogCache.fetchedAt < CATALOG_TTL_MS) {
    return catalogCache.data;
  }
  if (catalogCache.inflight) return catalogCache.inflight;

  catalogCache.inflight = (async () => {
    const res = await http.get("/api/catalogue.php", {
      timeout: 20000,
      headers: { Accept: "application/json" },
    });
    const data = await buildCatalog(res.data);
    if (data.bySlug.size === 0) {
      throw httpError(502, "Katalog anime sedang tidak tersedia");
    }
    catalogCache.data = data;
    catalogCache.fetchedAt = Date.now();
    // Hangatkan cache detail di latar belakang agar genre & rekomendasi cepat.
    hydrateAllDetails(data).catch((err) => {
      logger.error("ANIME", `Gagal memuat detail katalog: ${err.message}`);
    });
    return data;
  })();

  try {
    return await catalogCache.inflight;
  } finally {
    catalogCache.inflight = null;
  }
}

function getCachedDetail(slug) {
  const entry = detailCache.get(slug);
  if (!entry) return null;
  return entry.data;
}

async function fetchDetail(item, { force = false } = {}) {
  if (!item || !item.slug) throw httpError(404, "Anime tidak ditemukan");
  const slug = item.slug;
  const cached = detailCache.get(slug);
  if (!force && cached && Date.now() - cached.fetchedAt < DETAIL_TTL_MS) {
    return cached.data;
  }
  if (detailInflight.has(slug)) return detailInflight.get(slug);

  const promise = (async () => {
    if (!item.id) throw httpError(502, "ID anime tidak tersedia");
    const res = await http.get("/api/anime.php", {
      params: { id: item.id },
      headers: { Accept: "application/json" },
    });
    const data = res.data;
    if (!data || typeof data !== "object" || !data.title) {
      throw httpError(502, "Detail anime tidak valid");
    }
    detailCache.set(slug, { data, fetchedAt: Date.now() });
    return data;
  })();

  detailInflight.set(slug, promise);
  try {
    return await promise;
  } finally {
    detailInflight.delete(slug);
  }
}

async function hydrateAllDetails(catalog) {
  if (hydrateInflight) return hydrateInflight;
  hydrateInflight = (async () => {
    const items = [...catalog.bySlug.values()];
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        try {
          await fetchDetail(item);
        } catch (err) {
          logger.error("ANIME", `Detail ${item.slug} gagal dimuat: ${err.message}`);
        }
      }
    };
    const concurrency = Math.min(6, Math.max(1, items.length));
    await Promise.all(Array.from({ length: concurrency }, worker));
  })();
  try {
    return await hydrateInflight;
  } finally {
    hydrateInflight = null;
  }
}

function mapAnimeSummary(item, detail = null) {
  const title = item.title || (detail && detail.title) || "Tanpa Judul";
  const poster = item.poster || (detail && detail.poster) || "";
  const rawEpisodes =
    item.episodes !== null && item.episodes !== undefined
      ? item.episodes
      : detail && detail.episodes !== null && detail.episodes !== undefined
        ? detail.episodes
        : item.ready_episodes !== undefined && item.ready_episodes !== null
          ? item.ready_episodes
          : null;
  const rawDuration =
    (detail && detail.duration) || item.duration || null;
  const rawSynopsis =
    (detail && detail.synopsis) || item.synopsis || "";
  const rawYear = item.year || (detail && detail.year) || null;

  return {
    title: String(title),
    poster: String(poster || ""),
    animeId: String(item.slug),
    status: mapStatus(item.status || (detail && detail.status)),
    score: scoreToString(item.score !== undefined && item.score !== null ? item.score : detail && detail.score),
    episodes: rawEpisodes,
    latestReleaseDate: item.start || item.latestReleaseDate || null,
    lastReleaseDate: item.start || item.lastReleaseDate || null,
    season: rawYear ? String(rawYear) : "-",
    studios: item.studios || item.studio || "-",
    type: item.type || (detail && detail.type) || "-",
    duration: rawDuration ? `${rawDuration} min` : "-",
    japanese: item.title_jp || (detail && detail.title_jp) || "-",
    synopsis: { paragraphs: splitSynopsis(rawSynopsis) },
    genreList: genreListFrom((detail && detail.genres) || item.genres),
  };
}

function mapAnimeDetail(item, detail, catalog) {
  const summary = mapAnimeSummary(item, detail);
  const episodeRows = Array.isArray(detail.episode_rows) ? detail.episode_rows : [];
  const episodeList = episodeRows
    .filter((row) => row && Number(row.source_count) > 0)
    .slice()
    .sort((a, b) => {
      const diff = Number(a.episode_number) - Number(b.episode_number);
      if (Number.isFinite(diff) && diff !== 0) return diff;
      return Number(a.id) - Number(b.id);
    })
    .map((row) => ({
      episodeId: `${item.slug}~${row.id}`,
      eps: String(row.episode_number !== null && row.episode_number !== undefined ? row.episode_number : ""),
      title:
        row.title && !/^episode\s+\d+$/i.test(String(row.title))
          ? String(row.title)
          : `Episode ${row.episode_number}`,
      date: row.released_at || row.created_at || null,
      watchUrl: row.watch_url || `/watch/${item.slug}/episode/${row.id}/`,
    }));

  const myGenres = new Set(summary.genreList.map((g) => g.title.toLowerCase()));
  const scored = [];
  if (catalog && catalog.bySlug) {
    for (const other of catalog.bySlug.values()) {
      if (!other || other.slug === item.slug) continue;
      const otherDetail = getCachedDetail(other.slug);
      let shared = 0;
      if (otherDetail && myGenres.size > 0) {
        for (const genre of genreListFrom(otherDetail.genres)) {
          if (myGenres.has(genre.title.toLowerCase())) shared++;
        }
      }
      if (shared > 0) {
        scored.push({
          item: other,
          detail: otherDetail,
          shared,
          score: Number(other.score) || 0,
        });
      }
    }
  }
  scored.sort((a, b) => b.shared - a.shared || b.score - a.score);
  const recommendations = scored
    .slice(0, 10)
    .map((entry) => mapAnimeSummary(entry.item, entry.detail));

  if (recommendations.length < 6 && catalog && catalog.bySlug) {
    const existing = new Set([item.slug, ...recommendations.map((r) => r.animeId)]);
    for (const other of catalog.bySlug.values()) {
      if (recommendations.length >= 10) break;
      if (!other || existing.has(other.slug) || !other.poster) continue;
      existing.add(other.slug);
      recommendations.push(mapAnimeSummary(other, getCachedDetail(other.slug)));
    }
  }

  return {
    ...summary,
    episodeList,
    recommendedAnimeList: recommendations,
    batch: null,
  };
}

async function getCatalogItem(slug) {
  if (!isValidSlug(slug)) throw httpError(400, "Slug anime tidak valid");
  const catalog = await fetchCatalog();
  const item = catalog.bySlug.get(slug);
  if (!item) throw httpError(404, "Anime tidak ditemukan");
  return { catalog, item };
}

function parseEpisodeSlug(raw) {
  const value = String(raw || "").trim();
  const separator = value.lastIndexOf("~");
  if (separator <= 0 || separator === value.length - 1) {
    throw httpError(400, "Slug episode tidak valid");
  }
  const slug = value.slice(0, separator);
  const episodeId = value.slice(separator + 1);
  if (!isValidSlug(slug) || !isValidEpisodeId(episodeId)) {
    throw httpError(400, "Slug episode tidak valid");
  }
  return { slug, episodeId };
}

function parseServerId(raw) {
  const value = String(raw || "").trim();
  const parts = value.split("~");
  if (parts.length !== 3) throw httpError(400, "ID server tidak valid");
  const [slug, episodeId, indexRaw] = parts;
  if (!isValidSlug(slug) || !isValidEpisodeId(episodeId) || !/^\d{1,2}$/.test(indexRaw)) {
    throw httpError(400, "ID server tidak valid");
  }
  return { slug, episodeId, sourceIndex: Number(indexRaw) };
}

function extractSourcesFromHtml(html) {
  const text = String(html || "");
  const match =
    text.match(/<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i) ||
    text.match(/<script[^>]*>\s*(\{"poster"[\s\S]*?\})\s*<\/script>/i);
  if (!match) {
    throw httpError(502, "Sumber video tidak ditemukan pada halaman episode");
  }
  let parsed;
  try {
    parsed = JSON.parse(match[1].trim());
  } catch (err) {
    throw httpError(502, "Data sumber video tidak dapat dibaca");
  }
  const rawSources = Array.isArray(parsed && parsed.sources) ? parsed.sources : [];
  const sources = [];
  rawSources.forEach((source, index) => {
    if (!source || typeof source.url !== "string") return;
    let parsedUrl;
    try {
      parsedUrl = new URL(source.url);
    } catch (err) {
      return;
    }
    if (!["http:", "https:"].includes(parsedUrl.protocol)) return;
    sources.push({
      label: String(source.label || `Server ${sources.length + 1}`),
      url: parsedUrl.toString(),
      mode: String(source.mode || "video"),
    });
  });
  if (sources.length === 0) {
    throw httpError(404, "Episode belum memiliki sumber video");
  }
  return {
    poster: parsed && parsed.poster ? String(parsed.poster) : null,
    sources,
  };
}

async function fetchWatchData(slug, episodeId) {
  if (!isValidSlug(slug) || !isValidEpisodeId(episodeId)) {
    throw httpError(400, "Parameter episode tidak valid");
  }
  const cacheKey = `${slug}|${episodeId}`;
  const cached = watchCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < WATCH_TTL_MS) return cached.data;
  if (watchInflight.has(cacheKey)) return watchInflight.get(cacheKey);

  const promise = (async () => {
    const watchPath = `/watch/${encodeURIComponent(slug)}/episode/${encodeURIComponent(episodeId)}/`;
    const res = await http.get(watchPath, {
      responseType: "text",
      transformResponse: [(data) => data],
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: `${BASE_URL}/`,
      },
    });
    const data = extractSourcesFromHtml(res.data);
    watchCache.set(cacheKey, { data, fetchedAt: Date.now() });
    return data;
  })();

  watchInflight.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    watchInflight.delete(cacheKey);
  }
}

function detectQuality(source) {
  try {
    const decoded = decodeURIComponent(source.url);
    const match = decoded.match(/(\d{3,4})p(?:\b|[^a-z0-9])/i);
    if (match) return `${match[1]}p`;
  } catch (err) {
    // abaikan URL yang gagal di-decode
  }
  return source.label || "Default";
}

function buildBaseUrl(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim();
  const proto = forwardedProto || req.protocol || "https";
  const host = req.get("host");
  return `${proto}://${host}`;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderPlayerHtml({ sourceUrl, posterUrl, title }) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>${escapeHtml(title || "Krypton Player")}</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #000; overflow: hidden; }
  video { width: 100%; height: 100%; background: #000; object-fit: contain; outline: none; }
  #error {
    position: fixed; inset: 0; display: none; align-items: center; justify-content: center;
    flex-direction: column; gap: 12px; padding: 24px; box-sizing: border-box;
    color: #fff; background: rgba(0,0,0,.88); font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    text-align: center;
  }
  #error button {
    border: 0; border-radius: 8px; padding: 10px 18px; background: #fff; color: #000;
    font-weight: 700; font-size: 13px;
  }
</style>
</head>
<body>
<video id="player" controls playsinline webkit-playsinline autoplay preload="metadata"${posterUrl ? ` poster="${escapeHtml(posterUrl)}"` : ""}>
  <source src="${escapeHtml(sourceUrl)}" type="video/mp4">
</video>
<div id="error">
  <div>Video gagal dimuat. Coba muat ulang atau pilih server lain.</div>
  <button type="button" onclick="retry()">Coba Lagi</button>
</div>
<script>
(function () {
  var video = document.getElementById('player');
  var errorBox = document.getElementById('error');
  function post(message) {
    try {
      if (window.FullScreen && typeof window.FullScreen.postMessage === 'function') {
        window.FullScreen.postMessage(message);
      }
    } catch (e) {}
  }
  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }
  function handleFullscreenChange() {
    post(fullscreenElement() ? 'enter' : 'exit');
  }
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (eventName) {
    document.addEventListener(eventName, handleFullscreenChange);
  });
  video.addEventListener('dblclick', function () {
    if (video.requestFullscreen) {
      video.requestFullscreen().catch(function () {});
    } else if (video.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    }
  });
  video.addEventListener('error', function () {
    errorBox.style.display = 'flex';
  });
  var source = video.querySelector('source');
  if (source) {
    source.addEventListener('error', function () {
      errorBox.style.display = 'flex';
    });
  }
  window.retry = function () {
    errorBox.style.display = 'none';
    video.load();
    var playPromise = video.play();
    if (playPromise && playPromise.catch) playPromise.catch(function () {});
  };
  var playPromise = video.play();
  if (playPromise && playPromise.catch) playPromise.catch(function () {});
})();
</script>
</body>
</html>`;
}

function asyncAction(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 502;
      const message =
        err && err.expose ? err.message : "Gagal memuat data anime dari sumber";
      logger.error("ANIME", `${req.method} ${req.path} -> ${status}: ${err && err.message}`);
      if (res.headersSent) return;
      res.status(status).json({ error: message });
    }
  };
}

const home = asyncAction(async (req, res) => {
  const catalog = await fetchCatalog();
  const ongoingItems = Array.isArray(catalog.ongoing) ? catalog.ongoing : [];
  const ongoingSlugs = new Set(ongoingItems.map((item) => item.slug).filter(Boolean));

  const mappedOngoing = ongoingItems
    .filter((item) => item && item.slug && item.title)
    .map((item) => mapAnimeSummary(item, getCachedDetail(item.slug)));

  const topItems = Array.isArray(catalog.top) ? catalog.top : [];
  const completedItems = topItems.filter(
    (item) =>
      item &&
      item.slug &&
      item.title &&
      !ongoingSlugs.has(item.slug) &&
      mapStatus(item.status) !== "Ongoing",
  );
  const completedFallback = topItems.filter(
    (item) => item && item.slug && item.title && !ongoingSlugs.has(item.slug),
  );
  const mappedCompleted = (completedItems.length > 0 ? completedItems : completedFallback).map(
    (item) => mapAnimeSummary(item, getCachedDetail(item.slug)),
  );

  // Jika katalog sedang tidak mencantumkan ongoing, turunkan dari daftar top.
  const finalOngoing =
    mappedOngoing.length > 0
      ? mappedOngoing
      : topItems
          .filter((item) => item && item.slug && item.title && mapStatus(item.status) === "Ongoing")
          .map((item) => mapAnimeSummary(item, getCachedDetail(item.slug)));

  res.json({
    data: {
      ongoing: { animeList: finalOngoing },
      completed: { animeList: mappedCompleted },
    },
  });
});

const search = asyncAction(async (req, res) => {
  const query = normalizeText(req.query.q || req.query.query || "");
  if (!query) {
    return res.json({ data: { animeList: [] } });
  }
  const catalog = await fetchCatalog();
  const tokens = query.split(/\s+/).filter(Boolean);
  const matched = [];
  for (const item of catalog.bySlug.values()) {
    const haystack = normalizeText(
      [item.title, item.title_jp, item.slug, String(item.slug || "").replace(/-/g, " ")].join(" "),
    );
    if (tokens.every((token) => haystack.includes(token))) {
      matched.push(item);
    }
  }
  matched.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  const limited = matched.slice(0, 30);
  await Promise.allSettled(limited.map((item) => fetchDetail(item)));
  res.json({
    data: {
      animeList: limited.map((item) => mapAnimeSummary(item, getCachedDetail(item.slug))),
    },
  });
});

const detail = asyncAction(async (req, res) => {
  const { catalog, item } = await getCatalogItem(req.params.slug);
  let animeDetail;
  try {
    animeDetail = await fetchDetail(item, { force: true });
  } catch (err) {
    // Bila sumber sedang gagal, pakai data cache terakhir yang masih valid.
    const cached = getCachedDetail(item.slug);
    if (!cached) throw err;
    animeDetail = cached;
  }
  res.json({ data: mapAnimeDetail(item, animeDetail, catalog) });
});

const genreList = asyncAction(async (req, res) => {
  const catalog = await fetchCatalog();
  await hydrateAllDetails(catalog);
  const genres = new Map();
  for (const item of catalog.bySlug.values()) {
    const itemDetail = getCachedDetail(item.slug);
    const list = genreListFrom((itemDetail && itemDetail.genres) || item.genres);
    for (const genre of list) genres.set(genre.genreId, genre);
  }
  const sorted = [...genres.values()].sort((a, b) => a.title.localeCompare(b.title));
  res.json({ data: { genreList: sorted } });
});

const genreAnime = asyncAction(async (req, res) => {
  const slug = String(req.params.slug || "").trim().toLowerCase();
  if (!isValidSlug(slug)) throw httpError(400, "Slug genre tidak valid");
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const catalog = await fetchCatalog();
  await hydrateAllDetails(catalog);

  const matched = [];
  for (const item of catalog.bySlug.values()) {
    if (!item || !item.slug || !item.title) continue;
    const itemDetail = getCachedDetail(item.slug);
    const list = genreListFrom((itemDetail && itemDetail.genres) || item.genres);
    if (list.some((genre) => genre.genreId === slug)) {
      matched.push(mapAnimeSummary(item, itemDetail));
    }
  }
  matched.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));

  const totalPages = Math.max(1, Math.ceil(matched.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * PAGE_SIZE;
  const animeList = matched.slice(start, start + PAGE_SIZE);

  res.json({
    data: { animeList },
    pagination: {
      currentPage,
      totalPages,
      totalItems: matched.length,
      hasNextPage: currentPage < totalPages,
      hasPrevPage: currentPage > 1,
    },
  });
});

const schedule = asyncAction(async (req, res) => {
  const catalog = await fetchCatalog();
  const data = DAY_NAMES.map((day) => {
    const seen = new Set();
    const list = [];
    const pushItem = (item) => {
      if (!item || !item.slug || !item.title) return;
      if (seen.has(item.slug)) return;
      seen.add(item.slug);
      list.push({
        title: String(item.title),
        poster: String(item.poster || ""),
        slug: String(item.slug),
        animeId: String(item.slug),
      });
    };

    for (const item of catalog.schedule[day] || []) pushItem(item);
    for (const item of catalog.bySlug.values()) {
      if (normalizeText(item.day) === day) pushItem(item);
    }

    return { day: DAY_LABELS[day], anime_list: list };
  });
  res.json({ data });
});

const episode = asyncAction(async (req, res) => {
  const { slug, episodeId } = parseEpisodeSlug(req.params.episodeSlug);
  const { catalog, item } = await getCatalogItem(slug);
  const animeDetail = await fetchDetail(item);
  const rows = Array.isArray(animeDetail.episode_rows) ? animeDetail.episode_rows : [];
  const row = rows.find((entry) => String(entry.id) === String(episodeId));
  if (!row) throw httpError(404, "Episode tidak ditemukan");

  const watch = await fetchWatchData(slug, episodeId);
  const grouped = new Map();
  watch.sources.forEach((source, index) => {
    const qualityTitle = detectQuality(source);
    if (!grouped.has(qualityTitle)) grouped.set(qualityTitle, []);
    const serverLabel = source.label || `Server ${index + 1}`;
    grouped.get(qualityTitle).push({
      serverId: `${slug}~${episodeId}~${index}`,
      title: serverLabel,
    });
  });
  const qualities = [...grouped.entries()].map(([title, serverList]) => ({
    title,
    serverList,
  }));

  const rawTitle = row.title ? String(row.title).trim() : "";
  const displayTitle = /^episode\s+\d+$/i.test(rawTitle)
    ? `${animeDetail.title} Episode ${row.episode_number}`
    : rawTitle || `${animeDetail.title} Episode ${row.episode_number}`;

  res.json({
    data: {
      title: displayTitle,
      animeId: slug,
      episodeId: `${slug}~${episodeId}`,
      poster: animeDetail.poster || watch.poster || "",
      genreList: genreListFrom(animeDetail.genres),
      server: { qualities },
    },
  });
});

const server = asyncAction(async (req, res) => {
  const { slug, episodeId, sourceIndex } = parseServerId(req.params.serverId);
  const { item } = await getCatalogItem(slug);
  const animeDetail = await fetchDetail(item);
  const watch = await fetchWatchData(slug, episodeId);
  const source = watch.sources[sourceIndex];
  if (!source) throw httpError(404, "Server tidak tersedia untuk episode ini");
  const row = (Array.isArray(animeDetail.episode_rows) ? animeDetail.episode_rows : []).find(
    (entry) => String(entry.id) === String(episodeId),
  );

  const key = String((req.query && req.query.key) || "");
  const playerUrl = `${buildBaseUrl(req)}/api/anime/player?slug=${encodeURIComponent(
    slug,
  )}&ep=${encodeURIComponent(episodeId)}&index=${sourceIndex}&key=${encodeURIComponent(key)}`;

  res.json({
    data: {
      url: playerUrl,
      rawUrl: source.url,
      label: source.label,
      title: `${animeDetail.title} Episode ${row ? row.episode_number : episodeId}`,
    },
  });
});

const player = asyncAction(async (req, res) => {
  const slug = String(req.query.slug || "");
  const episodeId = String(req.query.ep || "");
  const indexRaw = String(req.query.index || "0");
  if (
    !isValidSlug(slug) ||
    !isValidEpisodeId(episodeId) ||
    !/^\d{1,2}$/.test(indexRaw)
  ) {
    throw httpError(400, "Parameter player tidak valid");
  }
  const sourceIndex = Number(indexRaw);
  const watch = await fetchWatchData(slug, episodeId);
  const source = watch.sources[sourceIndex];
  if (!source) throw httpError(404, "Server tidak tersedia untuk episode ini");

  let title = "Krypton Player";
  try {
    const catalog = await fetchCatalog();
    const item = catalog.bySlug.get(slug);
    if (item && item.title) title = `${item.title} - Krypton Player`;
  } catch (err) {
    // judul hanya pelengkap
  }

  res.set({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.send(
    renderPlayerHtml({
      sourceUrl: source.url,
      posterUrl: watch.poster,
      title,
    }),
  );
});

module.exports = {
  home,
  search,
  detail,
  genreList,
  genreAnime,
  schedule,
  episode,
  server,
  player,
  // diekspor untuk pengujian lokal
  _internal: {
    fetchCatalog,
    fetchDetail,
    fetchWatchData,
    hydrateAllDetails,
    resetCaches() {
      catalogCache.data = null;
      catalogCache.fetchedAt = 0;
      catalogCache.inflight = null;
      detailCache.clear();
      detailInflight.clear();
      watchCache.clear();
      watchInflight.clear();
      hydrateInflight = null;
    },
  },
};
