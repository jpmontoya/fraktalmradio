const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const db = require("../db");
const paths = require("./base-path");

const SESSION_COOKIE = "fraktal_manager_session";
const LOGIN_CSRF_COOKIE = "fraktal_manager_login_csrf";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_CSRF_TTL_MS = 30 * 60 * 1000;
const BCRYPT_ROUNDS = 12;
const MAX_PASSWORD_BYTES = 72;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const DUMMY_HASH = bcrypt.hashSync("fraktal-manager-timing-dummy", BCRYPT_ROUNDS);

function cookieBaseOptions(req) {
    return {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.MANAGERS_COOKIE_SECURE === "true",
        path: paths.cookiePath(req)
    };
}

function normalizeEmail(value) {
    return String(value || "").trim().toLowerCase();
}

function isValidEmail(email) {
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function passwordProblem(password) {
    const value = String(password || "");

    if (value.length < 12) {
        return "La contraseña debe tener al menos 12 caracteres.";
    }
    if (Buffer.byteLength(value, "utf8") > MAX_PASSWORD_BYTES) {
        return "La contraseña es demasiado larga.";
    }
    return null;
}

function hashPassword(password) {
    return bcrypt.hash(String(password), BCRYPT_ROUNDS);
}

function tempPassword() {
    return String(process.env.MANAGER_ADMIN_PASSWORD || "");
}

async function verifyPassword(password, hash) {
    try {
        return await bcrypt.compare(String(password || ""), String(hash || DUMMY_HASH));
    } catch (error) {
        return false;
    }
}

async function burnPasswordCheck(password) {
    try {
        await bcrypt.compare(String(password || ""), DUMMY_HASH);
    } catch (error) {
        // La comprobación ficticia solo busca igualar el tiempo de respuesta.
    }
}

function generateToken() {
    return crypto.randomBytes(32).toString("hex");
}

function hashToken(token) {
    return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function safeEqual(a, b) {
    const left = Buffer.from(String(a || ""), "utf8");
    const right = Buffer.from(String(b || ""), "utf8");
    return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function setSessionCookie(req, res, token) {
    res.cookie(SESSION_COOKIE, token, Object.assign({}, cookieBaseOptions(req), {
        maxAge: SESSION_TTL_MS
    }));
}

function clearSessionCookie(req, res) {
    res.clearCookie(SESSION_COOKIE, cookieBaseOptions(req));
}

function ensureLoginCsrf(req, res) {
    let token = req.cookies[LOGIN_CSRF_COOKIE];
    if (!TOKEN_PATTERN.test(token || "")) {
        token = generateToken();
        res.cookie(LOGIN_CSRF_COOKIE, token, Object.assign({}, cookieBaseOptions(req), {
            maxAge: LOGIN_CSRF_TTL_MS
        }));
    }
    return token;
}

function clearLoginCsrfCookie(req, res) {
    res.clearCookie(LOGIN_CSRF_COOKIE, cookieBaseOptions(req));
}

function validLoginCsrf(req) {
    const cookieToken = req.cookies[LOGIN_CSRF_COOKIE];
    const formToken = req.body && req.body._csrf;
    return TOKEN_PATTERN.test(cookieToken || "") && safeEqual(cookieToken, formToken);
}

async function createSession(userId) {
    await db.query("DELETE FROM managers.sessions WHERE expires_at <= now()");

    const token = generateToken();
    const csrfToken = generateToken();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

    await db.query(
        "INSERT INTO managers.sessions (token_hash, user_id, csrf_token, expires_at) VALUES ($1, $2, $3, $4)",
        [hashToken(token), userId, csrfToken, expiresAt]
    );

    return { token, csrfToken };
}

async function deleteSession(token) {
    if (!TOKEN_PATTERN.test(token || "")) return;
    await db.query("DELETE FROM managers.sessions WHERE token_hash = $1", [hashToken(token)]);
}

async function deleteUserSessions(userId, client) {
    const runner = client || db;
    await runner.query("DELETE FROM managers.sessions WHERE user_id = $1", [userId]);
}

async function findSession(token) {
    if (!TOKEN_PATTERN.test(token || "")) return null;

    const result = await db.query(
        "SELECT s.token_hash, s.csrf_token, u.id, u.email, u.name, u.is_active, u.must_change_password, " +
        "COALESCE(json_agg(DISTINCT jsonb_build_object('slug', r.slug, 'name', r.name)) FILTER (WHERE r.slug IS NOT NULL), '[]'::json) AS roles " +
        "FROM managers.sessions s " +
        "JOIN managers.users u ON u.id = s.user_id " +
        "LEFT JOIN managers.user_roles ur ON ur.user_id = u.id " +
        "LEFT JOIN managers.roles r ON r.id = ur.role_id " +
        "WHERE s.token_hash = $1 AND s.expires_at > now() " +
        "GROUP BY s.token_hash, u.id",
        [hashToken(token)]
    );

    const row = result.rows[0];
    if (!row) return null;

    if (!row.is_active) {
        await db.query("DELETE FROM managers.sessions WHERE token_hash = $1", [row.token_hash]);
        return null;
    }

    const roles = Array.isArray(row.roles) ? row.roles : [];

    return {
        tokenHash: row.token_hash,
        csrfToken: row.csrf_token,
        user: {
            id: row.id,
            email: row.email,
            name: row.name,
            isActive: row.is_active,
            mustChangePassword: row.must_change_password,
            roles: roles,
            isAdmin: roles.some(function (role) {
                return role.slug === "admin";
            })
        }
    };
}

async function loadManager(req, res, next) {
    res.locals.manager = null;
    res.locals.csrfToken = "";

    try {
        const token = req.cookies[SESSION_COOKIE];
        if (!token) return next();

        const session = await findSession(token);
        if (!session) {
            clearSessionCookie(req, res);
            return next();
        }

        req.manager = session.user;
        req.managerSession = session;
        res.locals.manager = session.user;
        res.locals.csrfToken = session.csrfToken;
        next();
    } catch (error) {
        next(error);
    }
}

function requireAuth(req, res, next) {
    if (!req.manager) {
        return res.redirect(303, paths.managerUrl(req, ""));
    }
    next();
}

function requirePasswordChanged(req, res, next) {
    if (req.manager && req.manager.mustChangePassword) {
        return res.redirect(303, paths.managerUrl(req, "/password"));
    }
    next();
}

function requireAdmin(req, res, next) {
    if (!req.manager) {
        return res.redirect(303, paths.managerUrl(req, ""));
    }
    if (req.manager.mustChangePassword) {
        return res.redirect(303, paths.managerUrl(req, "/password"));
    }
    if (!req.manager.isAdmin) {
        res.status(403);
        return res.render("managers/error", {
            title: "Acceso denegado",
            status: 403,
            message: "No tienes permisos para acceder a esta sección."
        });
    }
    next();
}

function validCsrf(req) {
    const expected = req.managerSession && req.managerSession.csrfToken;
    const provided = req.body && req.body._csrf;
    return Boolean(expected && safeEqual(expected, provided));
}

function verifyCsrf(req, res, next) {
    if (!validCsrf(req)) {
        res.status(403);
        return res.render("managers/error", {
            title: "Solicitud inválida",
            status: 403,
            message: "El formulario expiró o no es válido. Vuelve a intentarlo."
        });
    }
    next();
}

function parseSourceHost(value) {
    try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        return url.host.toLowerCase();
    } catch (error) {
        return null;
    }
}

function verifySameOrigin(req, res, next) {
    if (req.method !== "POST") return next();

    const reject = function () {
        res.status(403);
        return res.render("managers/error", {
            title: "Solicitud inválida",
            status: 403,
            message: "El origen de la solicitud no es válido."
        });
    };

    const originHeader = req.get("origin");
    const refererHeader = req.get("referer");
    const fetchSite = req.get("sec-fetch-site");
    const requestHost = String(req.get("host") || "").toLowerCase();

    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
        return reject();
    }

    const isSameHost = function (source) {
        const sourceHost = parseSourceHost(source);
        return Boolean(sourceHost && requestHost && sourceHost === requestHost);
    };

    if (originHeader && originHeader !== "null") {
        if (!isSameHost(originHeader)) return reject();
        return next();
    }

    if (originHeader === "null") {
        if (fetchSite && fetchSite !== "same-origin") return reject();
        if (refererHeader && !isSameHost(refererHeader)) return reject();
        return next();
    }

    if (refererHeader) {
        if (!isSameHost(refererHeader)) return reject();
        return next();
    }

    next();
}

module.exports = {
    SESSION_COOKIE: SESSION_COOKIE,
    normalizeEmail: normalizeEmail,
    isValidEmail: isValidEmail,
    passwordProblem: passwordProblem,
    hashPassword: hashPassword,
    tempPassword: tempPassword,
    verifyPassword: verifyPassword,
    burnPasswordCheck: burnPasswordCheck,
    setSessionCookie: setSessionCookie,
    clearSessionCookie: clearSessionCookie,
    ensureLoginCsrf: ensureLoginCsrf,
    clearLoginCsrfCookie: clearLoginCsrfCookie,
    validLoginCsrf: validLoginCsrf,
    createSession: createSession,
    deleteSession: deleteSession,
    deleteUserSessions: deleteUserSessions,
    loadManager: loadManager,
    requireAuth: requireAuth,
    requirePasswordChanged: requirePasswordChanged,
    requireAdmin: requireAdmin,
    validCsrf: validCsrf,
    verifyCsrf: verifyCsrf,
    verifySameOrigin: verifySameOrigin
};
