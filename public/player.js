(function () {
    "use strict";

    var audio = document.getElementById("player");
    if (!audio) return;

    var toggles = Array.prototype.slice.call(document.querySelectorAll("[data-play]"));
    var labels = Array.prototype.slice.call(document.querySelectorAll("[data-live-label]"));
    var counters = Array.prototype.slice.call(document.querySelectorAll("[data-counter]"));
    var bars = Array.prototype.slice.call(document.querySelectorAll("[data-volume-level] i"));
    var upButtons = Array.prototype.slice.call(document.querySelectorAll("[data-volume-up]"));
    var downButtons = Array.prototype.slice.call(document.querySelectorAll("[data-volume-down]"));
    var muteButtons = Array.prototype.slice.call(document.querySelectorAll("[data-mute]"));

    var playing = false;
    var started = false;
    var seconds = 0;
    var timer = null;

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
        document.body.classList.toggle("is-playing", playing);
        toggles.forEach(function (button) {
            button.setAttribute("aria-pressed", String(playing));
            button.setAttribute(
                "aria-label",
                playing ? "Pausar la radio en vivo" : "Reproducir la radio en vivo"
            );
        });
        labels.forEach(function (label) {
            label.textContent = playing ? "En vivo" : "En pausa";
        });
    }

    function formatCounter() {
        var minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
        var secs = String(seconds % 60).padStart(2, "0");
        return minutes + ":" + secs;
    }

    function startCounter() {
        stopCounter();
        timer = window.setInterval(function () {
            seconds += 1;
            counters.forEach(function (counter) {
                counter.textContent = formatCounter();
            });
        }, 1000);
    }

    function stopCounter() {
        if (timer) {
            window.clearInterval(timer);
            timer = null;
        }
    }

    function setVolume(value) {
        audio.muted = false;
        audio.volume = clamp(Math.round(value * 10) / 10);
        window.localStorage.setItem("fraktal:volume", String(audio.volume));
        paintVolume();
    }

    function toggle() {
        if (playing) {
            audio.pause();
            return;
        }

        if (!started) {
            audio.load();
            started = true;
        }

        var promise = audio.play();
        if (promise && typeof promise.catch === "function") {
            promise.catch(function () {
                playing = false;
                paintPlaying();
            });
        }
    }

    audio.addEventListener("playing", function () {
        playing = true;
        paintPlaying();
        startCounter();
    });

    audio.addEventListener("pause", function () {
        playing = false;
        paintPlaying();
        stopCounter();
    });

    audio.addEventListener("error", function () {
        playing = false;
        paintPlaying();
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
})();
