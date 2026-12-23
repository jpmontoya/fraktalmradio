const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const crypto = require("crypto");
const db = require("../db");

const MUSIC_DIR = path.resolve(
    process.env.MUSIC_DIR || path.join(__dirname, "..", "..", "music")
);
const AUDIO_EXTENSIONS = new Set([
    ".mp3",
    ".ogg",
    ".opus",
    ".wav",
    ".flac",
    ".m4a",
    ".aac"
]);
const RESCAN_INTERVAL_MS = 15000;

let tracks = [];
let byId = new Map();
let cache = new Map();
let scanPromise = null;
let rerunRequested = false;
let lastScanAt = 0;
let metadataModulePromise = null;
let registeredMetadata = new Map();

function loadMetadataModule() {
    if (!metadataModulePromise) {
        metadataModulePromise = import("music-metadata");
    }
    return metadataModulePromise;
}

function trackId(relativePath) {
    return crypto.createHash("sha1").update(relativePath).digest("hex").slice(0, 16);
}

async function listAudioFiles(dir, out) {
    let entries;
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (error) {
        if (error.code === "ENOENT") return out;
        throw error;
    }

    entries.sort(function (a, b) {
        return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            await listAudioFiles(fullPath, out);
        } else if (
            entry.isFile() &&
            AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
        ) {
            out.push(fullPath);
        }
    }

    return out;
}

async function readTrack(filePath, relativePath, stat) {
    const cached = cache.get(relativePath);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        return cached.track;
    }

    try {
        const { parseFile } = await loadMetadataModule();
        const metadata = await parseFile(filePath, {
            duration: true,
            skipCovers: true
        });
        const duration = Number(metadata.format && metadata.format.duration);

        if (!isFinite(duration) || duration <= 0) {
            console.warn("[music] Sin duración válida, se omite: " + relativePath);
            return null;
        }

        const common = metadata.common || {};
        const title =
            typeof common.title === "string" && common.title.trim()
                ? common.title.trim()
                : path.basename(relativePath, path.extname(relativePath));
        const artist =
            typeof common.artist === "string" ? common.artist.trim() : "";

        return {
            id: trackId(relativePath),
            path: filePath,
            relativePath: relativePath,
            title: title,
            artist: artist,
            duration: duration,
            size: stat.size,
            mtimeMs: stat.mtimeMs
        };
    } catch (error) {
        console.warn(
            "[music] No se pudo leer " + relativePath + ": " + error.message
        );
        return null;
    }
}

async function loadRegisteredMetadata() {
    try {
        const result = await db.query(
            "SELECT file_name, artist, title, genre FROM managers.music_tracks"
        );
        registeredMetadata = new Map(
            result.rows.map(function (row) {
                return [
                    row.file_name,
                    {
                        artist: row.artist,
                        title: row.title,
                        genre: row.genre
                    }
                ];
            })
        );
    } catch (error) {
        console.warn(
            "[music] No se pudieron leer los metadatos de la base de datos: " + error.message
        );
    }
    return registeredMetadata;
}

async function performScan() {
    const metadata = await loadRegisteredMetadata();
    const files = await listAudioFiles(MUSIC_DIR, []);
    const newCache = new Map();
    const newTracks = [];

    for (const filePath of files) {
        const relativePath = path
            .relative(MUSIC_DIR, filePath)
            .split(path.sep)
            .join("/");

        let stat;
        try {
            stat = await fsp.stat(filePath);
        } catch (error) {
            continue;
        }
        if (!stat.isFile()) continue;

        const baseTrack = await readTrack(filePath, relativePath, stat);
        newCache.set(relativePath, {
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            track: baseTrack
        });

        if (!baseTrack) continue;

        const registered = metadata.get(relativePath);
        if (registered) {
            newTracks.push(
                Object.assign({}, baseTrack, {
                    artist: registered.artist,
                    title: registered.title,
                    genre: registered.genre,
                    registered: true
                })
            );
        } else {
            newTracks.push(baseTrack);
        }
    }

    newTracks.sort(function (a, b) {
        return a.relativePath.localeCompare(b.relativePath);
    });

    tracks = newTracks;
    byId = new Map(
        tracks.map(function (track) {
            return [track.id, track];
        })
    );
    cache = newCache;
    lastScanAt = Date.now();
}

function rescan() {
    if (scanPromise) {
        rerunRequested = true;
        return scanPromise;
    }

    rerunRequested = false;
    const run = (async function () {
        try {
            do {
                rerunRequested = false;
                try {
                    await performScan();
                } catch (error) {
                    console.error(
                        "[music] Error escaneando la carpeta " + MUSIC_DIR + ": " + error.message
                    );
                    lastScanAt = Date.now();
                }
            } while (rerunRequested);
        } finally {
            scanPromise = null;
        }
    })();

    scanPromise = run;
    return run;
}

function ensureFresh(force) {
    if (scanPromise) return scanPromise;
    if (!force && lastScanAt && Date.now() - lastScanAt < RESCAN_INTERVAL_MS) {
        return Promise.resolve();
    }
    return rescan();
}

function getTracks() {
    return tracks;
}

function getTrack(id) {
    return byId.get(String(id)) || null;
}

module.exports = {
    MUSIC_DIR: MUSIC_DIR,
    ensureFresh: ensureFresh,
    rescan: rescan,
    getTracks: getTracks,
    getTrack: getTrack
};
