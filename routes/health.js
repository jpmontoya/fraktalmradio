const express = require("express");
const postgrest = require("../lib/postgrest");

const router = express.Router();

router.get("/db", async function (req, res) {
    res.set("Cache-Control", "no-store");

    try {
        await postgrest.checkHealth();
        res.json({ status: "ok", database: "postgrest" });
    } catch (error) {
        console.error("[health] PostgREST no disponible: " + error.message);
        res.status(503).json({ status: "error", database: "unavailable" });
    }
});

module.exports = router;
