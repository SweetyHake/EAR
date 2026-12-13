// EAR Link Importer — локальный сервис-помощник.
// Запускается на машине с Foundry: node service/ear-importer-service.mjs
// Принимает POST /import {url}, качает аудио через yt-dlp в
// <Data>/media/ear-imports и возвращает путь для PlaylistSound.
// Spotify-ссылки превращаются в поиск YouTube по названию трека (oEmbed).

import http from "node:http";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.EAR_IMPORTER_PORT ?? 44445);
const HOST = "127.0.0.1";
// Data-папка Foundry: по умолчанию это три уровня выше service/ (модуль лежит в <Data>/modules/ear)
const DATA_ROOT = process.env.EAR_DATA ?? path.resolve(__dirname, "..", "..", "..");
const MEDIA_SUBDIR = process.env.EAR_IMPORTER_SUBDIR ?? "media/ear-imports";
const TARGET_DIR = path.join(DATA_ROOT, ...MEDIA_SUBDIR.split(/[\\/]/));
const YTDLP = process.env.EAR_YTDLP ?? "yt-dlp.exe";
const CACHE_FILE = path.join(__dirname, "cache.json");
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

let cache = {};
try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")); } catch { /* первый запуск */ }

const saveCache = () => fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));

const send = (res, status, body) => {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end(JSON.stringify(body));
};

// При запуске из планировщика консоли нет — дублируем лог в файл
const LOG_FILE = path.join(__dirname, "service.log");
const stamp = () => new Date().toISOString().slice(11, 19);
const say = (msg) => {
    console.log(msg);
    try { fs.appendFileSync(LOG_FILE, `[${stamp()}] ${msg}\n`); } catch { /* диск недоступен — не падаем */ }
};

const readBody = (req) => new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
        raw += c;
        if (raw.length > 64 * 1024) { reject(new Error("body too large")); req.destroy(); }
    });
    req.on("end", () => {
        try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error("invalid JSON")); }
    });
    req.on("error", reject);
});

// Определяет, что качать: прямая ссылка YouTube или поиск по названию (Spotify oEmbed / произвольный текст)
async function resolveSource(input) {
    const url = (input ?? "").trim();
    if (!url) throw new Error("empty source");

    if (/^https?:\/\/(www\.|music\.)?(youtube\.com|youtu\.be)\//i.test(url)) {
        return { kind: "youtube", downloadUrl: url, cacheKey: url.match(/[?&]v=([\w-]{6,})|youtu\.be\/([\w-]{6,})/)?.slice(1).find(Boolean) ?? url };
    }

    if (/^https?:\/\/(open\.)?spotify\.com\/track\//i.test(url)) {
        const oembed = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`).then((r) => {
            if (!r.ok) throw new Error(`spotify oembed ${r.status}`);
            return r.json();
        });
        const title = (oembed.title ?? "").trim();
        if (!title) throw new Error("spotify oembed returned no title");
        return { kind: "spotify", downloadUrl: `ytsearch1:${title}`, cacheKey: url.split("?")[0], searchTitle: title };
    }

    if (/^search:\s*/i.test(url) || !/^https?:\/\//i.test(url)) {
        const query = url.replace(/^search:\s*/i, "").trim();
        if (!query) throw new Error("empty search query");
        return { kind: "search", downloadUrl: `ytsearch1:${query}`, cacheKey: `search:${query.toLowerCase()}` };
    }

    throw new Error("unsupported url (expected youtube.com / youtu.be / open.spotify.com/track or search text)");
}

function ytdlp(downloadUrl) {
    const template = path.join(TARGET_DIR, "%(title).80s-%(id)s.%(ext)s");
    const args = [
        "-q",
        "--no-warnings",
        // YouTube требует JS-рантайм для подписи ссылок; сервис и так работает под node
        "--js-runtimes", process.env.EAR_JS_RUNTIME ?? "node",
        "-f", "bestaudio/best",
        "--no-playlist",
        "--restrict-filenames",
        "--no-overwrites",
        "-o", template,
        "--print", "after_move:%(filepath)s",
        "--print", "after_move:%(title)s",
        "--print", "after_move:%(id)s",
        downloadUrl,
    ];
    return new Promise((resolve, reject) => {
        execFile(YTDLP, args, { timeout: DOWNLOAD_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
            if (err) {
                reject(new Error(String(err.message ?? err).slice(0, 400)));
                return;
            }
            const lines = stdout.split(/\r?\n/).filter(Boolean);
            if (lines.length < 3) { reject(new Error("yt-dlp returned no result")); return; }
            resolve({ file: lines[lines.length - 3], title: lines[lines.length - 2], id: lines[lines.length - 1] });
        });
    });
}

async function handleImport(body) {
    const source = await resolveSource(body.url);

    const hit = cache[source.cacheKey];
    if (hit && fs.existsSync(path.join(TARGET_DIR, path.basename(hit.file)))) {
        return { ok: true, cached: true, title: hit.title, path: hit.path };
    }

    fs.mkdirSync(TARGET_DIR, { recursive: true });
    const result = await ytdlp(source.downloadUrl);
    const relative = `${MEDIA_SUBDIR}/${path.basename(result.file)}`.replaceAll("\\", "/");
    cache[source.cacheKey] = { file: path.basename(result.file), title: result.title, path: relative };
    saveCache();
    say(`${source.kind}: ${result.title} -> ${relative}`);
    return { ok: true, cached: false, title: result.title, path: relative, source: source.kind };
}

const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") { send(res, 204, {}); return; }
    if (req.method === "GET" && req.url === "/health") { send(res, 200, { ok: true, data: DATA_ROOT, dir: MEDIA_SUBDIR }); return; }
    if (req.method === "POST" && req.url === "/import") {
        try {
            const body = await readBody(req);
            send(res, 200, await handleImport(body));
        } catch (err) {
            send(res, 400, { ok: false, error: String(err.message ?? err).slice(0, 400) });
        }
        return;
    }
    send(res, 404, { ok: false, error: "not found" });
});

server.listen(PORT, HOST, () => {
    say(`listening on http://${HOST}:${PORT}`);
    say(`data root: ${DATA_ROOT}`);
    say(`target dir: ${TARGET_DIR}`);
});
