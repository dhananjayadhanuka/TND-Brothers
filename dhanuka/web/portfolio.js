let projects;
const filters = document.querySelector("#filters");
const gallery = document.querySelector("#projects");
const status = document.querySelector("#status");
const viewer = document.querySelector("#viewer");
const viewerMedia = document.querySelector("#viewer-media");
const labels = { plan: "2D plan", render: "3D design", video: "Video", pdf: "PDF drawing", model: "3D model" };

function createMedia(item, preview = false) {
    if (item.type === "pdf" || item.type === "model") {
        const element = document.createElement(preview ? "span" : "a");
        element.textContent = preview ? labels[item.type] : "Open " + item.label + " ↗";
        if (!preview) {
            element.href = item.src;
            element.target = "_blank";
            element.rel = "noopener";
        } else {
            element.className = "file-cover";
        }
        return element;
    }
    const video = item.type === "video";
    const element = document.createElement(video ? "video" : "img");
    element.src = item.src;
    if (video) {
        element.preload = "metadata";
        element.playsInline = true;
        element.controls = !preview;
        if (preview) {
            element.muted = true;
            element.setAttribute("aria-hidden", "true");
        } else {
            element.setAttribute("aria-label", item.label);
        }
    } else {
        element.alt = preview ? "" : item.label;
        element.loading = "lazy";
    }
    return element;
}

function showProject(project, media) {
    document.querySelector("#viewer-title").textContent = project.title;
    document.querySelector("#viewer-description").textContent = project.description;
    const specs = document.querySelector("#viewer-specs");
    specs.replaceChildren();
    const details = [
        ["Category", project.category],
        ["Bedrooms", project.bedrooms],
        ["Bathrooms", project.bathrooms],
        ["Floor area", project.floorArea == null ? null : project.floorArea + " sq ft"]
    ];
    for (const [name, value] of details) {
        if (value == null || value === "") continue;
        const term = document.createElement("dt");
        term.textContent = name;
        const description = document.createElement("dd");
        description.textContent = value;
        specs.append(term, description);
    }
    viewerMedia.replaceChildren();
    for (const item of media) {
        const figure = document.createElement("figure");
        const caption = document.createElement("figcaption");
        caption.textContent = item.label;
        figure.append(createMedia(item), caption);
        viewerMedia.append(figure);
    }
    viewer.showModal();
    viewer.scrollTop = 0;
}

function render(filter) {
    gallery.replaceChildren();
    for (const project of projects) {
        const media = project.media.filter(item => filter === "all" || item.type === filter);
        if (!media.length && filter !== "all") continue;
        const card = document.createElement("button");
        card.type = "button";
        card.className = "card";
        const cover = media.find(item => ["plan", "render"].includes(item.type)) ?? media[0];
        const title = document.createElement("strong");
        title.textContent = project.title;
        const details = document.createElement("span");
        details.textContent = [...new Set(media.map(item => labels[item.type]))].join(" · ") || project.category || "View project details";
        if (cover) card.append(createMedia(cover, true));
        card.append(title, details);
        card.addEventListener("click", () => showProject(project, media));
        gallery.append(card);
    }
    status.hidden = gallery.childElementCount > 0;
    status.textContent = filter === "all"
        ? "No projects have been published yet."
        : "No projects in this category yet.";
}

filters.addEventListener("click", event => {
    const selected = event.target.closest("button");
    if (!selected) return;
    for (const button of filters.querySelectorAll("button")) {
        button.setAttribute("aria-pressed", String(button === selected));
    }
    if (projects) render(selected.dataset.filter);
});

viewer.addEventListener("close", () => viewerMedia.replaceChildren());
async function load(path) {
    const response = await fetch(path);
    if (!response.ok) throw new Error("Request failed.");
    return response.json();
}

load("/api/projects").then(items => {
    projects = items;
    render(filters.querySelector('[aria-pressed="true"]').dataset.filter);
}).catch(() => { status.textContent = "Projects are temporarily unavailable. Please try again."; });

load("/api/contact").then(({ email }) => {
    if (!email) return;
    document.querySelector("#contact-email").href = "mailto:" + email;
    document.querySelector("#contact").hidden = false;
    document.querySelector("#contact-nav").hidden = false;
}).catch(() => {});
