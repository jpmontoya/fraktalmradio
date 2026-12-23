const library = require("./library");

let queue = [];
let current = null;
let startedAt = 0;
let lastTrackId = null;
let timer = null;
let lock = Promise.resolve();

function withLock(task) {
    const run = lock.then(task, task);
    lock = run.catch(function () {});
    return run;
}

function shuffle(items) {
    for (let i = items.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const temp = items[i];
        items[i] = items[j];
        items[j] = temp;
    }
    return items;
}

function clearTimer() {
    if (timer) {
        clearTimeout(timer);
        timer = null;
    }
}

function schedule(remainingSeconds) {
    clearTimer();
    const delay = Math.max(0, remainingSeconds) * 1000 + 50;

    timer = setTimeout(function () {
        timer = null;
        withLock(async function () {
            await library.ensureFresh();
            syncLocked();
        }).catch(function (error) {
            console.error("[music] Error en la emisión: " + error.message);
        });
    }, delay);

    if (typeof timer.unref === "function") timer.unref();
}

function pickNextLocked(tracks) {
    const existing = new Map(
        tracks.map(function (track) {
            return [track.id, track];
        })
    );

    queue = queue.filter(function (id) {
        return existing.has(id);
    });

    let next = null;
    while (queue.length > 0) {
        const id = queue.shift();
        if (id === lastTrackId && tracks.length > 1) continue;
        const candidate = existing.get(id);
        if (candidate) {
            next = candidate;
            break;
        }
    }

    if (!next) {
        const ids = shuffle(
            tracks.map(function (track) {
                return track.id;
            })
        );

        if (ids.length > 1 && ids[0] === lastTrackId) {
            const swapIndex = 1 + Math.floor(Math.random() * (ids.length - 1));
            const first = ids[0];
            ids[0] = ids[swapIndex];
            ids[swapIndex] = first;
        }

        queue = ids;
        next = existing.get(queue.shift()) || null;
    }

    if (!next) next = tracks[0];

    current = next;
    startedAt = Date.now();
    lastTrackId = next.id;
    schedule(next.duration);
}

function syncLocked() {
    const tracks = library.getTracks();

    if (tracks.length === 0) {
        clearTimer();
        queue = [];
        current = null;
        startedAt = 0;
        return;
    }

    const fresh = current ? library.getTrack(current.id) : null;
    if (!fresh) {
        pickNextLocked(tracks);
        return;
    }

    current = fresh;
    const elapsed = (Date.now() - startedAt) / 1000;
    if (elapsed >= current.duration) {
        pickNextLocked(tracks);
    } else {
        schedule(current.duration - elapsed);
    }
}

function publicTrack(track) {
    return {
        id: track.id,
        title: track.title,
        artist: track.artist,
        genre: track.genre || null,
        duration: track.duration,
        url: "music/audio/" + encodeURIComponent(track.id)
    };
}

function getNow() {
    return withLock(async function () {
        await library.ensureFresh();
        syncLocked();

        if (!current) {
            return { track: null, position: 0, serverTime: Date.now() };
        }

        const position = Math.max(
            0,
            Math.min(current.duration, (Date.now() - startedAt) / 1000)
        );

        return {
            track: publicTrack(current),
            position: position,
            serverTime: Date.now()
        };
    });
}

function start() {
    return withLock(async function () {
        await library.ensureFresh(true);
        const tracks = library.getTracks();
        console.log(
            "[music] Carpeta " + library.MUSIC_DIR + ": " + tracks.length + " canción(es) detectada(s)"
        );
        syncLocked();
    }).catch(function (error) {
        console.error("[music] No se pudo iniciar la emisión: " + error.message);
    });
}

function handleMissing(id) {
    return withLock(async function () {
        await library.rescan();
        if (current && current.id === id) {
            const tracks = library.getTracks();
            if (tracks.length > 0) {
                pickNextLocked(tracks);
            } else {
                syncLocked();
            }
        } else {
            syncLocked();
        }
    }).catch(function (error) {
        console.error("[music] Error actualizando la emisión: " + error.message);
    });
}

module.exports = {
    getNow: getNow,
    start: start,
    handleMissing: handleMissing
};
