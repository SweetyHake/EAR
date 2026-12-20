import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// Minimal Foundry globals before importing EAR modules
const settingsStore = new Map();
globalThis.CONST = { DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 } };
globalThis.foundry = {
    utils: {
        escapeHTML: (s) => String(s)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#39;"),
        mergeObject: (a, b) => ({ ...a, ...b }),
    },
};
const hooks = new Map();
globalThis.Hooks = {
    once: (name, fn) => hooks.set(`once:${name}`, fn),
    on: (name, fn) => hooks.set(`on:${name}`, fn),
};
globalThis.game = {
    user: { id: "gm1", isGM: true, hasPermission: () => true },
    settings: {
        get: (mod, key) => settingsStore.get(`${mod}.${key}`),
        set: async (mod, key, val) => settingsStore.set(`${mod}.${key}`, val),
        register: () => {},
    },
    i18n: {
        localize: (k) => k,
        format: (k, d) => `${k}:${JSON.stringify(d)}`,
    },
    playlists: new Map(),
};
globalThis.ui = { notifications: { warn() {}, info() {}, error() {} } };

const common = await import("../scripts/common.mjs");
const radioEngine = await import("../scripts/radio-engine.mjs");

test("applyLocalVolume clamps NaN and Infinity to [0, 1]", () => {
    const ps = { sound: { gainNode: { gain: { value: 0.5 } } } };
    common.applyLocalVolume(ps, Number.NaN);
    assert.equal(ps.sound.gainNode.gain.value, 0);
    common.applyLocalVolume(ps, Number.POSITIVE_INFINITY);
    assert.equal(ps.sound.gainNode.gain.value, 0);
    common.applyLocalVolume(ps, 2.5);
    assert.equal(ps.sound.gainNode.gain.value, 1);
    common.applyLocalVolume(ps, -0.4);
    assert.equal(ps.sound.gainNode.gain.value, 0);
});

test("getNormalizationGain rejects NaN and negative values", () => {
    settingsStore.set("ear.normalizationGains", { pl1: { s1: Number.NaN, s2: -2, s3: 1.8 } });
    common.invalidateNormGains();
    assert.equal(common.getNormalizationGain({ id: "s1", parent: { id: "pl1" } }), 1);
    assert.equal(common.getNormalizationGain({ id: "s2", parent: { id: "pl1" } }), 1);
    assert.equal(common.getNormalizationGain({ id: "s3", parent: { id: "pl1" } }), 1.8);
});

test("previewSound removes src cleanly and ignores stale ended/error events", () => {
    const instances = [];
    globalThis.Audio = class MockAudio {
        constructor(src) {
            this.src = src;
            this.removed = false;
            this.listeners = new Map();
            instances.push(this);
        }
        play() { return Promise.resolve(); }
        pause() {}
        load() {}
        removeAttribute(attr) { if (attr === "src") { this.removed = true; this.src = null; } }
        addEventListener(type, fn) { this.listeners.set(type, fn); }
        emit(type) { this.listeners.get(type)?.(); }
    };

    const ps = { id: "s-prev", path: "a.ogg" };
    const first = common.previewSound(ps, 0.5);
    assert.equal(common.isPreviewing("s-prev"), true);
    const second = common.previewSound(ps, 0.8);
    assert.equal(first.removed, true);
    // Stale ended event from first must not evict second
    first.emit("ended");
    assert.equal(common.isPreviewing("s-prev"), true);
    // Error on active preview cleans up map entry
    second.emit("error");
    assert.equal(common.isPreviewing("s-prev"), false);
});

test("radio getNextIndex handles negative step and non-integer index safely", () => {
    const radio = { mode: "sequential", index: 0, tracks: [{}, {}, {}] };
    assert.equal(radioEngine.getNextIndex(radio, -1), 2);
    assert.equal(radioEngine.getNextIndex(radio, -5), 1);
    assert.equal(radioEngine.getNextIndex({ mode: "sequential", index: null, tracks: [{}, {}] }, 1), 0);
});

test("music-player scheduleEndFade converts seconds to ms and group-end loop is single-pass", () => {
    const src = fs.readFileSync(path.join(root, "scripts", "music-player.mjs"), "utf8");
    assert.match(src, /const durMs = Number\(s\.duration\) \* 1000;/);
    assert.match(src, /lastOfGroup\.get\(w\.playlistId\) === ctrlId/);
    assert.match(src, /game\.i18n\.format\("EAR\.NormalizeProgress"/);
    assert.match(src, /game\.i18n\.format\("EAR\.NormalizeDone"/);
});
