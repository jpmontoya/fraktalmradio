(function () {
    "use strict";

    /* ---------- Menu movil ---------- */

    var navToggle = document.querySelector("[data-nav-toggle]");
    var nav = document.getElementById("site-nav");

    if (navToggle && nav) {
        var closeNav = function () {
            navToggle.setAttribute("aria-expanded", "false");
            nav.classList.remove("is-open");
        };

        navToggle.addEventListener("click", function () {
            var isOpen = navToggle.getAttribute("aria-expanded") === "true";
            navToggle.setAttribute("aria-expanded", String(!isOpen));
            nav.classList.toggle("is-open", !isOpen);
        });

        nav.addEventListener("click", function (event) {
            if (event.target.closest("a")) closeNav();
        });

        document.addEventListener("keydown", function (event) {
            if (event.key === "Escape") closeNav();
        });
    }

    /* ---------- Carrusel de bandas (solo responde a la persona) ---------- */

    var carousel = document.querySelector("[data-carousel]");
    if (!carousel) return;

    var slides = Array.prototype.slice.call(carousel.querySelectorAll("[data-slide]"));
    var dotsWrap = document.querySelector("[data-carousel-dots]");
    var prev = document.querySelector("[data-carousel-prev]");
    var next = document.querySelector("[data-carousel-next]");
    var bandLabel = document.querySelector("[data-band-label]");
    var tagLabel = document.querySelector("[data-tag-label]");
    var index = 0;
    var dots = [];

    if (dotsWrap) {
        slides.forEach(function (slide, i) {
            var dot = document.createElement("button");
            dot.type = "button";
            dot.setAttribute("aria-label", "Ver " + (slide.getAttribute("data-band") || "banda"));
            dot.addEventListener("click", function () {
                goTo(i);
            });
            dotsWrap.appendChild(dot);
            dots.push(dot);
        });
    }

    function goTo(target) {
        index = (target + slides.length) % slides.length;

        slides.forEach(function (slide, i) {
            var active = i === index;
            slide.classList.toggle("is-active", active);
            slide.setAttribute("aria-hidden", String(!active));
            slide.setAttribute("tabindex", active ? "0" : "-1");
            if (active) {
                slide.removeAttribute("inert");
            } else {
                slide.setAttribute("inert", "");
            }
        });

        dots.forEach(function (dot, i) {
            dot.setAttribute("aria-current", String(i === index));
        });

        if (bandLabel) {
            bandLabel.textContent = slides[index].getAttribute("data-band") || "";
        }
        if (tagLabel) {
            tagLabel.textContent = slides[index].getAttribute("data-tag") || "";
        }
    }

    if (prev) {
        prev.addEventListener("click", function () {
            goTo(index - 1);
        });
    }

    if (next) {
        next.addEventListener("click", function () {
            goTo(index + 1);
        });
    }

    goTo(0);
})();
