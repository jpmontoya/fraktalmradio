const test = require("node:test");
const assert = require("node:assert/strict");
const metadata = require("../lib/music/metadata");

test("normaliza artista y título con mayúscula inicial por palabra", function () {
    const result = metadata.validateMusicMetadata({
        artist: "  JOSÉ   de la   peña ",
        title: " LA VOZ  DE LOS 80 ",
        genre: "Glam"
    });

    assert.deepEqual(result.errors, {});
    assert.equal(result.values.artist, "José De La Peña");
    assert.equal(result.values.title, "La Voz De Los 80");
    assert.equal(result.values.genre, "Glam");
});

test("acepta exactamente los seis géneros permitidos", function () {
    const expected = [
        "Heavy Metal",
        "Thrash Metal",
        "Black Metal",
        "Black/Thrash Metal",
        "Glam",
        "Hard Rock"
    ];

    assert.deepEqual(Array.from(metadata.GENRES), expected);

    for (const genre of expected) {
        const result = metadata.validateMusicMetadata({
            artist: "Banda",
            title: "Canción",
            genre: genre
        });
        assert.deepEqual(result.errors, {});
    }
});

test("rechaza géneros distintos o con formato incorrecto", function () {
    for (const genre of ["Punk", "heavy metal", " Heavy Metal", "Glam ", "Rock"]) {
        const result = metadata.validateMusicMetadata({
            artist: "Banda",
            title: "Canción",
            genre: genre
        });
        assert.equal(result.errors.genre, "Selecciona un género válido.");
    }
});

test("rechaza campos vacíos y textos demasiado largos", function () {
    const result = metadata.validateMusicMetadata({
        artist: "   ",
        title: "x".repeat(201),
        genre: ""
    });

    assert.equal(result.errors.artist, "Ingresa el artista o banda.");
    assert.equal(result.errors.title, "El título no puede superar 200 caracteres.");
    assert.equal(result.errors.genre, "Selecciona un género válido.");
});

test("colapsa espacios y conserva tildes y eñes", function () {
    assert.equal(
        metadata.normalizeMusicText("  canción   española\tde   aquí "),
        "Canción Española De Aquí"
    );
});
