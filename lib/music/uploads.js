const crypto = require("crypto");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const multer = require("multer");
const library = require("./library");

const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function readMaxUploadBytes() {
    const raw = process.env.MUSIC_MAX_UPLOAD_BYTES;
    if (!raw) return DEFAULT_MAX_UPLOAD_BYTES;

    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return DEFAULT_MAX_UPLOAD_BYTES;
    return Math.floor(value);
}

const MAX_UPLOAD_BYTES = readMaxUploadBytes();
const MAX_UPLOAD_MB = Math.max(1, Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024)));
const UPLOAD_DIR = path.join(library.MUSIC_DIR, ".uploads");
const TRASH_DIR = path.join(library.MUSIC_DIR, ".trash");

const storage = multer.diskStorage({
    destination: function (req, file, callback) {
        fsp.mkdir(UPLOAD_DIR, { recursive: true }).then(
            function () {
                callback(null, UPLOAD_DIR);
            },
            callback
        );
    },
    filename: function (req, file, callback) {
        callback(null, crypto.randomUUID() + ".part");
    }
});

function fileFilter(req, file, callback) {
    const extension = path.extname(String(file.originalname || "")).toLowerCase();
    if (extension !== ".mp3") {
        const error = new Error("Extensión de archivo no permitida");
        error.code = "INVALID_AUDIO_EXTENSION";
        callback(error);
        return;
    }
    callback(null, true);
}

const upload = multer({
    storage: storage,
    fileFilter: fileFilter,
    limits: {
        fileSize: MAX_UPLOAD_BYTES,
        files: 1,
        fields: 10,
        fieldSize: 64 * 1024
    }
});

const uploadSingleAudio = upload.single("audio");

let metadataModulePromise = null;

function loadMetadataModule() {
    if (!metadataModulePromise) {
        metadataModulePromise = import("music-metadata");
    }
    return metadataModulePromise;
}

async function inspectAudioFile(filePath) {
    const handle = await fsp.open(filePath, "r");
    const header = Buffer.alloc(3);
    let bytesRead = 0;
    try {
        const result = await handle.read(header, 0, header.length, 0);
        bytesRead = result.bytesRead;
    } finally {
        await handle.close();
    }

    if (bytesRead < 2) return false;

    const hasId3 = bytesRead === 3 && header.subarray(0, 3).toString("latin1") === "ID3";
    const hasFrameSync = header[0] === 0xff && (header[1] & 0xe0) === 0xe0;
    if (!hasId3 && !hasFrameSync) return false;

    try {
        const { parseFile } = await loadMetadataModule();
        const metadata = await parseFile(filePath, {
            duration: true,
            skipCovers: true
        });
        const format = metadata.format || {};
        const container = String(format.container || "").toUpperCase();
        const codec = String(format.codec || "").toUpperCase();
        const duration = Number(format.duration);

        return (
            container.includes("MPEG") &&
            (codec.includes("LAYER 3") || codec.includes("LAYER III")) &&
            Number.isFinite(duration) &&
            duration > 0
        );
    } catch (error) {
        return false;
    }
}

async function removeFile(filePath) {
    if (!filePath) return;
    try {
        await fsp.unlink(filePath);
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.warn("[music] No se pudo eliminar archivo temporal: " + error.message);
        }
    }
}

module.exports = {
    MAX_UPLOAD_BYTES: MAX_UPLOAD_BYTES,
    MAX_UPLOAD_MB: MAX_UPLOAD_MB,
    UPLOAD_DIR: UPLOAD_DIR,
    TRASH_DIR: TRASH_DIR,
    uploadSingleAudio: uploadSingleAudio,
    inspectAudioFile: inspectAudioFile,
    removeFile: removeFile
};
