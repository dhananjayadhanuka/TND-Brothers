import { mkdir, readFile, writeFile } from "node:fs/promises";

const files = {
    "/": ["index.html", "text/html"],
    "/dashboard": ["dashboard.html", "text/html"],
    "/portfolio.css": ["portfolio.css", "text/css"],
    "/dashboard.css": ["dashboard.css", "text/css"],
    "/portfolio.js": ["portfolio.js", "text/javascript"],
    "/dashboard.js": ["dashboard.js", "text/javascript"],
    "/media/concept.jpg": ["media/concept.jpg", "image/jpeg"]
};
const assets = {};
for (const [path, [file, mime]] of Object.entries(files)) {
    const binary = mime.startsWith("image/");
    const body = await readFile(new URL("./web/" + file, import.meta.url), binary ? "base64" : "utf8");
    assets[path] = { body, type: binary ? mime : mime + "; charset=utf-8", binary };
}
const worker = await readFile(new URL("./worker/index.mjs", import.meta.url), "utf8");
await mkdir(new URL("./dist/server/", import.meta.url), { recursive: true });
await writeFile(new URL("./dist/server/index.js", import.meta.url), "const assets = " + JSON.stringify(assets) + ";\n" + worker);
