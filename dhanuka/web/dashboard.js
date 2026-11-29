const notice = document.querySelector("#notice");
const list = document.querySelector("#project-list");
const editor = document.querySelector("#editor");
const title = document.querySelector("#editor-title");
const form = document.querySelector("#project-form");
const controls = document.querySelector("#controls");
const add = document.querySelector("#new-project");
const remove = document.querySelector("#delete-project");
const mediaList = document.querySelector("#media-list");
const contact = document.querySelector("#contact-form");
const fields = ["title", "description", "category", "bedrooms", "bathrooms", "floorArea"];
const types = { plan: "2D plan", render: "3D render", video: "Walkthrough video", pdf: "PDF drawing", model: "3D model" };

let projects = [];
let editing = null;
let active = false;
let media = [];

function announce(message, error = false) {
    notice.textContent = message;
    notice.dataset.error = String(error);
}

async function api(path, options) {
    const response = await fetch(path, options);
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok) throw new Error(data?.error || "Request failed.");
    return data;
}

function drawList() {
    list.replaceChildren();
    if (!projects.length) list.textContent = "No projects yet.";
    for (const project of projects) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "project-entry";
        button.textContent = project.title;
        button.setAttribute("aria-pressed", String(editing?.id === project.id));
        const status = document.createElement("span");
        status.textContent = project.status === "published" ? "Published" : "Draft";
        button.append(status);
        button.addEventListener("click", () => openProject(project));
        list.append(button);
    }
}

function drawMedia() {
    mediaList.replaceChildren();
    for (const item of media) {
        const row = document.createElement("div");
        row.className = "media-row";
        const name = document.createElement(item.src ? "a" : "p");
        name.textContent = item.file?.name ?? item.label;
        if (item.src) {
            name.href = item.src;
            name.target = "_blank";
            name.rel = "noopener";
        }
        const nameLabel = document.createElement("label");
        nameLabel.textContent = "File label";
        const label = document.createElement("input");
        label.required = true;
        label.maxLength = 150;
        label.value = item.label;
        label.addEventListener("input", () => { item.label = label.value; });
        nameLabel.append(label);
        const typeLabel = document.createElement("label");
        typeLabel.textContent = "File type";
        const select = document.createElement("select");
        const choices = item.id || !["plan", "render"].includes(item.type) ? [item.type] : ["plan", "render"];
        for (const type of choices) select.add(new Option(types[type], type));
        select.value = item.type;
        select.addEventListener("change", () => { item.type = select.value; });
        typeLabel.append(select);
        const discard = document.createElement("button");
        discard.type = "button";
        discard.textContent = "Remove file";
        discard.addEventListener("click", () => {
            media = media.filter(file => file !== item);
            drawMedia();
        });
        row.append(name, nameLabel, typeLabel, discard);
        mediaList.append(row);
    }
}

function openProject(project, focus = true) {
    editing = project;
    active = true;
    form.hidden = false;
    document.querySelector("#editor-empty").hidden = true;
    title.textContent = project ? "Edit project" : "New project";
    remove.hidden = !project;
    for (const name of fields) form.elements[name].value = project?.[name] ?? "";
    media = (project?.media ?? []).map(item => ({ ...item }));
    drawList();
    drawMedia();
    if (focus) form.elements.title.focus();
}

function setBusy(busy) {
    controls.disabled = busy;
    add.disabled = busy;
    for (const button of list.querySelectorAll("button")) button.disabled = busy;
}

add.addEventListener("click", () => openProject(null));
document.querySelector("#new-media").addEventListener("change", event => {
    for (const file of event.target.files) {
        const extension = file.name.split(".").pop().toLowerCase();
        const type = ["mp4", "webm"].includes(extension) ? "video"
            : extension === "pdf" ? "pdf" : extension === "glb" ? "model" : "plan";
        media.push({ file, type, label: file.name.replace(/\.[^.]+$/, "").slice(0, 150) });
    }
    event.target.value = "";
    drawMedia();
});

form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!active) return;
    const data = Object.fromEntries(fields.map(name => [name, form.elements[name].value]));
    data.status = event.submitter?.value ?? "draft";
    data.version = editing?.version;
    data.media = media.map(({ id, label, type }) => ({ id, label, type }));
    const payload = new FormData();
    payload.set("project", JSON.stringify(data));
    media.forEach((item, index) => {
        if (item.file) payload.set("media-" + index, item.file);
    });
    setBusy(true);
    announce("Saving project…");
    try {
        const saved = await api(editing ? "/api/projects/" + editing.id : "/api/projects", {
            method: editing ? "PUT" : "POST", body: payload
        });
        projects = [saved, ...projects.filter(project => project.id !== saved.id)];
        openProject(saved, false);
        announce(saved.status === "published" ? "Project published to the portfolio." : "Draft saved.");
    } catch (error) {
        announce(error.message, true);
    } finally {
        setBusy(false);
    }
});

remove.addEventListener("click", async () => {
    if (!editing || !confirm('Permanently delete "' + editing.title + '" and its files?')) return;
    setBusy(true);
    announce("Deleting project…");
    try {
        await api("/api/projects/" + editing.id, { method: "DELETE", headers: { "If-Match": '"' + editing.version + '"' } });
        projects = projects.filter(project => project.id !== editing.id);
        editing = null;
        active = false;
        form.hidden = true;
        title.textContent = "Project editor";
        document.querySelector("#editor-empty").hidden = false;
        drawList();
        announce("Project deleted.");
    } catch (error) {
        announce(error.message, true);
    } finally {
        setBusy(false);
    }
});

contact.addEventListener("submit", async event => {
    event.preventDefault();
    const email = contact.elements.email.value;
    try {
        await api("/api/contact", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
        announce("Portfolio contact updated.");
    } catch (error) {
        announce(error.message, true);
    }
});

api("/api/projects?edit").then(items => {
    projects = items;
    drawList();
    add.disabled = false;
    announce("");
}).catch(error => announce(error.message, true));

api("/api/contact").then(({ email }) => {
    contact.elements.email.value = email;
    for (const control of contact.elements) control.disabled = false;
}).catch(error => announce(error.message, true));
