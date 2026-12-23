const GENRES = Object.freeze([
    "Heavy Metal",
    "Thrash Metal",
    "Black Metal",
    "Black/Thrash Metal",
    "Glam",
    "Hard Rock"
]);

const MAX_TEXT_LENGTH = 200;

function normalizeMusicText(value) {
    const collapsed = String(value == null ? "" : value)
        .normalize("NFC")
        .trim()
        .replace(/\s+/g, " ");

    if (!collapsed) return "";

    return collapsed
        .toLowerCase()
        .replace(/(^|\s)(\p{L})/gu, function (match, gap, letter) {
            return gap + letter.toUpperCase();
        });
}

function validateMusicMetadata(source) {
    const body = source || {};
    const artist = normalizeMusicText(body.artist);
    const title = normalizeMusicText(body.title);
    const genre = String(body.genre == null ? "" : body.genre);
    const errors = {};

    if (!artist) {
        errors.artist = "Ingresa el artista o banda.";
    } else if (artist.length > MAX_TEXT_LENGTH) {
        errors.artist = "El artista no puede superar 200 caracteres.";
    }

    if (!title) {
        errors.title = "Ingresa el título de la canción.";
    } else if (title.length > MAX_TEXT_LENGTH) {
        errors.title = "El título no puede superar 200 caracteres.";
    }

    if (!GENRES.includes(genre)) {
        errors.genre = "Selecciona un género válido.";
    }

    return {
        values: { artist: artist, title: title, genre: genre },
        errors: errors
    };
}

module.exports = {
    GENRES: GENRES,
    MAX_TEXT_LENGTH: MAX_TEXT_LENGTH,
    normalizeMusicText: normalizeMusicText,
    validateMusicMetadata: validateMusicMetadata
};
