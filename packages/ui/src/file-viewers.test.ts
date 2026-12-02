import { describe, expect, it } from "vitest";

import { imageUrl, opensInFiles, readsAsText, siteUrl } from "./file-viewers.ts";
import { rawUrl, viewerOf } from "./session-files.ts";

describe("viewerOf", () => {
    const cases: Array<[string, string]> = [
        ["egm/a.md", "markdown"],
        ["egm/a.markdown", "markdown"],
        ["artifacts/shot.PNG", "image"],
        ["artifacts/a.jpg", "image"],
        ["artifacts/a.jpeg", "image"],
        ["artifacts/a.gif", "image"],
        ["artifacts/a.webp", "image"],
        ["artifacts/a.svg", "image"],
        ["artifacts/a.avif", "image"],
        ["artifacts/demo/index.html", "page"],
        ["artifacts/demo/index.htm", "page"],
        ["artifacts/tone.mp3", "audio"],
        ["artifacts/tone.wav", "audio"],
        ["artifacts/tone.ogg", "audio"],
        ["artifacts/tone.m4a", "audio"],
        ["artifacts/tone.flac", "audio"],
        ["artifacts/clip.mp4", "video"],
        ["artifacts/clip.webm", "video"],
        ["artifacts/clip.mov", "video"],
        ["artifacts/note.pdf", "pdf"],
        ["artifacts/mesh.glb", "model"],
        ["artifacts/mesh.gltf", "model"],
        ["artifacts/mesh.obj", "model"],
        ["artifacts/mesh.fbx", "model"],
        ["artifacts/pack.zip", "binary"],
        ["artifacts/art.psd", "binary"],
        ["artifacts/scene.blend", "binary"],
        ["artifacts/font.ttf", "binary"],
        ["artifacts/mod.wasm", "binary"],
        ["artifacts/run.log", "text"],
        ["session.yaml", "text"],
        ["artifacts/app.js", "text"],
        ["artifacts/app.css", "text"],
    ];

    it("picks a viewer for every extension the Files view knows", () => {
        for (const [path, viewer] of cases) {
            expect([path, viewerOf(path)]).toEqual([path, viewer]);
        }
    });

    it("builds the site URL and still downloads a raw image by query", () => {
        const token = "0123456789abcdef0123456789abcdef";
        expect(siteUrl("s1-a", "artifacts/a b.html", token)).toBe(
            `/sessions/s1-a/files/site/${token}/artifacts/a%20b.html`,
        );
        expect(rawUrl("s1-a", "artifacts/a b.png")).toBe(
            "/sessions/s1-a/files/raw?path=artifacts%2Fa%20b.png",
        );
        expect(imageUrl("s1-a", "artifacts/a.svg", token)).toBe(
            `/sessions/s1-a/files/site/${token}/artifacts/a.svg`,
        );
        expect(imageUrl("s1-a", "artifacts/a.png", token)).toBe(
            "/sessions/s1-a/files/raw?path=artifacts%2Fa.png",
        );
        expect(readsAsText("page", false)).toBe(false);
        expect(readsAsText("page", true)).toBe(true);
        expect(readsAsText("binary", false)).toBe(false);
        expect(readsAsText("markdown", false)).toBe(true);
        expect(opensInFiles("audio")).toBe(true);
        expect(opensInFiles("image")).toBe(false);
    });
});
