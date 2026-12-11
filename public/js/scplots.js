/* Single-cell figures: a dot plot (SVG) and a UMAP (canvas, for up to hundreds of thousands of cells).

   Dot plot: genes × reference cell types; dot area = share of cells expressing the gene, colour =
   mean expression relative to the gene's highest cell type (the blue ramp, as in the heatmap).
   UMAP: either one cell type highlighted against all other cells, or every cell coloured by a
   gene's expression (cells without it in the background colour, highest values drawn on top).
   Colours are read from the theme's CSS variables at draw time. */

const NS = "http://www.w3.org/2000/svg";
// Expressing cells start part-way up the ramp, so even low expression stands out from the grey.
const LOW = 0.35;

export function dotPlot(container, { genes, types, stats, selected, onGene, label = "Dot plot of marker genes in the single-cell reference" }) {
    const W = 520, labelW = 112, top = 70, rowH = 20, legendH = 46;
    const colW = Math.min(26, (W - labelW - 8) / Math.max(1, genes.length));
    const H = top + types.length * rowH + legendH;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label });
    const tip = document.createElement("div");
    tip.className = "tooltip";
    container.replaceChildren(svg, tip);
    container.classList.add("figure-plot");
    const ramp = readRamp();
    const rMax = Math.min(colW, rowH) / 2 - 1;

    const own = types.indexOf(selected);
    if (own >= 0) el("rect", { x: 4, y: top + own * rowH, width: W - 8, height: rowH, rx: 3, fill: "var(--band)" }, svg);
    const axis = el("g", { class: "axis" }, svg);
    types.forEach((t, i) => {
        const label = el("text", { x: labelW - 8, y: top + i * rowH + rowH / 2 + 3.5, "text-anchor": "end" }, axis);
        label.textContent = truncate(t, 17);
        if (i === own) label.setAttribute("class", "is-selected");
    });
    genes.forEach((gene, j) => {
        const x = labelW + j * colW + colW / 2;
        const label = el("text", { x, y: top - 8, transform: `rotate(-50 ${x} ${top - 8})`, class: "gene-label" }, axis);
        label.textContent = truncate(gene, 11);
        label.addEventListener("click", () => onGene(gene));

        const column = stats[j];
        const max = Math.max(...column.map((s) => s.mean), 1e-9);
        column.forEach((s, i) => {
            const cy = top + i * rowH + rowH / 2;
            const r = Math.sqrt(s.fraction) * rMax;
            if (r >= 0.4) el("circle", { cx: x, cy, r, fill: rampColor(ramp, s.mean / max) }, svg);
            const hit = el("rect", { x: x - colW / 2, y: cy - rowH / 2, width: colW, height: rowH, fill: "transparent", class: "cell" }, svg);
            hit.addEventListener("pointermove", (e) => showTip(container, tip, e, `${gene} · ${s.type}`, [
                ["cells expressing", `${(s.fraction * 100).toFixed(1)}%`],
                ["mean log expression", s.mean.toFixed(2)],
            ]));
            hit.addEventListener("click", () => onGene(gene));
        });
    });
    svg.addEventListener("pointerleave", () => tip.classList.remove("is-visible"));

    // Legend: dot sizes and colour ramp
    const ly = H - legendH + 22;
    const legend = el("g", { class: "axis" }, svg);
    el("text", { x: labelW, y: ly - 14 }, legend).textContent = "cells expressing";
    [0.25, 0.5, 1].forEach((f, k) => {
        const cx = labelW + 8 + k * 46;
        el("circle", { cx, cy: ly, r: Math.sqrt(f) * rMax, fill: "var(--muted)" }, legend);
        el("text", { x: cx + rMax + 3, y: ly + 3.5 }, legend).textContent = `${f * 100}%`;
    });
    const gx = labelW + 170;
    el("text", { x: gx, y: ly - 14 }, legend).textContent = "mean expression";
    const defs = el("defs", {}, svg);
    const id = `dot-ramp-${Math.random().toString(36).slice(2, 8)}`;
    const grad = el("linearGradient", { id }, defs);
    ramp.forEach((c, i) => el("stop", { offset: `${(i / (ramp.length - 1)) * 100}%`, "stop-color": c }, grad));
    el("text", { x: gx, y: ly + 3.5 }, legend).textContent = "low";
    el("rect", { x: gx + 24, y: ly - 5, width: 90, height: 10, rx: 2, fill: `url(#${id})` }, svg);
    el("text", { x: gx + 120, y: ly + 3.5 }, legend).textContent = "high (per gene)";
}

/** UMAP on a canvas. mode: {highlight: codeIndex, label, color} or {gene, cells, values}. */
export function umapPlot(container, { umap, codes, categories, mode }) {
    const n = umap.length / 2;
    const css = getComputedStyle(document.documentElement);
    const v = (name) => css.getPropertyValue(name).trim();
    const W = 520, H = 400, pad = 14, legendH = 28;
    const dpr = Math.max(2, window.devicePixelRatio || 1);
    let canvas = container.querySelector("canvas");
    if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.setAttribute("role", "img");
        container.replaceChildren(canvas);
        container.classList.add("figure-plot", "umap-plot");
    }
    canvas.width = W * dpr;
    canvas.height = (H + legendH) * dpr;
    canvas.style.aspectRatio = `${W} / ${H + legendH}`;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = v("--bg");
    ctx.fillRect(0, 0, W, H + legendH);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
        const x = umap[2 * i], y = umap[2 * i + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const s = Math.min((W - 2 * pad) / (maxX - minX || 1), (H - 2 * pad) / (maxY - minY || 1));
    const ox = (W - (maxX - minX) * s) / 2, oy = (H - (maxY - minY) * s) / 2;
    const px = (i) => ox + (umap[2 * i] - minX) * s;
    const py = (i) => H - (oy + (umap[2 * i + 1] - minY) * s);  // y up
    const r = n > 50_000 ? 0.7 : n > 10_000 ? 1.1 : 1.6;
    const dot = (i) => { ctx.beginPath(); ctx.arc(px(i), py(i), r, 0, 2 * Math.PI); ctx.fill(); };

    const background = v("--line-strong");
    ctx.fillStyle = background;
    if (mode.highlight !== undefined) {
        for (let i = 0; i < n; i++) if (codes[i] !== mode.highlight) dot(i);
        ctx.fillStyle = mode.color;
        let count = 0;
        for (let i = 0; i < n; i++) if (codes[i] === mode.highlight) { dot(i); count++; }
        legend(ctx, H, [[mode.color, `${mode.label} (${count.toLocaleString("en")} cells)`], [background, "other cells"]], v);
        canvas.setAttribute("aria-label", `UMAP of the single-cell reference with ${mode.label} highlighted`);
    } else {
        const values = new Float32Array(n);
        mode.cells.forEach((c, k) => { values[c] = mode.values[k]; });
        for (let i = 0; i < n; i++) if (!(values[i] > 0)) dot(i);
        const sorted = Array.from(mode.values).sort((a, b) => a - b);
        const cap = sorted.length ? sorted[Math.floor(0.99 * (sorted.length - 1))] || sorted[sorted.length - 1] : 1;
        const ramp = readRamp();
        const order = Array.from(mode.cells).sort((a, b) => values[a] - values[b]);
        for (const i of order) {
            ctx.fillStyle = rampColor(ramp, LOW + (1 - LOW) * Math.min(1, values[i] / cap));
            dot(i);
        }
        const share = ((mode.cells.length / n) * 100).toFixed(1);
        legend(ctx, H, [[background, "not detected"]], v, { ramp, label: `${mode.gene} expression (${share}% of cells)` });
        canvas.setAttribute("aria-label", `UMAP of the single-cell reference coloured by ${mode.gene} expression`);
    }
}

function legend(ctx, top, items, v, rampLegend) {
    ctx.font = `12px ${v("--font-sans") || "sans-serif"}`;
    ctx.textBaseline = "middle";
    let x = 14;
    const y = top + 14;
    if (rampLegend) {
        const g = ctx.createLinearGradient(x, 0, x + 70, 0);
        for (let k = 0; k <= 10; k++) g.addColorStop(k / 10, rampColor(rampLegend.ramp, LOW + ((1 - LOW) * k) / 10));
        ctx.fillStyle = g;
        ctx.fillRect(x, y - 4, 70, 8);
        ctx.fillStyle = v("--text");
        ctx.fillText(rampLegend.label, x + 78, y);
        x += 78 + ctx.measureText(rampLegend.label).width + 18;
    }
    for (const [color, label] of items) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x + 4, y, 4, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillStyle = v("--text");
        ctx.fillText(label, x + 13, y);
        x += 13 + ctx.measureText(label).width + 18;
    }
}

// Helpers ----------------------------------------------------------------------------------

export function readRamp() {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--ramp");
    const colors = value.split(",").map((c) => c.trim()).filter((c) => /^#[0-9a-f]{6}$/i.test(c));
    return colors.length >= 2 ? colors : ["#14123a", "#cce3fd"];
}

export function rampColor(ramp, t) {
    const p = Math.min(1, Math.max(0, t)) * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(p));
    const a = hex(ramp[i]), b = hex(ramp[i + 1]), f = p - i;
    return `rgb(${a.map((c, k) => Math.round(c + (b[k] - c) * f)).join(",")})`;
}

function hex(h) {
    return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function el(name, attrs, parent) {
    const n = document.createElementNS(NS, name);
    for (const k in attrs) {
        if ((k === "fill" || k === "stroke") && String(attrs[k]).startsWith("var(")) n.style[k] = attrs[k];
        else n.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(n);
    return n;
}

function showTip(container, tip, event, title, rows) {
    tip.replaceChildren();
    const head = document.createElement("div");
    head.className = "tooltip-sample";
    head.textContent = title;
    tip.appendChild(head);
    rows.forEach(([label, value]) => {
        const row = document.createElement("div");
        row.className = "tooltip-row";
        row.appendChild(document.createTextNode(label));
        const strong = document.createElement("strong");
        strong.textContent = value;
        row.appendChild(strong);
        tip.appendChild(row);
    });
    const box = container.getBoundingClientRect();
    let left = event.clientX - box.left + 14;
    if (left + 220 > box.width) left = event.clientX - box.left - 230;
    tip.style.left = Math.max(0, left) + "px";
    tip.style.top = Math.max(0, event.clientY - box.top - 50) + "px";
    tip.classList.add("is-visible");
}

function truncate(s, n) {
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
