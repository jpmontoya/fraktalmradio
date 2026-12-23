function normalizeBasePath(value) {
    if (value == null) return "";
    let raw = String(value).split(",")[0].trim();
    if (!raw || raw === "/") return "";
    if (!raw.startsWith("/")) raw = "/" + raw;
    raw = raw.replace(/\/+/g, "/").replace(/\/+$/, "");
    if (!raw) return "";

    const segments = raw.slice(1).split("/");
    const invalid = segments.some(function (segment) {
        return segment === "." || segment === ".." || !/^[A-Za-z0-9._~-]+$/.test(segment);
    });
    if (invalid) return "";

    return "/" + segments.join("/");
}

const CONFIGURED_BASE_PATH = normalizeBasePath(process.env.BASE_PATH || process.env.PANEL_BASE_PATH || "");

function getBasePath(req) {
    if (req && typeof req.basePath === "string") return req.basePath;
    if (CONFIGURED_BASE_PATH) return CONFIGURED_BASE_PATH;
    if (req && typeof req.get === "function") {
        return normalizeBasePath(req.get("x-forwarded-prefix"));
    }
    return "";
}

function middleware(req, res, next) {
    const basePath = CONFIGURED_BASE_PATH || normalizeBasePath(req.get("x-forwarded-prefix"));
    req.basePath = basePath;
    res.locals.basePath = basePath;

    if (
        basePath &&
        (req.url === basePath ||
            req.url.startsWith(basePath + "/") ||
            req.url.startsWith(basePath + "?"))
    ) {
        req.url = req.url.slice(basePath.length) || "/";
        if (req.url.startsWith("?")) req.url = "/" + req.url;
    }

    next();
}

function managerUrl(req, suffix) {
    return getBasePath(req) + "/managers" + (suffix || "");
}

function cookiePath(req) {
    return getBasePath(req) + "/managers";
}

module.exports = {
    normalizeBasePath: normalizeBasePath,
    getBasePath: getBasePath,
    middleware: middleware,
    managerUrl: managerUrl,
    cookiePath: cookiePath
};
