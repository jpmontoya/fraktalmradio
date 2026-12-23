const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const multer = require("multer");
const db = require("../lib/db");
const auth = require("../lib/managers/auth");
const paths = require("../lib/managers/base-path");
const library = require("../lib/music/library");
const metadata = require("../lib/music/metadata");
const uploads = require("../lib/music/uploads");

const router = express.Router();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTICES = {
    uploaded: "Canción subida y añadida a la emisión.",
    updated: "Canción actualizada. La emisión ya usa los nuevos metadatos.",
    deleted: "Canción eliminada de la biblioteca y de la emisión."
};

function asyncRoute(handler) {
    return function (req, res, next) {
        Promise.resolve(handler(req, res, next)).catch(next);
    };
}

function formatDate(value) {
    if (!value) return "—";
    try {
        return new Intl.DateTimeFormat("es-CO", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "America/Bogota"
        }).format(new Date(value));
    } catch (error) {
        return "—";
    }
}

function renderError(res, status, title, message) {
    return res.status(status).render("managers/error", {
        title: title,
        status: status,
        message: message
    });
}

function trackFilePath(fileName) {
    if (!fileName || path.basename(fileName) !== fileName) {
        throw new Error("Nombre de archivo de canción inválido");
    }
    return path.join(library.MUSIC_DIR, fileName);
}

function genreOptions(selected) {
    return metadata.GENRES.map(function (genre) {
        return {
            value: genre,
            selected: genre === selected
        };
    });
}

function formFromBody(body) {
    const source = body || {};
    return {
        artist: String(source.artist == null ? "" : source.artist).trim(),
        title: String(source.title == null ? "" : source.title).trim(),
        genre: String(source.genre == null ? "" : source.genre)
    };
}

async function loadTracks() {
    const result = await db.query(
        "SELECT t.id, t.file_name, t.artist, t.title, t.genre, t.created_at, t.updated_at, " +
        "COALESCE(u.name, '—') AS uploaded_by_name " +
        "FROM managers.music_tracks t " +
        "LEFT JOIN managers.users u ON u.id = t.uploaded_by " +
        "ORDER BY t.created_at DESC, t.artist ASC, t.title ASC"
    );

    return Promise.all(
        result.rows.map(async function (row) {
            let fileExists = false;
            try {
                await fsp.access(trackFilePath(row.file_name), fs.constants.R_OK);
                fileExists = true;
            } catch (error) {
                fileExists = false;
            }

            return {
                id: row.id,
                file_name: row.file_name,
                artist: row.artist,
                title: row.title,
                genre: row.genre,
                uploaded_by_name: row.uploaded_by_name,
                created_text: formatDate(row.created_at),
                updated_text: formatDate(row.updated_at),
                file_exists: fileExists
            };
        })
    );
}

async function findTrack(id) {
    if (!UUID_PATTERN.test(String(id || ""))) return null;
    const result = await db.query(
        "SELECT id, file_name, artist, title, genre, uploaded_by, created_at, updated_at " +
        "FROM managers.music_tracks WHERE id = $1",
        [id]
    );
    return result.rows[0] || null;
}

async function renderMusicPage(req, res, options) {
    const opts = options || {};
    const tracks = opts.tracks || (await loadTracks());
    const form = opts.form || { artist: "", title: "", genre: "" };

    return res.status(opts.status || 200).render("managers/music", {
        title: "Música",
        tracks: tracks,
        form: form,
        errors: opts.errors || {},
        alert: opts.alert || "",
        notice: opts.notice != null ? opts.notice : (NOTICES[req.query.notice] || ""),
        genreOptions: genreOptions(form.genre),
        maxUploadMb: uploads.MAX_UPLOAD_MB
    });
}

function renderMusicEdit(res, options) {
    const form = options.form || {
        artist: options.track.artist,
        title: options.track.title,
        genre: options.track.genre
    };

    return res.status(options.status || 200).render("managers/music-edit", {
        title: "Editar canción",
        track: options.track,
        form: form,
        errors: options.errors || {},
        genreOptions: genreOptions(form.genre)
    });
}

function uploadErrorMessage(error) {
    if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") {
            return {
                status: 413,
                message: "El archivo supera el límite de " + uploads.MAX_UPLOAD_MB + " MB."
            };
        }
        if (error.code === "LIMIT_UNEXPECTED_FILE" || error.code === "LIMIT_FILE_COUNT") {
            return {
                status: 422,
                message: "Selecciona un único archivo MP3 en el campo de audio."
            };
        }
        return {
            status: 422,
            message: "No se pudo procesar el archivo. Intenta de nuevo."
        };
    }

    if (error && error.code === "INVALID_AUDIO_EXTENSION") {
        return {
            status: 422,
            message: "Solo se permiten archivos con extensión .mp3."
        };
    }

    return null;
}

function receiveAudio(req, res, next) {
    uploads.uploadSingleAudio(req, res, function (error) {
        if (!error) return next();

        const mapped = uploadErrorMessage(error);
        if (!mapped) return next(error);

        uploads.removeFile(req.file && req.file.path).then(
            function () {
                req.uploadError = mapped;
                next();
            },
            next
        );
    });
}

router.get("/", auth.requireAdmin, asyncRoute(async function (req, res) {
    await renderMusicPage(req, res);
}));

router.post(
    "/",
    auth.requireAdmin,
    receiveAudio,
    asyncRoute(async function (req, res) {
        const file = req.file;

        if (!auth.validCsrf(req)) {
            await uploads.removeFile(file && file.path);
            return renderError(
                res,
                403,
                "Solicitud inválida",
                "El formulario expiró o no es válido. Vuelve a intentarlo."
            );
        }

        if (req.uploadError) {
            await uploads.removeFile(file && file.path);
            return renderMusicPage(req, res, {
                status: req.uploadError.status,
                form: formFromBody(req.body),
                alert: req.uploadError.message
            });
        }

        const parsed = metadata.validateMusicMetadata(req.body);

        if (!file) {
            parsed.errors.audio = "Selecciona un archivo MP3.";
        } else if (path.extname(String(file.originalname || "")).toLowerCase() !== ".mp3") {
            parsed.errors.audio = "Solo se permiten archivos con extensión .mp3.";
        }

        if (Object.keys(parsed.errors).length > 0) {
            await uploads.removeFile(file && file.path);
            return renderMusicPage(req, res, {
                status: 422,
                form: parsed.values,
                errors: parsed.errors
            });
        }

        let validAudio = false;
        try {
            validAudio = await uploads.inspectAudioFile(file.path);
        } catch (error) {
            console.warn("[music] No se pudo validar el MP3 subido: " + error.message);
            validAudio = false;
        }

        if (!validAudio) {
            await uploads.removeFile(file.path);
            parsed.errors.audio = "El archivo no es un MP3 válido o está dañado.";
            return renderMusicPage(req, res, {
                status: 422,
                form: parsed.values,
                errors: parsed.errors
            });
        }

        const trackId = crypto.randomUUID();
        const fileName = trackId + ".mp3";
        const finalPath = trackFilePath(fileName);

        try {
            await fsp.rename(file.path, finalPath);
            await db.query(
                "INSERT INTO managers.music_tracks (id, file_name, artist, title, genre, uploaded_by) " +
                "VALUES ($1, $2, $3, $4, $5, $6)",
                [
                    trackId,
                    fileName,
                    parsed.values.artist,
                    parsed.values.title,
                    parsed.values.genre,
                    req.manager.id
                ]
            );
        } catch (error) {
            await uploads.removeFile(finalPath);
            await uploads.removeFile(file.path);
            throw error;
        }

        await library.rescan();
        res.redirect(303, paths.managerUrl(req, "/music?notice=uploaded"));
    })
);

router.get("/:id/edit", auth.requireAdmin, asyncRoute(async function (req, res) {
    const track = await findTrack(req.params.id);
    if (!track) {
        return renderError(res, 404, "Canción no encontrada", "La canción solicitada no existe.");
    }
    return renderMusicEdit(res, { track: track });
}));

router.post("/:id", auth.requireAdmin, auth.verifyCsrf, asyncRoute(async function (req, res) {
    const track = await findTrack(req.params.id);
    if (!track) {
        return renderError(res, 404, "Canción no encontrada", "La canción solicitada no existe.");
    }

    const parsed = metadata.validateMusicMetadata(req.body);
    if (Object.keys(parsed.errors).length > 0) {
        return renderMusicEdit(res, {
            status: 422,
            track: track,
            form: parsed.values,
            errors: parsed.errors
        });
    }

    const updated = await db.query(
        "UPDATE managers.music_tracks " +
        "SET artist = $1, title = $2, genre = $3, updated_at = now() " +
        "WHERE id = $4 RETURNING id",
        [parsed.values.artist, parsed.values.title, parsed.values.genre, track.id]
    );

    if (!updated.rows[0]) {
        return renderError(res, 404, "Canción no encontrada", "La canción solicitada no existe.");
    }

    await library.rescan();
    res.redirect(303, paths.managerUrl(req, "/music?notice=updated"));
}));

router.get("/:id/delete", auth.requireAdmin, asyncRoute(async function (req, res) {
    const track = await findTrack(req.params.id);
    if (!track) {
        return renderError(res, 404, "Canción no encontrada", "La canción solicitada no existe.");
    }

    res.render("managers/music-delete", {
        title: "Eliminar canción",
        track: track
    });
}));

router.post("/:id/delete", auth.requireAdmin, auth.verifyCsrf, asyncRoute(async function (req, res) {
    const track = await findTrack(req.params.id);
    if (!track) {
        return renderError(res, 404, "Canción no encontrada", "La canción solicitada no existe.");
    }

    const sourcePath = trackFilePath(track.file_name);
    const trashPath = path.join(uploads.TRASH_DIR, crypto.randomUUID() + ".part");
    let movedToTrash = false;

    await fsp.mkdir(uploads.TRASH_DIR, { recursive: true });
    try {
        await fsp.rename(sourcePath, trashPath);
        movedToTrash = true;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }

    try {
        const deleted = await db.query(
            "DELETE FROM managers.music_tracks WHERE id = $1",
            [track.id]
        );
        if (deleted.rowCount === 0) {
            const missing = new Error("track_not_found");
            missing.code = "TRACK_NOT_FOUND";
            throw missing;
        }
    } catch (error) {
        if (movedToTrash) {
            try {
                await fsp.rename(trashPath, sourcePath);
            } catch (restoreError) {
                console.error(
                    "[music] No se pudo restaurar el archivo de la canción: " + restoreError.message
                );
            }
        }
        if (error.code === "TRACK_NOT_FOUND") {
            return renderError(res, 404, "Canción no encontrada", "La canción solicitada no existe.");
        }
        throw error;
    }

    if (movedToTrash) {
        try {
            await fsp.unlink(trashPath);
        } catch (error) {
            if (error.code !== "ENOENT") {
                console.error(
                    "[music] No se pudo limpiar la papelera de música: " + error.message
                );
            }
        }
    }

    await library.rescan();
    res.redirect(303, paths.managerUrl(req, "/music?notice=deleted"));
}));

module.exports = router;
