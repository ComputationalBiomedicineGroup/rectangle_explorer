/* Exports: CSV tables and figures as SVG or PNG, all made in the browser.

   Figures are drawn with CSS (classes and theme variables), which a standalone file doesn't
   have. The SVG export therefore copies each element's computed style into the file, adds
   the page background and turns the HTML legend (.legend / ramp legend) into SVG, so the
   file looks like the figure on screen, in the current theme. */

const NS = "http://www.w3.org/2000/svg";
const STYLE_PROPS = [
    "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "opacity",
    "font-family", "font-size", "font-weight", "font-style", "text-anchor", "letter-spacing", "visibility", "display",
];

export function download(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** CSV with a header row; numbers are written in full precision, missing values empty. */
export function csv(header, rows) {
    const cell = (v) => {
        if (v === null || v === undefined || (typeof v === "number" && !Number.isFinite(v))) return "";
        const s = String(v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const text = [header, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
    return new Blob([text], { type: "text/csv;charset=utf-8" });
}

export function downloadCSV(filename, header, rows) {
    download(filename, csv(header, rows));
}

/** Standalone SVG text of a figure (the first <svg> inside it). */
export function figureSVG(figure) {
    const svg = figure.querySelector("svg");
    const [, , vw, vh] = svg.getAttribute("viewBox").split(/\s+/).map(Number);
    const clone = svg.cloneNode(true);
    inlineStyles(svg, clone);
    clone.removeAttribute("class");
    clone.querySelectorAll(".is-hovering, .is-active").forEach((n) => n.classList.remove("is-hovering", "is-active"));

    const page = getComputedStyle(document.documentElement);
    const font = page.getPropertyValue("--font-sans").trim() || "sans-serif";
    const legendHeight = appendLegend(figure, clone, vw, vh, font);
    const height = vh + legendHeight;
    const pad = 16;

    const out = document.createElementNS(NS, "svg");
    out.setAttribute("xmlns", NS);
    out.setAttribute("viewBox", `${-pad} ${-pad} ${vw + 2 * pad} ${height + 2 * pad}`);
    out.setAttribute("width", vw + 2 * pad);
    out.setAttribute("height", height + 2 * pad);
    const bg = document.createElementNS(NS, "rect");
    Object.entries({ x: -pad, y: -pad, width: vw + 2 * pad, height: height + 2 * pad, fill: page.getPropertyValue("--bg").trim() || "#fff" })
        .forEach(([k, v]) => bg.setAttribute(k, v));
    out.appendChild(bg);
    while (clone.firstChild) out.appendChild(clone.firstChild);
    return new XMLSerializer().serializeToString(out);
}

export function downloadSVG(figure, filename) {
    download(filename, new Blob([figureSVG(figure)], { type: "image/svg+xml" }));
}

/** PNG at twice the figure's size (fonts fall back to the system's if IBM Plex isn't installed). */
export async function downloadPNG(figure, filename, scale = 2) {
    const text = figureSVG(figure);
    const doc = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
    const width = +doc.getAttribute("width"), height = +doc.getAttribute("height");
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    try {
        const img = new Image();
        img.decoding = "sync";
        await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const ctx = canvas.getContext("2d");
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, width, height);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        download(filename, blob);
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** Add "SVG" and "PNG" buttons to a figure; name() gives the file name without extension. */
export function addFigureExports(figure, name) {
    if (figure.querySelector(".figure-exports")) return;
    const bar = document.createElement("div");
    bar.className = "figure-exports";
    [["SVG", () => downloadSVG(figure, `${name()}.svg`)], ["PNG", () => downloadPNG(figure, `${name()}.png`)]].forEach(([label, action]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "link-button";
        b.textContent = label;
        b.title = `Download this figure as ${label}`;
        b.addEventListener("click", action);
        bar.appendChild(b);
    });
    figure.appendChild(bar);
}

export function slug(text) {
    return String(text).normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "figure";
}

// Helpers ---------------------------------------------------------------------------------

function inlineStyles(source, target) {
    const s = source.querySelectorAll("*"), t = target.querySelectorAll("*");
    [source, ...s].forEach((node, i) => {
        const copy = i === 0 ? target : t[i - 1];
        const style = getComputedStyle(node);
        const decl = STYLE_PROPS.map((p) => `${p}:${style.getPropertyValue(p)}`).join(";");
        copy.setAttribute("style", decl);
        copy.removeAttribute("class");
    });
}

/** SVG version of the figure's HTML legend, below the plot. Returns the height added. */
function appendLegend(figure, svg, width, top, font) {
    const page = getComputedStyle(document.documentElement);
    const ink = page.getPropertyValue("--muted").trim();
    const g = document.createElementNS(NS, "g");
    const el = (name, attrs, parent = g) => {
        const n = document.createElementNS(NS, name);
        Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
        parent.appendChild(n);
        return n;
    };
    let height = 0;

    const items = [...figure.querySelectorAll(".legend li")];
    if (items.length) {
        let x = 0, y = top + 24;
        items.forEach((li) => {
            const label = li.textContent.trim();
            const w = 14 + label.length * 6.4 + 16;
            if (x + w > width && x > 0) { x = 0; y += 18; }
            const swatch = li.querySelector(".swatch");
            const unknown = swatch && swatch.classList.contains("swatch-unknown");
            const fill = unknown ? (svg.querySelector("pattern") ? `url(#${svg.querySelector("pattern").id})` : page.getPropertyValue("--series-unknown"))
                : getComputedStyle(swatch).backgroundColor;
            el("rect", { x, y: y - 8, width: 9, height: 9, rx: 1, fill });
            el("text", { x: x + 14, y, "font-family": font, "font-size": 11, fill: ink }).textContent = label;
            x += w;
        });
        height = y - top + 8;
    }

    const ramp = figure.querySelector("[data-ramp-legend]");
    if (ramp) {
        const colors = page.getPropertyValue("--ramp").split(",").map((c) => c.trim()).filter(Boolean);
        const defs = el("defs", {});
        const grad = el("linearGradient", { id: "ramp-legend" }, defs);
        colors.forEach((c, i) => el("stop", { offset: `${(i / (colors.length - 1)) * 100}%`, "stop-color": c }, grad));
        const y = top + 20;
        el("text", { x: 0, y: y + 8, "font-family": font, "font-size": 11, fill: ink }).textContent = "low";
        el("rect", { x: 30, y, width: 120, height: 10, rx: 2, fill: "url(#ramp-legend)" });
        el("text", { x: 158, y: y + 8, "font-family": font, "font-size": 11, fill: ink }).textContent = "high";
        height = Math.max(height, 34);
    }
    if (height) svg.appendChild(g);
    return height;
}
