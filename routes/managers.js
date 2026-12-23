const express = require("express");
const db = require("../lib/db");
const auth = require("../lib/managers/auth");
const paths = require("../lib/managers/base-path");

const router = express.Router();

const INVALID_LOGIN = "Correo o contraseña incorrectos.";
const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOTICES = {
    created: "Usuario creado. Deberá cambiar la contraseña en su primer ingreso.",
    updated: "Usuario actualizado.",
    status: "Estado del usuario actualizado.",
    reset: "Contraseña temporal restablecida."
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

function remainingLockTime(lockedUntil) {
    if (!lockedUntil) return null;

    const until = new Date(lockedUntil).getTime();
    if (!Number.isFinite(until)) return null;

    const difference = until - Date.now();
    if (difference <= 0) return null;

    const seconds = Math.ceil(difference / 1000);
    const minutes = Math.floor(seconds / 60);
    const restSeconds = seconds % 60;
    const secondsText = restSeconds + (restSeconds === 1 ? " segundo" : " segundos");

    if (minutes === 0) {
        return { seconds: seconds, text: secondsText };
    }

    const minutesText = minutes + (minutes === 1 ? " minuto" : " minutos");
    if (restSeconds === 0) {
        return { seconds: seconds, text: minutesText };
    }

    return { seconds: seconds, text: minutesText + " y " + secondsText };
}

function renderLogin(req, res, options) {
    const opts = options || {};
    const csrfToken = auth.ensureLoginCsrf(req, res);

    return res.status(opts.status || 200).render("managers/login", {
        title: opts.title || "Acceso interno",
        email: opts.email || "",
        error: opts.error || "",
        notice: opts.notice || "",
        lockRemaining: opts.lockRemaining || "",
        csrfToken: csrfToken
    });
}

async function loadRoles(client) {
    const runner = client || db;
    const result = await runner.query(
        "SELECT id, slug, name, description FROM managers.roles ORDER BY id"
    );
    return result.rows;
}

function readRoleIds(raw, roles) {
    const list = Array.isArray(raw) ? raw : (raw == null ? [] : [raw]);
    const allowed = new Set(roles.map(function (role) { return String(role.id); }));

    if (list.some(function (value) { return !allowed.has(String(value)); })) {
        return null;
    }

    const unique = Array.from(new Set(list.map(function (value) { return Number(value); })));
    unique.sort(function (a, b) { return a - b; });
    return unique;
}

function validateUserPayload(body, roles) {
    const source = body || {};
    const name = String(source.name || "").trim();
    const email = auth.normalizeEmail(source.email);
    const roleIds = readRoleIds(source.roles, roles);
    const errors = {};

    if (name.length < 2 || name.length > 120) {
        errors.name = "El nombre debe tener entre 2 y 120 caracteres.";
    }
    if (!auth.isValidEmail(email)) {
        errors.email = "Ingresa un correo electrónico válido.";
    }
    if (!roleIds || roleIds.length === 0) {
        errors.roles = "Selecciona al menos un rol.";
    }

    return {
        values: {
            name: name,
            email: email,
            is_active: source.is_active === "1"
        },
        roleIds: roleIds || [],
        errors: errors
    };
}

function renderUserForm(res, options) {
    const selected = new Set(options.roleIds.map(Number));
    const roles = options.roles.map(function (role) {
        return Object.assign({}, role, { selected: selected.has(role.id) });
    });

    return res.status(options.status || 200).render("managers/user-form", {
        title: options.isNew ? "Nuevo usuario" : "Editar usuario",
        isNew: options.isNew,
        userId: options.userId || "",
        form: options.values,
        roles: roles,
        errors: options.errors || {}
    });
}

async function findUser(id, client) {
    if (!UUID_PATTERN.test(String(id || ""))) return null;
    const runner = client || db;
    const result = await runner.query(
        "SELECT id, email, name, is_active, must_change_password FROM managers.users WHERE id = $1",
        [id]
    );
    return result.rows[0] || null;
}

async function getUserRoleIds(id, client) {
    const runner = client || db;
    const result = await runner.query(
        "SELECT role_id FROM managers.user_roles WHERE user_id = $1 ORDER BY role_id",
        [id]
    );
    return result.rows.map(function (row) { return Number(row.role_id); });
}

router.use(function managersHeaders(req, res, next) {
    req.basePath = paths.getBasePath(req);
    res.locals.basePath = req.basePath;
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("X-Frame-Options", "DENY");
    res.set("Referrer-Policy", "no-referrer");
    res.set(
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; " +
        "font-src https://fonts.gstatic.com; script-src 'none'; frame-ancestors 'none'; " +
        "form-action 'self'; base-uri 'none'"
    );
    next();
});

router.use(auth.verifySameOrigin);
router.use(auth.loadManager);
router.use(function (req, res, next) {
    res.locals.currentPath = req.path;
    next();
});

router.use("/music", require("./managers-music"));

router.get("/", asyncRoute(async function (req, res) {
    if (!req.manager) {
        return renderLogin(req, res, {
            notice: req.query.logout === "1" ? "Sesión cerrada." : ""
        });
    }

    if (req.manager.mustChangePassword) {
        return res.redirect(303, paths.managerUrl(req, "/password"));
    }

    let stats = null;
    if (req.manager.isAdmin) {
        const result = await db.query(
            "SELECT count(*)::int AS total, " +
            "count(*) FILTER (WHERE is_active)::int AS active, " +
            "count(*) FILTER (WHERE NOT is_active)::int AS inactive " +
            "FROM managers.users"
        );
        stats = result.rows[0];
    }

    res.render("managers/dashboard", {
        title: "Panel",
        stats: stats,
        notice: req.query.password === "changed" ? "Contraseña actualizada." : ""
    });
}));

router.get("/login", function (req, res) {
    res.redirect(303, paths.managerUrl(req, ""));
});

router.post("/login", asyncRoute(async function (req, res) {
    const email = auth.normalizeEmail(req.body && req.body.email);
    const password = String((req.body && req.body.password) || "");

    if (!auth.validLoginCsrf(req)) {
        auth.clearLoginCsrfCookie(req, res);
        return renderLogin(req, res, {
            status: 403,
            email: email,
            error: "El formulario expiró. Intenta de nuevo."
        });
    }

    const fail = function () {
        return renderLogin(req, res, {
            status: 401,
            email: email,
            error: INVALID_LOGIN
        });
    };

    if (!email || !password) {
        return fail();
    }

    const result = await db.query(
        "SELECT id, email, name, password_hash, is_active, must_change_password, locked_until " +
        "FROM managers.users WHERE email = $1",
        [email]
    );
    const user = result.rows[0];

    if (!user) {
        await auth.burnPasswordCheck(password);
        return fail();
    }

    const matches = await auth.verifyPassword(password, user.password_hash);

    const renderLocked = function (remaining) {
        res.set("Retry-After", String(remaining.seconds));
        return renderLogin(req, res, {
            status: 423,
            email: email,
            lockRemaining: remaining.text
        });
    };

    if (!user.is_active) {
        return fail();
    }

    const currentLock = remainingLockTime(user.locked_until);
    if (currentLock) {
        return renderLocked(currentLock);
    }

    if (!matches) {
        const updated = await db.query(
            "UPDATE managers.users " +
            "SET failed_login_attempts = CASE WHEN failed_login_attempts + 1 >= $2::int THEN 0 ELSE failed_login_attempts + 1 END, " +
            "locked_until = CASE " +
            "WHEN failed_login_attempts + 1 >= $2::int THEN now() + ($3::int * interval '1 minute') " +
            "WHEN locked_until IS NOT NULL AND locked_until <= now() THEN NULL " +
            "ELSE locked_until END, " +
            "updated_at = now() " +
            "WHERE id = $1 AND is_active = true " +
            "RETURNING locked_until",
            [user.id, MAX_LOGIN_ATTEMPTS, LOCK_MINUTES]
        );

        const newLock = updated.rows[0] ? remainingLockTime(updated.rows[0].locked_until) : null;
        if (newLock) {
            return renderLocked(newLock);
        }
        return fail();
    }

    await db.query(
        "UPDATE managers.users " +
        "SET failed_login_attempts = 0, locked_until = NULL, last_login_at = now(), updated_at = now() " +
        "WHERE id = $1",
        [user.id]
    );

    const session = await auth.createSession(user.id);
    auth.setSessionCookie(req, res, session.token);
    auth.clearLoginCsrfCookie(req, res);

    if (user.must_change_password) {
        return res.redirect(303, paths.managerUrl(req, "/password"));
    }
    res.redirect(303, paths.managerUrl(req, ""));
}));

router.post("/logout", auth.requireAuth, auth.verifyCsrf, asyncRoute(async function (req, res) {
    await auth.deleteSession(req.cookies[auth.SESSION_COOKIE]);
    auth.clearSessionCookie(req, res);
    res.redirect(303, paths.managerUrl(req, "?logout=1"));
}));

router.get("/password", auth.requireAuth, function (req, res) {
    res.render("managers/password", {
        title: "Cambiar contraseña",
        forced: req.manager.mustChangePassword,
        error: ""
    });
});

router.post("/password", auth.requireAuth, auth.verifyCsrf, asyncRoute(async function (req, res) {
    const forced = req.manager.mustChangePassword;
    const currentPassword = String((req.body && req.body.current_password) || "");
    const newPassword = String((req.body && req.body.new_password) || "");
    const confirmation = String((req.body && req.body.confirm_password) || "");

    const fail = function (message, status) {
        return res.status(status || 422).render("managers/password", {
            title: "Cambiar contraseña",
            forced: forced,
            error: message
        });
    };

    if (!currentPassword || !newPassword) {
        return fail("Completa todos los campos.");
    }

    const policyError = auth.passwordProblem(newPassword);
    if (policyError) return fail(policyError);

    if (newPassword !== confirmation) {
        return fail("La confirmación no coincide con la nueva contraseña.");
    }
    if (currentPassword === newPassword) {
        return fail("La nueva contraseña debe ser diferente de la actual.");
    }

    const result = await db.query(
        "SELECT password_hash FROM managers.users WHERE id = $1 AND is_active = true",
        [req.manager.id]
    );
    const row = result.rows[0];
    if (!row) {
        auth.clearSessionCookie(req, res);
        return res.redirect(303, paths.managerUrl(req, ""));
    }

    if (!(await auth.verifyPassword(currentPassword, row.password_hash))) {
        return fail("La contraseña actual no es correcta.");
    }

    const passwordHash = await auth.hashPassword(newPassword);

    await db.withTransaction(async function (client) {
        await client.query(
            "UPDATE managers.users " +
            "SET password_hash = $1, must_change_password = false, failed_login_attempts = 0, " +
            "locked_until = NULL, updated_at = now() " +
            "WHERE id = $2 AND is_active = true",
            [passwordHash, req.manager.id]
        );
        await auth.deleteUserSessions(req.manager.id, client);
    });

    const session = await auth.createSession(req.manager.id);
    auth.setSessionCookie(req, res, session.token);
    res.redirect(303, paths.managerUrl(req, "?password=changed"));
}));

router.get("/users", auth.requireAdmin, asyncRoute(async function (req, res) {
    const result = await db.query(
        "SELECT u.id, u.email, u.name, u.is_active, u.must_change_password, u.last_login_at, u.created_at, " +
        "COALESCE(json_agg(DISTINCT jsonb_build_object('slug', r.slug, 'name', r.name)) FILTER (WHERE r.slug IS NOT NULL), '[]'::json) AS roles " +
        "FROM managers.users u " +
        "LEFT JOIN managers.user_roles ur ON ur.user_id = u.id " +
        "LEFT JOIN managers.roles r ON r.id = ur.role_id " +
        "GROUP BY u.id " +
        "ORDER BY u.created_at ASC, u.email ASC"
    );

    const users = result.rows.map(function (user) {
        return {
            id: user.id,
            email: user.email,
            name: user.name,
            is_active: user.is_active,
            must_change_password: user.must_change_password,
            roles: Array.isArray(user.roles) ? user.roles : [],
            last_login_text: formatDate(user.last_login_at),
            created_text: formatDate(user.created_at)
        };
    });

    res.render("managers/users", {
        title: "Usuarios",
        users: users,
        notice: NOTICES[req.query.notice] || ""
    });
}));

router.get("/users/new", auth.requireAdmin, asyncRoute(async function (req, res) {
    const roles = await loadRoles();
    renderUserForm(res, {
        isNew: true,
        roles: roles,
        roleIds: [],
        values: { name: "", email: "", is_active: true },
        errors: {}
    });
}));

router.post("/users", auth.requireAdmin, auth.verifyCsrf, asyncRoute(async function (req, res) {
    const roles = await loadRoles();
    const parsed = validateUserPayload(req.body, roles);
    const password = String((req.body && req.body.password) || "");
    const confirmation = String((req.body && req.body.confirm_password) || "");

    const policyError = auth.passwordProblem(password);
    if (policyError) {
        parsed.errors.password = policyError;
    } else if (password !== confirmation) {
        parsed.errors.confirm_password = "Las contraseñas no coinciden.";
    }

    if (Object.keys(parsed.errors).length > 0) {
        return renderUserForm(res, {
            status: 422,
            isNew: true,
            roles: roles,
            roleIds: parsed.roleIds,
            values: parsed.values,
            errors: parsed.errors
        });
    }

    const passwordHash = await auth.hashPassword(password);

    try {
        await db.withTransaction(async function (client) {
            const inserted = await client.query(
                "INSERT INTO managers.users (email, name, password_hash, is_active, must_change_password) " +
                "VALUES ($1, $2, $3, $4, true) RETURNING id",
                [parsed.values.email, parsed.values.name, passwordHash, parsed.values.is_active]
            );
            const userId = inserted.rows[0].id;

            for (const roleId of parsed.roleIds) {
                await client.query(
                    "INSERT INTO managers.user_roles (user_id, role_id) VALUES ($1, $2)",
                    [userId, roleId]
                );
            }
        });
    } catch (error) {
        if (error.code === "23505") {
            parsed.errors.email = "Ya existe un usuario con ese correo.";
            return renderUserForm(res, {
                status: 422,
                isNew: true,
                roles: roles,
                roleIds: parsed.roleIds,
                values: parsed.values,
                errors: parsed.errors
            });
        }
        throw error;
    }

    res.redirect(303, paths.managerUrl(req, "/users?notice=created"));
}));

router.get("/users/:id/edit", auth.requireAdmin, asyncRoute(async function (req, res) {
    const user = await findUser(req.params.id);
    if (!user) {
        return renderError(res, 404, "Usuario no encontrado", "El usuario solicitado no existe.");
    }

    const roles = await loadRoles();
    const roleIds = await getUserRoleIds(user.id);

    renderUserForm(res, {
        isNew: false,
        userId: user.id,
        roles: roles,
        roleIds: roleIds,
        values: user,
        errors: {}
    });
}));

router.post("/users/:id", auth.requireAdmin, auth.verifyCsrf, asyncRoute(async function (req, res) {
    const user = await findUser(req.params.id);
    if (!user) {
        return renderError(res, 404, "Usuario no encontrado", "El usuario solicitado no existe.");
    }

    const roles = await loadRoles();
    const parsed = validateUserPayload(req.body, roles);

    if (user.id === req.manager.id && !parsed.values.is_active) {
        parsed.errors.is_active = "No puedes desactivar tu propia cuenta.";
    }

    if (Object.keys(parsed.errors).length > 0) {
        return renderUserForm(res, {
            status: 422,
            isNew: false,
            userId: user.id,
            roles: roles,
            roleIds: parsed.roleIds,
            values: parsed.values,
            errors: parsed.errors
        });
    }

    const adminRole = roles.find(function (role) { return role.slug === "admin"; });
    const nextIsActiveAdmin = parsed.values.is_active && adminRole && parsed.roleIds.includes(adminRole.id);

    try {
        await db.withTransaction(async function (client) {
            const lockedTarget = await client.query(
                "SELECT id FROM managers.users WHERE id = $1 FOR UPDATE",
                [user.id]
            );
            if (!lockedTarget.rows[0]) {
                const missing = new Error("missing_user");
                missing.code = "MISSING_USER";
                throw missing;
            }

            const activeAdmins = await client.query(
                "SELECT u.id FROM managers.users u " +
                "JOIN managers.user_roles ur ON ur.user_id = u.id " +
                "JOIN managers.roles r ON r.id = ur.role_id " +
                "WHERE r.slug = 'admin' AND u.is_active " +
                "ORDER BY u.id FOR UPDATE OF u"
            );

            const currentIsActiveAdmin = activeAdmins.rows.some(function (row) {
                return row.id === user.id;
            });
            const otherActiveAdmins = activeAdmins.rows.filter(function (row) {
                return row.id !== user.id;
            }).length;

            if (currentIsActiveAdmin && !nextIsActiveAdmin && otherActiveAdmins === 0) {
                const lastAdmin = new Error("last_admin");
                lastAdmin.code = "LAST_ADMIN";
                throw lastAdmin;
            }

            await client.query(
                "UPDATE managers.users SET email = $1, name = $2, is_active = $3, updated_at = now() WHERE id = $4",
                [parsed.values.email, parsed.values.name, parsed.values.is_active, user.id]
            );

            await client.query("DELETE FROM managers.user_roles WHERE user_id = $1", [user.id]);
            for (const roleId of parsed.roleIds) {
                await client.query(
                    "INSERT INTO managers.user_roles (user_id, role_id) VALUES ($1, $2)",
                    [user.id, roleId]
                );
            }

            if (!parsed.values.is_active) {
                await auth.deleteUserSessions(user.id, client);
            }
        });
    } catch (error) {
        if (error.code === "23505") {
            parsed.errors.email = "Ya existe un usuario con ese correo.";
            return renderUserForm(res, {
                status: 422,
                isNew: false,
                userId: user.id,
                roles: roles,
                roleIds: parsed.roleIds,
                values: parsed.values,
                errors: parsed.errors
            });
        }
        if (error.code === "LAST_ADMIN") {
            parsed.errors.roles = "No se puede dejar el panel sin al menos un administrador activo.";
            return renderUserForm(res, {
                status: 409,
                isNew: false,
                userId: user.id,
                roles: roles,
                roleIds: parsed.roleIds,
                values: parsed.values,
                errors: parsed.errors
            });
        }
        if (error.code === "MISSING_USER") {
            return renderError(res, 404, "Usuario no encontrado", "El usuario solicitado no existe.");
        }
        throw error;
    }

    res.redirect(303, paths.managerUrl(req, "/users?notice=updated"));
}));

router.post("/users/:id/status", auth.requireAdmin, auth.verifyCsrf, asyncRoute(async function (req, res) {
    const desiredActive = req.body && (req.body.is_active === "1" || req.body.is_active === "true");

    const user = await findUser(req.params.id);
    if (!user) {
        return renderError(res, 404, "Usuario no encontrado", "El usuario solicitado no existe.");
    }
    if (user.id === req.manager.id && !desiredActive) {
        return renderError(res, 422, "Acción no permitida", "No puedes desactivar tu propia cuenta.");
    }

    try {
        await db.withTransaction(async function (client) {
            const lockedTarget = await client.query(
                "SELECT id FROM managers.users WHERE id = $1 FOR UPDATE",
                [user.id]
            );
            if (!lockedTarget.rows[0]) {
                const missing = new Error("missing_user");
                missing.code = "MISSING_USER";
                throw missing;
            }

            if (!desiredActive) {
                const activeAdmins = await client.query(
                    "SELECT u.id FROM managers.users u " +
                    "JOIN managers.user_roles ur ON ur.user_id = u.id " +
                    "JOIN managers.roles r ON r.id = ur.role_id " +
                    "WHERE r.slug = 'admin' AND u.is_active " +
                    "ORDER BY u.id FOR UPDATE OF u"
                );

                const isActiveAdmin = activeAdmins.rows.some(function (row) {
                    return row.id === user.id;
                });
                if (isActiveAdmin && activeAdmins.rows.length <= 1) {
                    const lastAdmin = new Error("last_admin");
                    lastAdmin.code = "LAST_ADMIN";
                    throw lastAdmin;
                }
            }

            await client.query(
                "UPDATE managers.users SET is_active = $1, updated_at = now() WHERE id = $2",
                [desiredActive, user.id]
            );

            if (!desiredActive) {
                await auth.deleteUserSessions(user.id, client);
            }
        });
    } catch (error) {
        if (error.code === "LAST_ADMIN") {
            return renderError(
                res,
                409,
                "Acción no permitida",
                "No se puede desactivar al último administrador activo."
            );
        }
        if (error.code === "MISSING_USER") {
            return renderError(res, 404, "Usuario no encontrado", "El usuario solicitado no existe.");
        }
        throw error;
    }

    res.redirect(303, paths.managerUrl(req, "/users?notice=status"));
}));

router.post("/users/:id/password", auth.requireAdmin, auth.verifyCsrf, asyncRoute(async function (req, res) {
    const user = await findUser(req.params.id);
    if (!user) {
        return renderError(res, 404, "Usuario no encontrado", "El usuario solicitado no existe.");
    }
    if (user.id === req.manager.id) {
        return renderError(
            res,
            422,
            "Acción no permitida",
            "Usa la opción Cambiar contraseña para tu propia cuenta."
        );
    }

    const password = String((req.body && req.body.password) || "");
    const confirmation = String((req.body && req.body.confirm_password) || "");
    const policyError = auth.passwordProblem(password);

    if (policyError) {
        return renderError(res, 422, "Contraseña no válida", policyError);
    }
    if (password !== confirmation) {
        return renderError(res, 422, "Contraseña no válida", "Las contraseñas no coinciden.");
    }

    const passwordHash = await auth.hashPassword(password);

    await db.withTransaction(async function (client) {
        await client.query(
            "UPDATE managers.users " +
            "SET password_hash = $1, must_change_password = true, failed_login_attempts = 0, " +
            "locked_until = NULL, updated_at = now() " +
            "WHERE id = $2",
            [passwordHash, user.id]
        );
        await auth.deleteUserSessions(user.id, client);
    });

    res.redirect(303, paths.managerUrl(req, "/users?notice=reset"));
}));

router.use(function (req, res) {
    renderError(res, 404, "No encontrado", "El recurso solicitado no existe.");
});

router.use(function (error, req, res, next) {
    console.error("[managers] " + req.method + " " + req.originalUrl + ": " + error.message);

    if (res.headersSent) return next(error);

    try {
        res.status(500).render("managers/error", {
            title: "Error interno",
            status: 500,
            message: "No se pudo completar la solicitud. Intenta de nuevo."
        });
    } catch (renderError) {
        res.status(500).type("text/plain").send("Error interno");
    }
});

module.exports = router;
