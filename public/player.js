(function () {
    "use strict";

    var audio = document.getElementById("player");
    if (!audio) return;

    var NOW_URL = "./music/api/now";
    var RETRY_DELAY = 2000;
    var ADVANCE_MARGIN = 1000;
    var FETCH_TIMEOUT = 10000;
    var LOAD_TIMEOUT = 15000;

    var toggles = Array.prototype.slice.call(document.querySelectorAll("[data-play]"));
    var labels = Array.prototype.slice.call(document.querySelectorAll("[data-live-label]"));
    var counters = Array.prototype.slice.call(document.querySelectorAll("[data-counter]"));
    var deckBrand = document.querySelector(".deck__brand");
    var deckModel = document.querySelector(".deck__model");
    var bars = Array.prototype.slice.call(document.querySelectorAll("[data-volume-level] i"));
    var upButtons = Array.prototype.slice.call(document.querySelectorAll("[data-volume-up]"));
    var downButtons = Array.prototype.slice.call(document.querySelectorAll("[data-volume-down]"));
    var muteButtons = Array.prototype.slice.call(document.querySelectorAll("[data-mute]"));

    var wantsPlay = false;
    var loading = false;
    var hasError = false;
    var noTracks = false;
    var requestId = 0;
    var current = null;
    var prefetched = null;
    var pendingCleanup = null;
    var counterBase = 0;
    var counterAt = 0;
    var ticker = null;
    var advanceTimer = null;
    var retryTimer = null;
    var loadTimer = null;

    function clamp(value) {
        return Math.min(1, Math.max(0, value));
    }

    function readVolume() {
        var stored = parseFloat(window.localStorage.getItem("fraktal:volume"));
        return isFinite(stored) ? clamp(stored) : 0.8;
    }

    audio.volume = readVolume();

    function paintVolume() {
        var volume = audio.volume;
        bars.forEach(function (bar, index) {
            var threshold = (index + 1) / bars.length;
            bar.classList.toggle("is-on", volume >= threshold - 0.001);
        });
        muteButtons.forEach(function (button) {
            button.setAttribute("aria-pressed", String(audio.muted));
        });
    }

    function paintPlaying() {
        document.body.classList.toggle("is-playing", wantsPlay);
        toggles.forEach(function (button) {
            button.setAttribute("aria-pressed", String(wantsPlay));
            button.setAttribute(
                "aria-label",
                wantsPlay ? "Pausar la radio en vivo" : "Reproducir la radio en vivo"
            );
        });

        var text = "En pausa";
        if (loading) {
            text = "Conectando…";
        } else if (hasError && wantsPlay) {
            text = "Reconectando…";
        } else if (wantsPlay) {
            text = "En vivo";
        } else if (noTracks) {
            text = "Sin música";
        }

        labels.forEach(function (label) {
            label.textContent = text;
        });
    }

    function paintTrackInfo(track) {
        var artist = track && typeof track.artist === "string" ? track.artist.trim() : "";
        var title = track && typeof track.title === "string" ? track.title.trim() : "";

        if (deckBrand) deckBrand.textContent = artist || "Fraktal";
        if (deckModel) deckModel.textContent = title || "Cabina de cinta";
    }

    function formatCounter(seconds) {
        var total = Math.max(0, Math.floor(seconds));
        var minutes = String(Math.floor(total / 60)).padStart(2, "0");
        var secs = String(total % 60).padStart(2, "0");
        return minutes + ":" + secs;
    }

    function paintCounter() {
        var value = 0;

        if (current) {
            value = counterBase;
            if (wantsPlay && !loading && !hasError) {
                value += (Date.now() - counterAt) / 1000;
            }
            if (isFinite(current.duration) && current.duration > 0) {
                value = Math.min(value, current.duration);
            }
        }

        var text = formatCounter(value);
        counters.forEach(function (counter) {
            counter.textContent = text;
        });
    }

    function startTicker() {
        stopTicker();
        ticker = window.setInterval(paintCounter, 500);
        paintCounter();
    }

    function stopTicker() {
        if (ticker) {
            window.clearInterval(ticker);
            ticker = null;
        }
    }

    function clearAdvance() {
        if (advanceTimer) {
            window.clearTimeout(advanceTimer);
            advanceTimer = null;
        }
    }

    function clearRetry() {
        if (retryTimer) {
            window.clearTimeout(retryTimer);
            retryTimer = null;
        }
    }

    function clearLoadTimeout() {
        if (loadTimer) {
            window.clearTimeout(loadTimer);
            loadTimer = null;
        }
    }

    function startLoadWatchdog(token) {
        clearLoadTimeout();
        loadTimer = window.setTimeout(function () {
            loadTimer = null;
            if (token !== requestId || !wantsPlay) return;
            requestId += 1;
            cancelPending();
            audio.pause();
            loading = false;
            hasError = true;
            clearAdvance();
            console.warn("[radio] La radio tardó demasiado en cargar; reintentando");
            paintPlaying();
            scheduleRetry();
        }, LOAD_TIMEOUT);
    }

    function cancelPending() {
        if (pendingCleanup) {
            var cleanup = pendingCleanup;
            pendingCleanup = null;
            cleanup();
        }
    }

    function scheduleRetry() {
        clearRetry();
        retryTimer = window.setTimeout(function () {
            retryTimer = null;
            if (wantsPlay) connect();
        }, RETRY_DELAY);
    }

    function scheduleAdvance(seconds) {
        clearAdvance();
        var delay = Math.max(0, seconds) * 1000 + ADVANCE_MARGIN;
        advanceTimer = window.setTimeout(function () {
            advanceTimer = null;
            if (wantsPlay) connect();
        }, delay);
    }

    function fetchNow() {
        var controller =
            typeof window.AbortController === "function" ? new window.AbortController() : null;
        var timer = null;
        var options = { cache: "no-store" };

        if (controller) {
            options.signal = controller.signal;
            timer = window.setTimeout(function () {
                controller.abort();
            }, FETCH_TIMEOUT);
        }

        function clear() {
            if (timer) {
                window.clearTimeout(timer);
                timer = null;
            }
        }

        return window
            .fetch(NOW_URL, options)
            .then(function (response) {
                if (!response.ok) throw new Error("HTTP " + response.status);
                return response.json();
            })
            .then(
                function (data) {
                    clear();
                    return data;
                },
                function (error) {
                    clear();
                    throw error;
                }
            );
    }

    function normalizePosition(position, duration) {
        var value = Number(position);
        if (!isFinite(value) || value < 0) value = 0;
        if (isFinite(duration) && duration > 0 && value > duration) value = duration;
        return value;
    }

    function estimateLivePosition(prefetch) {
        var elapsed = (Date.now() - prefetch.at) / 1000;
        return Math.max(0, prefetch.position + elapsed);
    }

    function canPlayDirect() {
        if (!prefetched || !prefetched.track) return false;
        if (audio.getAttribute("src") !== prefetched.track.url) return false;
        var duration = Number(prefetched.track.duration);
        if (!isFinite(duration) || duration <= 0) return false;
        return estimateLivePosition(prefetched) < duration - 1;
    }

    function playAudio(token) {
        var promise = audio.play();
        if (promise && typeof promise.catch === "function") {
            promise.catch(function (error) {
                if (token !== requestId || !wantsPlay) return;
                cancelPending();
                clearLoadTimeout();
                loading = false;
                clearAdvance();
                if (error && error.name === "NotAllowedError") {
                    wantsPlay = false;
                    hasError = false;
                    paintPlaying();
                    return;
                }
                hasError = true;
                console.warn(
                    "[radio] No se pudo iniciar la reproducción:",
                    error && error.message ? error.message : error
                );
                paintPlaying();
                scheduleRetry();
            });
        }
    }

    function startDirect() {
        var token = ++requestId;
        cancelPending();
        clearAdvance();
        clearRetry();
        clearLoadTimeout();

        var track = prefetched.track;
        var duration = Number(track.duration) || 0;
        var prefetch = prefetched;

        current = { id: track.id, url: track.url, duration: duration };
        loading = true;
        hasError = false;
        paintPlaying();
        startLoadWatchdog(token);

        function seekLive() {
            if (token !== requestId || !wantsPlay) return;
            var position = Math.min(
                estimateLivePosition(prefetch),
                Math.max(0, duration - 0.15)
            );
            var limit = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
            var target = Math.min(position, Math.max(0, limit - 0.15));

            counterBase = position;
            counterAt = Date.now();
            paintCounter();

            if (target > 0.05) {
                try {
                    audio.currentTime = target;
                } catch (error) {}
            }

            scheduleAdvance(Math.max(0, duration - position));
        }

        if (audio.readyState >= 1) {
            seekLive();
            playAudio(token);
            return;
        }

        function onLoaded() {
            cleanup();
            seekLive();
        }

        function cleanup() {
            audio.removeEventListener("loadedmetadata", onLoaded);
            if (pendingCleanup === cleanup) pendingCleanup = null;
        }

        pendingCleanup = cleanup;
        audio.addEventListener("loadedmetadata", onLoaded);
        playAudio(token);
    }

    function loadAndPlay(token, url, position, duration) {
        cancelPending();

        function onLoaded() {
            cleanup();
            if (token !== requestId || !wantsPlay) return;

            var limit = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
            var target = Math.min(position, Math.max(0, limit - 0.15));

            if (target > 0.05) {
                try {
                    audio.currentTime = target;
                } catch (error) {}
            }

            playAudio(token);
            scheduleAdvance(Math.max(0, duration - position));
        }

        function cleanup() {
            audio.removeEventListener("loadedmetadata", onLoaded);
            if (pendingCleanup === cleanup) pendingCleanup = null;
        }

        pendingCleanup = cleanup;
        audio.addEventListener("loadedmetadata", onLoaded);
        audio.preload = "auto";
        audio.src = url;
        audio.load();
    }

    function connect() {
        if (!wantsPlay) return;

        var token = ++requestId;
        cancelPending();
        clearLoadTimeout();
        loading = true;
        hasError = false;
        clearAdvance();
        clearRetry();
        paintPlaying();
        startLoadWatchdog(token);

        fetchNow()
            .then(function (data) {
                if (token !== requestId || !wantsPlay) return;

                if (!data || !data.track || !data.track.url) {
                    clearLoadTimeout();
                    noTracks = true;
                    loading = false;
                    hasError = false;
                    wantsPlay = false;
                    current = null;
                    prefetched = null;
                    paintTrackInfo(null);
                    stopTicker();
                    clearAdvance();
                    audio.pause();
                    audio.removeAttribute("src");
                    audio.preload = "none";
                    paintCounter();
                    paintPlaying();
                    return;
                }

                noTracks = false;
                var track = data.track;
                var duration = Number(track.duration);
                if (!isFinite(duration) || duration <= 0) duration = 0;
                var position = normalizePosition(data.position, duration);

                paintTrackInfo(track);
                current = { id: track.id, url: track.url, duration: duration };
                prefetched = { track: track, position: position, at: Date.now() };
                counterBase = position;
                counterAt = Date.now();
                paintCounter();

                loadAndPlay(token, track.url, position, duration);
            })
            .catch(function (error) {
                if (token !== requestId || !wantsPlay) return;
                clearLoadTimeout();
                loading = false;
                hasError = true;
                console.warn(
                    "[radio] No se pudo consultar la emisión:",
                    error && error.message ? error.message : error
                );
                paintPlaying();
                scheduleRetry();
            });
    }

    function prefetchNow() {
        fetchNow()
            .then(function (data) {
                if (wantsPlay || loading) return;

                if (!data || !data.track || !data.track.url) {
                    noTracks = true;
                    hasError = false;
                    prefetched = null;
                    paintTrackInfo(null);
                    audio.removeAttribute("src");
                    paintPlaying();
                    return;
                }

                noTracks = false;
                hasError = false;
                var duration = Number(data.track.duration);
                if (!isFinite(duration) || duration <= 0) duration = 0;
                var position = normalizePosition(data.position, duration);

                paintTrackInfo(data.track);
                prefetched = { track: data.track, position: position, at: Date.now() };
                audio.preload = "metadata";
                audio.src = data.track.url;
                audio.load();
                paintPlaying();
            })
            .catch(function (error) {
                console.warn(
                    "[radio] No se pudo consultar la emisión:",
                    error && error.message ? error.message : error
                );
            });
    }

    function startPlayback() {
        if (wantsPlay) return;
        wantsPlay = true;
        hasError = false;
        noTracks = false;
        clearRetry();

        if (canPlayDirect()) {
            startDirect();
        } else {
            connect();
        }
    }

    function pausePlayback() {
        if (current) {
            var value = counterBase;
            if (wantsPlay && !loading && !hasError) {
                value += (Date.now() - counterAt) / 1000;
            }
            if (isFinite(current.duration) && current.duration > 0) {
                value = Math.min(value, current.duration);
            }
            counterBase = Math.max(0, value);
            counterAt = Date.now();
        }

        wantsPlay = false;
        loading = false;
        hasError = false;
        requestId += 1;
        cancelPending();
        clearLoadTimeout();
        clearAdvance();
        clearRetry();
        stopTicker();
        audio.pause();
        paintCounter();
        paintPlaying();
    }

    function toggle() {
        if (wantsPlay) {
            pausePlayback();
        } else {
            startPlayback();
        }
    }

    function setVolume(value) {
        audio.muted = false;
        audio.volume = clamp(Math.round(value * 10) / 10);
        window.localStorage.setItem("fraktal:volume", String(audio.volume));
        paintVolume();
    }

    audio.addEventListener("playing", function () {
        if (!wantsPlay) return;
        clearLoadTimeout();
        loading = false;
        hasError = false;
        paintPlaying();
        startTicker();
    });

    audio.addEventListener("ended", function () {
        if (!wantsPlay) return;
        cancelPending();
        clearLoadTimeout();
        clearAdvance();
        loading = true;
        hasError = false;
        paintPlaying();
        connect();
    });

    audio.addEventListener("error", function () {
        if (!wantsPlay) return;
        requestId += 1;
        clearLoadTimeout();
        cancelPending();
        loading = false;
        hasError = true;
        clearAdvance();
        console.warn(
            "[radio] Error al cargar el audio:",
            audio.error && audio.error.message ? audio.error.message : "desconocido"
        );
        paintPlaying();
        scheduleRetry();
    });

    toggles.forEach(function (button) {
        button.addEventListener("click", toggle);
    });

    upButtons.forEach(function (button) {
        button.addEventListener("click", function () {
            setVolume(audio.volume + 0.1);
        });
    });

    downButtons.forEach(function (button) {
        button.addEventListener("click", function () {
            setVolume(audio.volume - 0.1);
        });
    });

    muteButtons.forEach(function (button) {
        button.addEventListener("click", function () {
            audio.muted = !audio.muted;
            paintVolume();
        });
    });

    paintVolume();
    paintPlaying();
    paintCounter();
    prefetchNow();
})();
