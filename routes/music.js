const express = require("express");
const library = require("../lib/music/library");
const broadcast = require("../lib/music/broadcast");

const router = express.Router();

router.get("/api/now", async function (req, res) {
    try {
        const now = await broadcast.getNow();
        res.set("Cache-Control", "no-store");
        res.json(now);
    } catch (error) {
        console.error("[music] Error obteniendo la emisión:", error);
        res.status(500).json({ error: "No se pudo obtener la emisión" });
    }
});

router.get("/audio/:id", function (req, res) {
    const track = library.getTrack(req.params.id);

    if (!track) {
        res.status(404).json({ error: "Canción no encontrada" });
        return;
    }

    res.set("Cache-Control", "no-cache");

    res.sendFile(track.path, function (error) {
        if (!error) return;

        if (res.headersSent) {
            console.error("[music] Error sirviendo canción tras enviar cabeceras: " + error.message);
            res.end();
            return;
        }

        const status = error.status || error.statusCode || 500;

        if (status === 404 || error.code === "ENOENT") {
            broadcast.handleMissing(track.id);
            res.status(404).json({ error: "Canción no disponible" });
            return;
        }

        if (status === 416) {
            res.status(416).end();
            return;
        }

        console.error("[music] Error sirviendo canción: " + error.message);
        res.status(status).json({ error: "No se pudo reproducir la canción" });
    });
});

module.exports = router;
