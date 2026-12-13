// EAR Link Importer — клиентская часть аддона.
// Команда в чате: /track <ссылка youtube/spotify | search: текст> [--pl=Имя плейлиста]
//
// Скачиванием занимается локальный сервис service/ear-importer-service.mjs
// (yt-dlp): он кладёт файл в <Data>/media/ear-imports и возвращает путь,
// здесь создаётся нативный звук в плейлисте. Публичные браузерные источники
// (Invidious/Piped/релеи) не проходят по CORS при воспроизведении: Foundry
// ставит аудио-элементам crossOrigin=anonymous, а инстансы не отдают
// Access-Control-Allow-Origin на каждом прыжке редиректов.
//
// Запуск сервиса: двойной клик по service/start-importer.bat (файл в папке
// модуля, в Windows ничего не регистрируется).

import { MODULE_ID, log } from "./common.mjs";

const SETTING_SERVICE_URL = "importServiceUrl";
const DEFAULT_SERVICE_URL = "http://127.0.0.1:44445";
const DEFAULT_PLAYLIST = "EAR Imports";

const HEALTH_TIMEOUT_MS = 4 * 1000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

const t = (key, fallback, data) => {
    let s = data ? game.i18n?.format?.(key, data) : game.i18n?.localize?.(key);
    if (!s || s === key) s = fallback;
    return typeof s === "string" ? s : fallback;
};

Hooks.once("init", () => {
    game.settings.register(MODULE_ID, SETTING_SERVICE_URL, {
        name: "EAR.ImportServiceUrl",
        hint: "EAR.ImportServiceUrlHint",
        scope: "world",
        config: true,
        default: DEFAULT_SERVICE_URL,
        type: String,
    });
});

// ── Разбор аргументов ────────────────────────────────────────────────────────

/** Вытаскивает название плейлиста из аргументов вида --pl=Моя музыка */
function splitArgs(raw) {
    const pl = raw.match(/--pl(?:aylist)?[=\s]+([^\s].*)$/i);
    if (pl) return { source: raw.slice(0, pl.index).trim(), playlist: pl[1].trim() };
    return { source: raw.trim(), playlist: DEFAULT_PLAYLIST };
}

// ── Сервис ───────────────────────────────────────────────────────────────────

async function serviceUrl() {
    return game.settings.get(MODULE_ID, SETTING_SERVICE_URL).replace(/\/+$/, "");
}

async function isServiceUp() {
    try {
        const r = await fetch(`${await serviceUrl()}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
        return r.ok;
    } catch {
        return false;
    }
}

async function importViaService(url) {
    const res = await fetch(`${await serviceUrl()}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body;
}

// ── Плейлисты и чат ─────────────────────────────────────────────────────────

async function findOrCreatePlaylist(name) {
    const existing = game.playlists.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (existing) return existing;
    const data = { name, mode: CONST.PLAYLIST_MODES?.SEQUENTIAL ?? 0 };
    if (typeof Playlist.implementation?.create === "function") return await Playlist.implementation.create(data);
    return await Playlist.create(data);
}

async function createSound(playlist, { name, path, description }) {
    const data = { name, path, description, repeat: false, fade: 0 };
    // наличие API вместо try/catch: ошибка валидации должна всплыть, а не маскироваться
    if (typeof playlist.createEmbeddedDocuments === "function") {
        return (await playlist.createEmbeddedDocuments("PlaylistSound", [data]))?.[0];
    }
    return playlist.sounds.create(data); // старые сборки API
}

async function whisper(content) {
    const data = { content, whisper: [game.user.id] };
    if (typeof ChatMessage.implementation?.create === "function") return await ChatMessage.implementation.create(data);
    return await ChatMessage.create(data);
}

async function handleImport(rawArg) {
    const { source: rawSource, playlist: playlistName } = splitArgs(rawArg);
    if (!rawSource) {
        ui.notifications.warn(t("EAR.ImportUsage", `Usage: /track <link or search> [--pl=${DEFAULT_PLAYLIST}]`));
        return;
    }

    if (!(await isServiceUp())) {
        ui.notifications.error(t("EAR.ImportServiceDown", "EAR importer service is not running. Start service/start-importer.bat from the module folder and try again."));
        await whisper("[EAR] " + t("EAR.ImportServiceDown", "EAR importer service is not running. Start service/start-importer.bat from the module folder and try again."));
        return;
    }

    ui.notifications.info(t("EAR.ImportStarted", "Importing track…", { source: rawSource }));
    let result;
    try {
        result = await importViaService(rawSource);
    } catch (err) {
        const msg = String(err.message ?? err);
        ui.notifications.error(t("EAR.ImportFailed", "Import failed: {error}", { error: msg }));
        log.error("import failed:", msg);
        await whisper(`[EAR] import failed for <b>${rawSource}</b>: ${msg}`);
        return;
    }

    let playlist;
    try {
        playlist = await findOrCreatePlaylist(playlistName);
        // повторный импорт того же источника обновляет трек, а не дублирует
        const existing = playlist.sounds.find((s) => s.description === rawSource);
        if (existing) {
            await existing.update({ name: result.title, path: result.path });
        } else {
            await createSound(playlist, { name: result.title, path: result.path, description: rawSource });
        }
    } catch (err) {
        const msg = String(err.message ?? err);
        ui.notifications.error(t("EAR.ImportFailed", "Import failed: {error}", { error: msg }));
        log.error("playlist update failed:", msg);
        await whisper(`[EAR] downloaded <b>${result.title}</b> to ${result.path}, but adding to playlist failed: ${msg}`);
        return;
    }

    const done = t("EAR.ImportDone", "Added \"{title}\" to playlist \"{playlist}\"", { title: result.title, playlist: playlist.name });
    ui.notifications.info(done);
    log.info(done, `(${result.cached ? "cached" : "downloaded"})`);
    await whisper(`[EAR] ${done}<br><small>${result.path}</small>`);
    playlist.sheet?.render?.(false);
}

// Регистрируем /track как настоящую команду чата (штатный реестр v13+).
// fn возвращает false — сообщение в чат не создаётся, отрабатывает только импорт.
const ChatLogTab = foundry?.applications?.sidebar?.tabs?.ChatLog ?? globalThis.ChatLog;
if (ChatLogTab?.CHAT_COMMANDS) {
    ChatLogTab.CHAT_COMMANDS.track = {
        rgx: /^\/(?:track|трек)\s+([^]+)$/i,
        fn: function (command, match) {
            if (!game.user.isGM) {
                ui.notifications.warn(t("EAR.ImportGMOnly", "Track import is available to the GM only"));
                return false;
            }
            handleImport(match[1].trim()).catch((err) => log.error("unhandled import error:", err));
            return false;
        },
    };
    log.info("link importer ready: /track registered");
} else {
    log.error("ChatLog.CHAT_COMMANDS not found, /track will not work");
}
