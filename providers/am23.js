/**
 * AnimeD23 (wvw.animed23.com) - plugin para Nuvio
 * Flujo: TMDB -> pagina de la serie /anime/<slug>/ -> episodio /<numero>/capitulo/<slug>-ep-M/
 *        -> iframe https://animed23.online/container.php?id=<ID>
 *        -> container.php?id=<ID>&open=1 (pantalla de idiomas) -> &lang=LAT|SUB|... (botones data-player-url)
 *        -> extractor por servidor.
 * Slugs de serie: ver seriesSlugs (AniList da el titulo romaji y el del arco; /?s= es el respaldo).
 * Idiomas vistos: SUB, LAT, CAST. Servidores vistos en LAT/CAST: Byse, Omega (mp4 en archive.org), MEGA, Epsilon, Abyss.
 * En SUB: Byse, Omega, MEGA, OK (ok.ru), Abyss. Nota: en SUB el Omega esta roto en la propia pagina del sitio (da 403), no es fallo del plugin.
 */
if (typeof globalThis.setTimeout !== "function") {
  globalThis.setTimeout = function () { return 1; };
  globalThis.clearTimeout = function () {};
}

var AD_BASE = "https://wvw.animed23.com";
var TMDB_API_KEY = "56db0ec297530920213e1503706b81ff";
var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
var MOBILE_UA = "Mozilla/5.0 (Linux; Android 13; moto g82 5G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36";

// Activa/desactiva servidores. Nada de esto se ha probado todavia contra el sitio real.
var ENABLED_SOURCES = {
  Omega: true,     // mp4 directo en archive.org; PROBADO: reproduce (LAT). En SUB esta roto en el sitio
  Okru: true,      // ok.ru (solo en SUB); PROBADO: reproduce
  Epsilon: false,  // sin extractor. peeplayer.com cifra los segmentos en el navegador (intercambio de claves /kx + AES-CBC por segmento): no hay .m3u8 usable. En algunos animes es ytplay.rpmvid.com (/api/public/resolve?file1=...), sin investigar
  Abyss: false,    // abyssplayer.com: la pagina abre bien, pero el campo "media" del JSON base64 va cifrado y lo descifra core.bundle.js (no visto)
  Byse: false,     // bysesukior.com: descartado (antibot)
  MEGA: false      // mega.nz: cifrado en el cliente, no sirve para un plugin
};
// Servidores sin extractor cuyo HTML se vuelca en pantalla cuando DEBUG esta activo
// Epsilon solo se vuelca si NO es peeplayer.com (ese ya se conoce)
var DUMP_SOURCES = { Epsilon: false, Abyss: false };

var VERSION = "2.5"; // se muestra en el diagnostico para saber que copia del plugin esta cargando Nuvio
var DEBUG = false; // el diagnostico solo aparece en pantalla cuando no sale ningun video
var DUMP_MAX = 30000; // maximo de caracteres por volcado
var TRACE = [];
var DUMPS = [];
function trace(msg) { TRACE.push(String(msg).replace(/\s+/g, " ").slice(0, 300)); }
function dump(title, text) { DUMPS.push({ title: String(title), text: String(text || "") }); }

var SERVER_ORDER = ["Omega", "Okru", "Epsilon", "Abyss", "Byse", "MEGA"];
var LANG_ORDER = ["LAT", "CAST", "CAS", "ESP", "SUB"];
var LANG_NAMES = { LAT: "Latino", CAST: "Castellano", CAS: "Castellano", ESP: "Castellano", SUB: "Subtitulado" };
var LANG_FALLBACK = ["LAT", "SUB"]; // si la pantalla open=1 no deja ver los idiomas

// ---------- utilidades ----------
function norm(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}
function slugify(s) {
  return norm(s).replace(/['\u2019`]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function decodeEntities(s) {
  return String(s || "")
    .replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#0?38;/g, "&").replace(/&#x26;/gi, "&").replace(/&amp;/g, "&");
}
function shortErr(e) { return String(e && e.message || e).replace(/ en https?:\/\/\S+/, ""); }
function hostOf(u) { var m = /^(?:https?:)?\/\/([^\/?#:]+)/i.exec(String(u || "")); return m ? m[1].toLowerCase() : "?"; }
function originOf(u) { var m = /^(https?:\/\/[^\/?#]+)/i.exec(String(u || "")); return m ? m[1] : ""; }
// Solo cuenta como bloqueo con HTTP 403/429/503 o con el texto del reto. (La pagina 404 normal trae scripts de Cloudflare y no es un bloqueo.)
function looksBlocked(html, status) {
  var txt = /just a moment|attention required|enable javascript and cookies/i.test(html || "");
  if (txt) return true;
  return (status === 403 || status === 429 || status === 503) && /cf-chl|challenge-platform|cloudflare/i.test(html || "");
}
function withTimeout(promise, ms, label) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var t = setTimeout(function () {
      if (!done) { done = true; reject(new Error((label || "operacion") + ": timeout")); }
    }, ms);
    promise.then(function (v) { if (!done) { done = true; clearTimeout(t); resolve(v); } },
      function (e) { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
}
function browserHeaders(referer) {
  var h = {
    "User-Agent": MOBILE_UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "es-419,es;q=0.9",
    "Upgrade-Insecure-Requests": "1",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": referer ? "cross-site" : "none",
    "Sec-Fetch-User": "?1"
  };
  if (referer) h["Referer"] = referer;
  return h;
}
async function fetchPage(url, headers) {
  var resp = await fetch(url, { headers: Object.assign({ "User-Agent": UA }, headers || {}) });
  var text = "";
  try { text = await resp.text(); } catch (_) { /* cuerpo no legible */ }
  return { ok: resp.ok, status: resp.status, text: text };
}

// ---------- TMDB ----------
async function getTMDBInfo(tmdbId, season) {
  var base = "https://api.themoviedb.org/3/tv/" + tmdbId + "?api_key=" + TMDB_API_KEY;
  var langs = ["en-US", "es-MX"];
  var titles = [];
  var main = null;
  for (var i = 0; i < langs.length; i++) {
    try {
      var d = await fetch(base + "&language=" + langs[i], { headers: { "User-Agent": UA } }).then(function (r) { return r.json(); });
      if (!d || d.success === false) continue;
      if (!main) main = d;
      [d.name, d.original_name].forEach(function (t) { if (t && titles.indexOf(t) === -1) titles.push(t); });
    } catch (e) { /* siguiente idioma */ }
  }
  if (!main) return null;
  // Solo titulos con letras latinas sirven para armar slugs
  var latin = titles.filter(function (t) { return slugify(t).length >= 2; });
  var year = main.first_air_date ? parseInt(String(main.first_air_date).slice(0, 4), 10) : null;
  var info = { titles: latin, year: year, seasonName: "", airDate: null };
  // Fecha de estreno y nombre de la temporada (sirven para ubicar el arco en AniList)
  try {
    var sd = await fetch("https://api.themoviedb.org/3/tv/" + tmdbId + "/season/" + season + "?api_key=" + TMDB_API_KEY + "&language=en-US", { headers: { "User-Agent": UA } }).then(function (r) { return r.json(); });
    if (sd && sd.success !== false) { info.airDate = sd.air_date || null; info.seasonName = sd.name || ""; }
  } catch (e) { /* sin datos de temporada */ }
  if (!info.airDate && season === 1) info.airDate = main.first_air_date || null;
  return info;
}
function dateDays(str) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(str || ""));
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
}

// ---------- similitud de titulos ----------
var STOP = ["the", "a", "an", "of", "and", "no", "wa", "wo", "ni", "to", "ga", "de", "la", "el", "los", "las", "y", "en", "del"];
function stripSeasonWords(s) {
  return String(s || "")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\s+season\b/gi, " ")
    .replace(/\bseason\s*\d{1,2}\b/gi, " ")
    .replace(/\btemporada\s*\d{1,2}\b/gi, " ")
    .replace(/\bpart\s*\d{1,2}\b/gi, " ");
}
function tokens(s) {
  var seen = {}, out = [];
  slugify(stripSeasonWords(s)).split("-").forEach(function (w) {
    if (w && STOP.indexOf(w) === -1 && !seen[w]) { seen[w] = true; out.push(w); }
  });
  return out;
}
function similarity(a, b) {
  var A = tokens(a), B = tokens(b);
  if (!A.length || !B.length) return 0;
  if (A.join("") === B.join("")) return 1;
  var setB = {};
  B.forEach(function (w) { setB[w] = true; });
  var inter = A.filter(function (w) { return setB[w]; }).length;
  return 2 * inter / (A.length + B.length);
}
function bestSimilarity(text, titles) {
  var best = 0;
  titles.forEach(function (t) { var s = similarity(text, t); if (s > best) best = s; });
  return best;
}

// ---------- AniList: titulo romaji y titulo del arco ----------
// El sitio usa el titulo romaji ("Ushiro no Shoumen Kamui-san") y a veces trata un arco como serie aparte
// ("Tokyo Revengers: Santen Sensou-hen"). TMDB no da esos nombres; AniList si.
// Devuelve { related: [nombres de entradas parecidas], arc: [nombres de la entrada que estrena en la fecha de la temporada] }
async function getAniList(info) {
  var out = { related: [], arc: [] };
  var airDays = dateDays(info.airDate);
  var query = "query ($search: String) { Page(page: 1, perPage: 15) { media(search: $search, type: ANIME, sort: SEARCH_MATCH) { title { romaji english } synonyms startDate { year month day } } } }";
  var queries = info.titles.slice(0, 2);
  for (var qi = 0; qi < queries.length; qi++) {
    try {
      var resp = await fetch("https://graphql.anilist.co", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ query: query, variables: { search: queries[qi] } })
      });
      if (!resp.ok) { trace("AniList HTTP " + resp.status); continue; }
      var json = await resp.json();
      var media = (json && json.data && json.data.Page && json.data.Page.media) || [];
      var best = null, bestDiff = 1e9;
      media.forEach(function (m) {
        var names = [m.title && m.title.romaji, m.title && m.title.english].concat(m.synonyms || []).filter(Boolean);
        var diff = 1e9;
        var sd = m.startDate || {};
        if (airDays !== null && sd.year) diff = Math.abs(Math.floor(Date.UTC(sd.year, (sd.month || 1) - 1, sd.day || 15) / 86400000) - airDays);
        var related = names.some(function (n) { return info.titles.some(function (t) { return similarity(n, t) >= 0.5; }); }) || diff <= 7;
        if (!related) return;
        names.forEach(function (n) { if (slugify(n).length >= 2 && out.related.indexOf(n) === -1) out.related.push(n); });
        if (diff < bestDiff) { bestDiff = diff; best = m; }
      });
      if (best && bestDiff <= 60) {
        var arcNames = [best.title.romaji, best.title.english].concat((best.synonyms || []).filter(function (n) { return slugify(n).length >= 4; }).slice(0, 4)).filter(Boolean);
        arcNames.forEach(function (n) { if (slugify(n).length >= 2 && out.arc.indexOf(n) === -1) out.arc.push(n); });
        trace("AniList: entrada por fecha (" + bestDiff + " dias): " + (best.title.romaji || best.title.english));
        break;
      }
      trace("AniList '" + queries[qi] + "': " + media.length + " resultados, ninguno estrena cerca de " + (info.airDate || "?"));
    } catch (e) {
      trace("AniList fallo: " + shortErr(e));
    }
  }
  out.related = out.related.slice(0, 12);
  return out;
}

// ---------- pagina del episodio ----------
// Formas vistas en el sitio:
//   black-clover-ep-1                          (temporada 1)
//   black-clover-temporada-2-ep-5              (temporada 2 de la misma serie)
//   tokyo-revengers-santen-sensou-hen-ep-8     (arco como serie aparte, sin "temporada")
//   ushiro-no-shoumen-kamui-san-ep-1           (titulo romaji)
function baseSlugsOf(info) {
  var bases = [];
  info.titles.forEach(function (t) {
    var b = slugify(stripSeasonWords(t));
    if (b && bases.indexOf(b) === -1) bases.push(b);
  });
  return bases;
}
var ROMAN = ["", "", "ii", "iii", "iv", "v", "vi"];
// Posibles nombres de la pagina de la serie, del mas probable al menos probable
function seriesSlugs(info, season, arc) {
  var bases = baseSlugsOf(info);
  var out = [];
  function add(x) { if (x && x.length >= 2 && out.indexOf(x) === -1) out.push(x); }
  if (season > 1) {
    (arc || []).forEach(function (t) { var sl = slugify(t); if (bases.indexOf(sl) === -1) add(sl); });
    var sn = info.seasonName;
    if (sn && !/^(season|temporada|specials?|especiales?)\b/i.test(sn) && slugify(sn).length >= 4) {
      bases.forEach(function (b) { add(slugify(b + " " + sn)); });
    }
    bases.forEach(function (b) {
      add(b + "-temporada-" + season);
      if (ROMAN[season]) add(b + "-" + ROMAN[season]);
      add(b + "-" + season);
    });
  } else {
    bases.forEach(add);
    (arc || []).forEach(function (t) { add(slugify(t)); });
  }
  return out;
}
// Busca el iframe del reproductor: .../container.php?id=<ID>
function findContainer(html) {
  var m = /(?:https?:)?(?:\\?\/){2}([a-z0-9.-]+)(?:\\?\/)container\.php\?id=([A-Za-z0-9_-]+)/i.exec(html || "");
  return m ? { host: m[1].toLowerCase(), id: m[2] } : null;
}
function pageTitle(html) {
  var m = /<title[^>]*>([^<]*)<\/title>/i.exec(html || "");
  return m ? decodeEntities(m[1]).trim() : "";
}
// "Black Clover Temporada 2 ep. 5 Sub Espanol Online - AnimeD23" -> "Black Clover"
function cleanPageTitle(t) {
  return stripSeasonWords(String(t || "").replace(/\s+(sub|latino|castellano)\b.*$/i, "").replace(/\bep\.?\s*\d+.*$/i, ""));
}
async function probeEpisode(url) {
  var slug = url.replace(/\/+$/, "").split("/").pop();
  try {
    var r = await fetchPage(url, { "Referer": AD_BASE + "/" });
    var cont = findContainer(r.text);
    if (cont) return { url: url, slug: slug, html: r.text, container: cont, status: r.status };
    if (looksBlocked(r.text, r.status)) return { blocked: true, slug: slug, status: r.status };
    return { slug: slug, status: r.status, noContainer: r.ok };
  } catch (e) {
    return { slug: slug, error: shortErr(e) };
  }
}
// Abre la pagina de la serie y devuelve el enlace del episodio pedido (con su numero: /123/capitulo/...)
// marked: el nombre de la serie ya indica la temporada (o es el arco), asi que vale un episodio sin "temporada-N"
async function episodeFromSeries(seriesSlug, season, episode, verifyTitles, marked) {
  try {
    var r = await fetchPage(AD_BASE + "/anime/" + seriesSlug + "/", { "Referer": AD_BASE + "/" });
    if (!r.ok) {
      if (r.status !== 404) trace("serie " + seriesSlug + ": HTTP " + r.status + (looksBlocked(r.text, r.status) ? " (bloqueado)" : ""));
      return null;
    }
    var items = r.text.match(/<li\b[^>]*\basan-episodio-item\b[\s\S]*?<\/li>/gi);
    var area = items ? items.join("\n") : r.text;
    var re = /(?:\/(\d+))?\/capitulo\/([a-z0-9%_.\-]+)\/?["'#?]/gi, m, total = 0;
    var title = pageTitle(r.text).replace(/\s*[-|\u2013]\s*AnimeD23.*$/i, "");
    var sim = Math.max(bestSimilarity(title, verifyTitles), bestSimilarity(seriesSlug.replace(/-/g, " "), verifyTitles));
    while ((m = re.exec(area))) {
      total++;
      var sm = /^(.*?)(?:-temporada-(\d+))?-ep-(\d+)$/.exec(m[2]);
      if (!sm || parseInt(sm[3], 10) !== episode) continue;
      // Descarta enlaces de otras series que la pagina muestre a los lados
      if (similarity(sm[1].replace(/-/g, " "), seriesSlug.replace(/-/g, " ")) < 0.5) continue;
      var linkSeason = sm[2] ? parseInt(sm[2], 10) : null;
      if (season > 1 ? !(linkSeason === season || (linkSeason === null && marked)) : (linkSeason !== null && linkSeason !== 1)) continue;
      if (sim < 0.5) { trace("serie " + seriesSlug + ": el titulo '" + title + "' no coincide"); return null; }
      return AD_BASE + (m[1] ? "/" + m[1] : "") + "/capitulo/" + m[2] + "/";
    }
    trace("serie " + seriesSlug + ": HTTP " + r.status + ", " + total + " enlaces, sin el episodio " + episode);
  } catch (e) {
    trace("serie " + seriesSlug + " fallo: " + shortErr(e));
  }
  return null;
}
// Prueba varias paginas de serie en paralelo (en orden de preferencia)
async function trySeries(slugs, season, episode, verifyTitles, markedList, label) {
  if (!slugs.length) return null;
  trace(label + " series: " + slugs.join(", "));
  var urls = await Promise.all(slugs.map(function (sl) {
    var marked = markedList.indexOf(sl) !== -1;
    return episodeFromSeries(sl, season, episode, verifyTitles, marked);
  }));
  for (var i = 0; i < urls.length; i++) {
    if (!urls[i]) continue;
    var p = await probeEpisode(urls[i]);
    if (p.container) return p;
    trace("episodio " + urls[i] + ": HTTP " + (p.status || p.error) + " sin reproductor");
  }
  return null;
}
// Respaldo: buscador del sitio (/?s=). Sus resultados enlazan a paginas de serie /anime/<slug>/
async function searchSeriesSlugs(queries, matchTitles) {
  var scored = {};
  for (var i = 0; i < queries.length; i++) {
    try {
      var r = await fetchPage(AD_BASE + "/?s=" + encodeURIComponent(queries[i]), { "Referer": AD_BASE + "/" });
      var re = /href=["'](?:https?:\/\/(?:[a-z0-9]+\.)?animed23\.com)?\/anime\/([a-z0-9][a-z0-9\-]*)\/?["']/gi, m, n = 0;
      while ((m = re.exec(r.text))) {
        n++;
        var sim = bestSimilarity(m[1].replace(/-/g, " "), matchTitles);
        if (sim >= 0.5 && (scored[m[1]] === undefined || sim > scored[m[1]])) scored[m[1]] = sim;
      }
      trace("busqueda /?s=" + queries[i] + ": HTTP " + r.status + ", " + n + " enlaces /anime/, " + Object.keys(scored).length + " series parecidas");
    } catch (e) {
      trace("busqueda /?s=" + queries[i] + " fallo: " + shortErr(e));
    }
    if (Object.keys(scored).length >= 3) break;
  }
  return Object.keys(scored).sort(function (a, b) { return scored[b] - scored[a]; }).slice(0, 4);
}
// Nombre que ya indica la temporada pedida
function hasSeasonMark(slug, season) {
  return new RegExp("-(?:(?:temporada|season)-)?" + season + "$").test(slug) || (!!ROMAN[season] && new RegExp("-" + ROMAN[season] + "(?:-|$)").test(slug));
}
async function findEpisodePage(info, season, episode) {
  var tried = [];
  function fresh(list) { var out = list.filter(function (x) { return tried.indexOf(x) === -1; }); tried = tried.concat(out); return out; }
  var verifyTitles = info.titles.slice();

  // 1) Nombres que salen de TMDB
  var first = seriesSlugs(info, season, null).slice(0, 6);
  var page = await trySeries(fresh(first), season, episode, verifyTitles, first, "TMDB");
  if (page) return page;

  // 2) Titulo romaji / del arco desde AniList
  var al = await getAniList(info);
  trace("AniList: " + al.related.length + " nombres relacionados; arco: " + (al.arc.join(" | ") || "ninguno"));
  verifyTitles = verifyTitles.concat(al.arc);
  var arcInfo = { titles: al.arc, seasonName: "" };
  var second = seriesSlugs(info, season, al.arc).concat(season > 1 ? seriesSlugs(arcInfo, season, null) : []);
  if (season === 1 && !al.arc.length) {
    al.related.slice(0, 4).forEach(function (n) { second.push(slugify(n)); });
  }
  second = second.filter(function (x, i) { return second.indexOf(x) === i; });
  page = await trySeries(fresh(second).slice(0, 8), season, episode, verifyTitles, second, "AniList");
  if (page) return page;

  // 3) Buscador del sitio
  var queries = info.titles.slice(0, 2).concat(al.arc.slice(0, 2));
  var found = await searchSeriesSlugs(queries, verifyTitles.concat(al.related.slice(0, 6)));
  var marked = found.filter(function (x) { return hasSeasonMark(x, season); });
  return trySeries(found, season, episode, verifyTitles.concat(al.related.slice(0, 6)), marked, "Buscador");
}

// ---------- reproductor (container.php) ----------
function attr(tag, name) {
  var m = new RegExp("\\b" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", "i").exec(tag);
  return m ? decodeEntities(m[2] !== undefined ? m[2] : m[3]) : "";
}
// Botones: <button class="embed-tab" data-player-url="..." data-player-kind="iframe|video" data-player-label="Byse" title="Byse · 1080p">
function parseServers(html) {
  var out = [], seen = {};
  var re = /<button\b[^>]*\bdata-player-url\s*=[^>]*>/gi, m;
  while ((m = re.exec(html || ""))) {
    var tag = m[0];
    var url = attr(tag, "data-player-url");
    if (!url || seen[url]) continue;
    seen[url] = true;
    var q = /(\d{3,4})p/i.exec(attr(tag, "title"));
    out.push({
      url: url,
      kind: attr(tag, "data-player-kind") || "iframe",
      label: attr(tag, "data-player-label") || hostOf(url),
      quality: q ? q[1] + "p" : ""
    });
  }
  return out;
}
function parseLangs(html) {
  var out = [], m;
  var re = /(?:&amp;|&|\?)lang=([A-Za-z_-]+)/g;
  while ((m = re.exec(html || ""))) {
    var l = m[1].toUpperCase();
    if (out.indexOf(l) === -1) out.push(l);
  }
  return out;
}
async function fetchLangPage(cont, lang, episodeUrl) {
  var openUrl = "https://" + cont.host + "/container.php?id=" + cont.id + "&open=1";
  var url = openUrl + "&lang=" + lang;
  var variants = [
    { tag: "A", headers: { "Referer": openUrl } },
    { tag: "B", headers: { "Referer": episodeUrl } },
    { tag: "C", headers: { "Referer": AD_BASE + "/" } },
    { tag: "D", headers: {} }
  ];
  var notes = [];
  for (var i = 0; i < variants.length; i++) {
    try {
      var r = await fetchPage(url, variants[i].headers);
      var servers = parseServers(r.text);
      if (servers.length) {
        if (i > 0) trace(lang + ": servidores leidos con variante " + variants[i].tag);
        return servers;
      }
      notes.push(variants[i].tag + " HTTP " + r.status + (looksBlocked(r.text, r.status) ? " bloqueado" : " sin botones"));
      if (i === variants.length - 1 || DEBUG) dump("container lang=" + lang + " (variante " + variants[i].tag + ", HTTP " + r.status + ")", r.text);
    } catch (e) {
      notes.push(variants[i].tag + " " + shortErr(e));
    }
  }
  trace(lang + ": sin servidores (" + notes.join("; ") + ")");
  return [];
}

// ---------- extractores ----------
function sourceKey(s) {
  var h = hostOf(s.url), l = norm(s.label);
  if (s.kind === "video" || /(^|\.)archive\.org$/.test(h)) return "Omega";
  if (/peeplayer/.test(h) || l === "epsilon") return "Epsilon";
  if (/abyss/.test(h) || l === "abyss") return "Abyss";
  if (/(^|\.)ok\.ru$/.test(h) || l === "ok" || l === "okru") return "Okru";
  if (/byse|filemoon/.test(h) || l === "byse") return "Byse";
  if (/(^|\.)mega\.nz$/.test(h) || l === "mega") return "MEGA";
  return "";
}
function playHeaders(ctx) {
  return { "Referer": ctx.embedOrigin + "/", "Origin": ctx.embedOrigin, "User-Agent": UA };
}
// Enlace directo (mp4 o m3u8): comprueba que responda y lo entrega tal cual
async function extractDirect(srv, ctx) {
  var url = srv.url;
  var headers = playHeaders(ctx);
  var isHls = /\.m3u8(\?|$)/i.test(url);
  if (isHls) {
    var r = await fetchPage(url, headers);
    if (!r.ok) throw new Error("m3u8 HTTP " + r.status);
    if (r.text.indexOf("#EXTM3U") !== 0) throw new Error("m3u8 no empieza con #EXTM3U");
    return { url: url, headers: headers, type: "hls", tag: "HLS" };
  }
  try {
    var resp = await fetch(url, { headers: { "User-Agent": UA, "Range": "bytes=0-1" } });
    if (!resp.ok && resp.status !== 206) throw new Error("mp4 HTTP " + resp.status);
    var ct = "";
    try { ct = (resp.headers && resp.headers.get && resp.headers.get("content-type")) || ""; } catch (_) { /* no legible */ }
    if (/text\/html/i.test(ct)) throw new Error("mp4: el servidor devolvio una pagina HTML");
  } catch (e) {
    if (/^mp4/.test(shortErr(e))) throw e;
    trace(srv.label + ": no se pudo verificar (" + shortErr(e) + "); se ofrece igual");
  }
  return { url: url, headers: headers, tag: "MP4" };
}
// ---- Okru (portado de animejara.js; sin probar) ----
function okDecode(t) {
  return String(t || "").replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
var OK_QUALITY = ["mobile", "lowest", "low", "sd", "hd", "full", "quad", "ultra"];
function parseOkru(html) {
  var m = /data-options=(["'])([\s\S]*?)\1/.exec(html);
  var meta = null;
  if (m) {
    try {
      var opts = JSON.parse(okDecode(m[2]));
      var raw = opts && opts.flashvars && opts.flashvars.metadata;
      meta = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch (e) { /* se prueba con regex */ }
  }
  var out = [];
  if (meta) {
    var hls = meta.hlsManifestUrl || meta.hlsMasterPlaylistUrl || meta.ondemandHls;
    if (hls) out.push({ url: hls, type: "hls", tag: "HLS" });
    var vids = (meta.videos || []).filter(function (v) { return v && v.url; });
    vids.sort(function (a, b) { return OK_QUALITY.indexOf(b.name) - OK_QUALITY.indexOf(a.name); });
    if (vids[0]) out.push({ url: vids[0].url, tag: "MP4 " + vids[0].name });
    return out;
  }
  var txt = okDecode(html).replace(/\\u0026/g, "&").replace(/\\\//g, "/");
  var hm = /"hlsManifestUrl"\s*:\s*"([^"]+)"/.exec(txt) || /"ondemandHls"\s*:\s*"([^"]+)"/.exec(txt);
  if (hm) out.push({ url: hm[1], type: "hls", tag: "HLS" });
  return out;
}
async function extractOkru(srv, ctx) {
  var url = srv.url.indexOf("//") === 0 ? "https:" + srv.url : srv.url;
  var r = await fetchPage(url, { "Referer": ctx.embedOrigin + "/" });
  if (!r.ok) throw new Error("okru HTTP " + r.status);
  var list = parseOkru(r.text);
  if (!list.length) {
    trace("okru: sin video; " + r.text.length + " caracteres, data-options=" + (/data-options=/.test(r.text) ? "si" : "no"));
    throw new Error("okru: no se encontro el video");
  }
  return list.map(function (v) {
    var o = { url: v.url, tag: v.tag, headers: { "Referer": "https://ok.ru/", "User-Agent": UA } };
    if (v.type) o.type = v.type;
    return o;
  });
}

// ---- Volcado compacto de un servidor sin extractor (DEBUG) ----
// Texto alrededor de las palabras clave que delatan de donde sale el enlace del video
var DUMP_KEYS = /m3u8|\.mp4|["']?sources?["']?\s*[:=]|["']file["']\s*:|atob\(|eval\(|JSON\.parse|decrypt|crypto\.subtle|\bAES\b|fetch\(|\/api\//ig;
function compactDump(html, status) {
  var src = [], inl = [], m;
  var reS = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  while ((m = reS.exec(html))) {
    var sm = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(m[1]);
    if (sm) src.push(sm[1]); else if (m[2].trim().length > 20) inl.push(m[2]);
  }
  var out = "HTTP " + status + " | " + html.length + " car | bloqueado: " + (looksBlocked(html, status) ? "si" : "no") +
    "\ntitulo: " + pageTitle(html) +
    "\nscripts externos (" + src.length + "): " + src.map(function (u) { return u.replace(/^https?:\/\//, ""); }).join(" , ") +
    "\nscripts inline: " + inl.length + " (tamanos " + inl.map(function (x) { return x.length; }).join(",") + ")";
  // Cadenas largas (posibles datos cifrados o codificados)
  var longs = [], lm, reL = /["'`]([A-Za-z0-9+\/=_\-%\\.:{}",\[\]]{200,})["'`]/g;
  var body = inl.join("\n");
  while ((lm = reL.exec(body)) && longs.length < 5) longs.push(lm[1].length + " car: " + lm[1].slice(0, 100));
  out += "\ncadenas largas en scripts inline (" + longs.length + "): " + longs.join(" || ");
  // Contexto de palabras clave (HTML + scripts), sin repetir zonas
  var hits = [], last = -1, km;
  var all = html;
  DUMP_KEYS.lastIndex = 0;
  while ((km = DUMP_KEYS.exec(all)) && hits.length < 14) {
    if (km.index < last) continue;
    var a = Math.max(0, km.index - 120), b = Math.min(all.length, km.index + 200);
    hits.push(all.slice(a, b).replace(/\s+/g, " ").replace(/[A-Za-z0-9+\/=_%-]{60,}/g, function (t) { return "<" + t.length + " car>"; }));
    last = b;
  }
  out += "\n--- palabras clave (" + hits.length + ") ---\n" + hits.join("\n..\n");
  return out;
}
async function dumpEmbed(srv, ctx) {
  var r = await fetchPage(srv.url, browserHeaders(ctx.embedOrigin + "/"));
  var html = r.text || "";
  dump(srv.label + " " + srv.url, compactDump(html, r.status));
  trace(srv.label + ": volcado HTTP " + r.status + ", " + html.length + " caracteres");
}
var EXTRACTORS = { Omega: extractDirect, Okru: extractOkru };

// ---------- punto de entrada ----------
async function core(tmdbId, type, season, episode) {
  if (type !== "tv") {
    trace("tipo '" + type + "': peliculas no implementadas en v" + VERSION + " (falta ver una pagina de pelicula del sitio)");
    return [];
  }
  var s = parseInt(season, 10) || 1;
  var e = parseInt(episode, 10) || 1;
  var info = await getTMDBInfo(tmdbId, s);
  if (!info || !info.titles.length) { trace("TMDB: sin datos para " + tmdbId); return []; }
  trace("TMDB " + tmdbId + " T" + s + "E" + e + ": " + info.titles.join(" | ") + " (temporada: " + (info.seasonName || "?") + ", estreno " + (info.airDate || "?") + ")");

  var page = await findEpisodePage(info, s, e);
  if (!page) { trace("no se encontro la pagina del episodio"); return []; }
  trace("pagina: " + page.url + " -> iframe " + page.container.host + " id " + page.container.id);
  var cont = page.container;
  var ctx = { embedOrigin: "https://" + cont.host };

  // Pantalla de idiomas
  var langs = [];
  try {
    var openUrl = "https://" + cont.host + "/container.php?id=" + cont.id + "&open=1";
    var op = await fetchPage(openUrl, { "Referer": page.url });
    langs = parseLangs(op.text);
    trace("open=1: HTTP " + op.status + ", idiomas: " + (langs.join(",") || "ninguno") + (looksBlocked(op.text, op.status) ? " (bloqueado)" : ""));
  } catch (err) {
    trace("open=1 fallo: " + shortErr(err));
  }
  if (!langs.length) { langs = LANG_FALLBACK.slice(); trace("idiomas por defecto: " + langs.join(",")); }

  var perLang = await Promise.all(langs.map(function (lang) {
    return fetchLangPage(cont, lang, page.url).then(function (servers) { return { lang: lang, servers: servers }; });
  }));

  var jobs = [];
  perLang.forEach(function (pl) {
    trace(pl.lang + ": " + pl.servers.length + " servidores (" + pl.servers.map(function (x) { return x.label; }).join(", ") + ")");
    pl.servers.forEach(function (srv) {
      var key = sourceKey(srv);
      if (!key) { trace(pl.lang + " " + srv.label + ": servidor desconocido (" + hostOf(srv.url) + ")"); return; }
      if (!ENABLED_SOURCES[key]) {
        if (DEBUG && DUMP_SOURCES[key] && !(key === "Epsilon" && /peeplayer/.test(hostOf(srv.url))) && !DUMP_SOURCES["_done_" + key]) {
          DUMP_SOURCES["_done_" + key] = true; // un solo volcado por servidor
          jobs.push(withTimeout(dumpEmbed(srv, ctx), 15000, key).then(function () { return null; }, function (err) {
            trace(key + ": volcado fallo " + shortErr(err));
            return null;
          }));
        }
        return;
      }
      var fn = EXTRACTORS[key];
      if (!fn) return;
      jobs.push(withTimeout(Promise.resolve().then(function () { return fn(srv, ctx); }), 15000, srv.label).then(function (res) {
        var list = Array.isArray(res) ? res : [res];
        var q = srv.quality || "HD";
        return list.map(function (v) {
          var o = {
            name: "AnimeD23",
            title: "",
            url: v.url,
            quality: "\uD83D\uDCFA " + srv.label + " (" + v.tag + ")\n" + q + " | WEB-DL\n" + (LANG_NAMES[pl.lang] || pl.lang),
            headers: v.headers,
            type: v.type,
            _lang: pl.lang,
            _rank: SERVER_ORDER.indexOf(key)
          };
          return o;
        });
      }, function (err) {
        trace(srv.label + " (" + pl.lang + ") fallo: " + shortErr(err));
        return null;
      }));
    });
  });
  var done = await Promise.all(jobs);
  var results = [];
  done.filter(Boolean).forEach(function (arr) { results = results.concat(arr); });

  // Quita duplicados por URL y ordena: idioma LAT -> CAST -> SUB, luego servidor
  var seen = {};
  results = results.filter(function (r) { if (seen[r.url]) return false; seen[r.url] = true; return true; });
  function langRank(l) { var i = LANG_ORDER.indexOf(l); return i === -1 ? 99 : i; }
  results.sort(function (a, b) {
    if (a._lang !== b._lang) return langRank(a._lang) - langRank(b._lang);
    return a._rank - b._rank;
  });
  results.forEach(function (r) {
    delete r._lang; delete r._rank;
    if (!r.type) delete r.type;
  });
  return results;
}

async function getStreams(tmdbId, type, season, episode) {
  TRACE = [];
  DUMPS = [];
  DUMP_SOURCES._done_Epsilon = false;
  DUMP_SOURCES._done_Abyss = false;
  var results = [];
  try {
    results = await core(tmdbId, type, season, episode);
  } catch (err) {
    trace("error: " + shortErr(err));
    console.error("[AnimeD23] Error: " + shortErr(err));
  }
  console.log("[AnimeD23] " + results.length + " streams");
  if (results.length === 0) results = results.concat(diagnostic());
  return results;
}

// Entradas informativas (no reproducibles) para ver en la lista de Nuvio por que no salio nada
function diagnostic() {
  if (!DEBUG) return [];
  var out = [{
    name: "AnimeD23",
    title: "",
    url: AD_BASE + "/",
    quality: "\uD83D\uDEE0 DIAGNOSTICO (no reproducir)\nv" + VERSION + "\n" + TRACE.join("\n"),
    headers: {}
  }];
  DUMPS.forEach(function (d) {
    out.push({
      name: "AnimeD23",
      title: "",
      url: AD_BASE + "/",
      quality: "\uD83D\uDEE0 VOLCADO (no reproducir)\n" + d.title + "\n" + d.text.slice(0, DUMP_MAX),
      headers: {}
    });
  });
  return out;
}

exports.getStreams = getStreams;
if (typeof globalThis !== "undefined") globalThis.getStreams = getStreams;
