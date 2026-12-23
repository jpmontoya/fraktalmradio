const REQUEST_TIMEOUT_MS = 3000;

function getBaseUrl() {
    const url = process.env.POSTGREST_URL;
    if (!url) throw new Error("POSTGREST_URL no está configurada");
    return url.replace(/\/+$/, "");
}

async function checkHealth() {
    const response = await fetch(getBaseUrl() + "/health?select=ok", {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error("PostgREST respondió " + response.status);
    }

    const rows = await response.json();
    if (!Array.isArray(rows) || !rows[0] || Number(rows[0].ok) !== 1) {
        throw new Error("Respuesta inesperada de PostgREST");
    }
}

module.exports = { checkHealth };
