const ownerEmailHash = "5d9e0c359a082fff6e466317d1bf23412422a3ab9bd703152dc6a86d6eac58c8";
const maxUpload = 32 * 1024 * 1024;
const idPattern = "[a-f0-9-]{36}";
const projectRoute = new RegExp("^/api/projects/(" + idPattern + ")$");
const mediaRoute = new RegExp("^/files/(" + idPattern + ")/(" + idPattern + ")$");
const allowedMedia = {
    plan: ["image/jpeg", "image/png", "image/webp"],
    render: ["image/jpeg", "image/png", "image/webp"],
    video: ["video/mp4", "video/webm"],
    pdf: ["application/pdf"],
    model: ["model/gltf-binary"]
};

function json(data, status = 200) {
    return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function problem(message, status) {
    return json({ error: message }, status);
}

async function isOwner(request) {
    const user = request.headers.get("oai-authenticated-user-id");
    const email = request.headers.get("oai-authenticated-user-email");
    if (!user || !email) return false;
    const bytes = new TextEncoder().encode(email.trim().toLowerCase());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("") === ownerEmailHash;
}

function serveAsset(path) {
    const asset = assets[path];
    if (!asset) return new Response("Not found", { status: 404 });
    const body = asset.binary ? Uint8Array.from(atob(asset.body), char => char.charCodeAt(0)) : asset.body;
    return new Response(body, {
        headers: {
            "Content-Type": asset.type,
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        }
    });
}

const projectKey = id => "projects/" + id;
const fileKey = (id, mediaId) => "files/" + id + "/" + mediaId;

async function readProject(bucket, id) {
    const object = await bucket.get(projectKey(id));
    if (!object) return null;
    const data = await object.json();
    return { data, etag: object.etag };
}

async function listProjects(bucket, editable) {
    const projects = [];
    let cursor;
    do {
        const page = await bucket.list({ prefix: "projects/", cursor, limit: 100 });
        const entries = await Promise.all(page.objects.map(object => readProject(bucket, object.key.slice("projects/".length))));
        for (const entry of entries) {
            if (!entry || entry.data.deleted || (!editable && entry.data.status !== "published")) continue;
            if (editable) entry.data.version = entry.etag;
            projects.push(entry.data);
        }
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    return json(projects);
}

function mediaContentType(file, type) {
    if (!file.size) return null;
    if (type === "model" && /[.]glb$/i.test(file.name)) return "model/gltf-binary";
    return Object.hasOwn(allowedMedia, type) && allowedMedia[type].includes(file.type) ? file.type : null;
}

async function hasMediaSignature(file, contentType) {
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const at = (offset, pattern) => pattern.every((byte, index) => bytes[offset + index] === byte);
    switch (contentType) {
        case "image/jpeg": return at(0, [255, 216, 255]);
        case "image/png": return at(0, [137, 80, 78, 71, 13, 10, 26, 10]);
        case "image/webp": return at(0, [82, 73, 70, 70]) && at(8, [87, 69, 66, 80]);
        case "video/mp4": return at(4, [102, 116, 121, 112]);
        case "video/webm": return at(0, [26, 69, 223, 163]);
        case "application/pdf": return at(0, [37, 80, 68, 70, 45]);
        case "model/gltf-binary": return at(0, [103, 108, 84, 70]);
        default: return false;
    }
}

async function clearFiles(bucket, projectId, items) {
    if (!items.length) return;
    try {
        await bucket.delete(items.map(item => fileKey(projectId, item.id)));
    } catch (error) {
        console.error("Portfolio media cleanup failed", error);
    }
}

async function saveProject(request, bucket, id, entry) {
    const length = Number(request.headers.get("content-length"));
    if (!length || length > maxUpload) return problem("Keep each save under 32 MB. Upload larger projects in smaller edits.", 413);
    let form;
    let draft;
    try {
        form = await request.formData();
        draft = JSON.parse(form.get("project"));
    } catch {
        return problem("The project form could not be read.", 400);
    }
    if (!draft || typeof draft.title !== "string" || typeof draft.description !== "string" || !Array.isArray(draft.media)) {
        return problem("Enter a project title and description.", 400);
    }
    if (entry && entry.etag !== draft.version) return problem("This project changed. Reload the dashboard before saving.", 409);
    const title = draft.title.trim();
    const description = draft.description.trim();
    if (!title || title.length > 150 || description.length > 4000 || draft.media.length > 30) {
        return problem("Use a title up to 150 characters, a description up to 4,000 characters and up to 30 media items.", 400);
    }

    const category = typeof draft.category === "string" ? draft.category.trim() : "";
    const { status } = draft;
    const bedrooms = draft.bedrooms === "" ? null : Number(draft.bedrooms);
    const bathrooms = draft.bathrooms === "" ? null : Number(draft.bathrooms);
    const floorArea = draft.floorArea === "" ? null : Number(draft.floorArea);
    const validRooms = count => count === null || (Number.isInteger(count) && count >= 0 && count <= 100);
    if (category.length > 80 || !["draft", "published"].includes(status) || !validRooms(bedrooms) || !validRooms(bathrooms)
        || (floorArea !== null && (!Number.isFinite(floorArea) || floorArea < 0.01 || floorArea > 1000000))) {
        return problem("Check the category, room counts, floor area and publishing status.", 400);
    }

    const previous = new Map((entry?.data.media ?? []).map(item => [item.id, item]));
    const media = [];
    const uploads = [];
    for (const [index, item] of draft.media.entries()) {
        if (typeof item?.label !== "string" || !item.label.trim() || item.label.trim().length > 150) {
            return problem("Give each image or video a label up to 150 characters.", 400);
        }
        const label = item.label.trim();
        if (item.id) {
            const saved = previous.get(item.id);
            if (!saved) return problem("A selected file is no longer part of the project.", 400);
            previous.delete(item.id);
            media.push({ ...saved, label });
            continue;
        }
        const file = form.get("media-" + index);
        const contentType = file instanceof File ? mediaContentType(file, item.type) : null;
        if (!contentType || !(await hasMediaSignature(file, contentType))) {
            return problem("Use JPG, PNG, WebP, MP4, WebM, PDF or GLB files.", 400);
        }
        const mediaId = crypto.randomUUID();
        const record = { id: mediaId, type: item.type, label, src: "/files/" + id + "/" + mediaId };
        media.push(record);
        uploads.push({ record, file, contentType });
    }
    const written = [];
    try {
        for (const { record, file, contentType } of uploads) {
            await bucket.put(fileKey(id, record.id), await file.arrayBuffer(), { httpMetadata: { contentType } });
            written.push(record);
        }
    } catch (error) {
        await clearFiles(bucket, id, written);
        throw error;
    }
    const now = new Date().toISOString();
    const data = { id, title, description, category, bedrooms, bathrooms, floorArea, status, media, createdAt: entry?.data.createdAt ?? now, updatedAt: now };
    const committed = await bucket.put(projectKey(id), JSON.stringify(data), {
        onlyIf: entry ? { etagMatches: entry.etag } : { etagDoesNotMatch: "*" }
    });
    if (!committed) {
        await clearFiles(bucket, id, written);
        return problem("The project changed while saving. Reload and try again.", 409);
    }
    await clearFiles(bucket, id, [...previous.values()]);
    return json({ ...data, version: committed.etag }, entry ? 200 : 201);
}

async function deleteProject(request, bucket, id, entry) {
    if (request.headers.get("if-match") !== '"' + entry.etag + '"') {
        return problem("This project changed. Reload the dashboard before deleting.", 409);
    }
    const removed = await bucket.put(projectKey(id), JSON.stringify({ deleted: true }), {
        onlyIf: { etagMatches: entry.etag }
    });
    if (!removed) return problem("This project changed. Reload the dashboard before deleting.", 409);
    await clearFiles(bucket, id, entry.data.media);
    return new Response(null, { status: 204 });
}

async function serveMedia(request, bucket, id, mediaId) {
    const project = await readProject(bucket, id);
    if (!project?.data.media?.some(item => item.id === mediaId)
        || (project.data.status !== "published" && !(await isOwner(request)))) {
        return new Response("Not found", { status: 404 });
    }
    const key = fileKey(id, mediaId);
    const metadata = await bucket.head(key);
    if (!metadata) return new Response("Not found", { status: 404 });
    const headers = new Headers({
        "Content-Type": metadata.httpMetadata.contentType,
        "Content-Length": String(metadata.size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff"
    });
    if (headers.get("Content-Type") === "model/gltf-binary") headers.set("Content-Disposition", 'attachment; filename="design.glb"');
    if (request.method === "HEAD") return new Response(null, { headers });
    const requestedRange = request.headers.get("Range");
    if (!requestedRange) {
        const object = await bucket.get(key);
        return object ? new Response(object.body, { headers }) : new Response("Not found", { status: 404 });
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(requestedRange);
    if (match?.[1] || match?.[2]) {
        const start = match[1] ? Number(match[1]) : Math.max(0, metadata.size - Number(match[2]));
        const end = match[1] && match[2] ? Math.min(metadata.size - 1, Number(match[2])) : metadata.size - 1;
        if (start <= end) {
            const length = end - start + 1;
            const object = await bucket.get(key, { range: { offset: start, length } });
            if (!object) return new Response("Not found", { status: 404 });
            headers.set("Content-Range", "bytes " + start + "-" + end + "/" + metadata.size);
            headers.set("Content-Length", String(length));
            return new Response(object.body, { status: 206, headers });
        }
    }
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + metadata.size } });
}

async function contactSettings(request, bucket, url) {
    if (request.method === "GET") {
        const stored = await bucket.get("settings/contact");
        return json({ email: stored ? await stored.text() : "" });
    }
    if (request.method !== "PUT") return problem("Method not allowed.", 405);
    if (!(await isOwner(request)) || request.headers.get("origin") !== url.origin) {
        return problem("Dashboard access is limited to the site owner.", 403);
    }
    if (Number(request.headers.get("content-length")) > 1024) return problem("Contact details are too long.", 413);
    const data = await request.json().catch(() => null);
    const email = typeof data?.email === "string" ? data.email.trim() : null;
    if (email === null || email.length > 254 || (email && !/^[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}$/.test(email))) {
        return problem("Enter a valid contact email or leave it blank.", 400);
    }
    await bucket.put("settings/contact", email);
    return json({ email });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const path = url.pathname;
        const method = request.method;
        try {
            if (path === "/dashboard" || path === "/dashboard/" || path === "/dashboard.js") {
                if (!(await isOwner(request))) {
                    if (!request.headers.has("oai-authenticated-user-id") && path !== "/dashboard.js") {
                        return Response.redirect(new URL("/signin-with-chatgpt?return_to=%2Fdashboard", url), 302);
                    }
                    return new Response("Dashboard access is limited to the site owner.", { status: 403 });
                }
                return serveAsset(path === "/dashboard/" ? "/dashboard" : path);
            }
            if (path === "/api/contact") return await contactSettings(request, env.BUCKET, url);
            if (path === "/api/projects" || projectRoute.test(path)) {
                if (method === "GET" && path === "/api/projects") {
                    const editable = url.searchParams.has("edit");
                    if (editable && !(await isOwner(request))) return problem("Dashboard access is limited to the site owner.", 403);
                    return await listProjects(env.BUCKET, editable);
                }
                if (!(await isOwner(request)) || request.headers.get("origin") !== url.origin) {
                    return problem("Dashboard access is limited to the site owner.", 403);
                }
                if (method === "POST" && path === "/api/projects") return await saveProject(request, env.BUCKET, crypto.randomUUID(), null);
                const match = projectRoute.exec(path);
                if (match && (method === "PUT" || method === "DELETE")) {
                    const entry = await readProject(env.BUCKET, match[1]);
                    if (!entry || entry.data.deleted) return problem("Project not found.", 404);
                    return method === "PUT"
                        ? await saveProject(request, env.BUCKET, match[1], entry)
                        : await deleteProject(request, env.BUCKET, match[1], entry);
                }
                return problem("Method not allowed.", 405);
            }
            const media = mediaRoute.exec(path);
            if (media && (method === "GET" || method === "HEAD")) return await serveMedia(request, env.BUCKET, media[1], media[2]);
            return serveAsset(path);
        } catch (error) {
            console.error(error);
            return problem("The portfolio could not complete this request. Try again.", 500);
        }
    }
};
