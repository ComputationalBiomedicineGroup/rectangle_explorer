/* Signature overview: the most specific marker genes of every cell type side by side, against
   the cell types of the reference. Columns are genes, grouped by the cell type they mark (a
   coloured band names the group); rows are the reference's cell types in the same order, so a
   good signature shows bright blocks on the diagonal.

   Two views of the same genes:
     reference    pseudo-bulk CPM from the result file, scaled to each gene's highest cell type
     single cell  a dot plot from the single-cell file (if added): dot size = share of cells
                  expressing the gene, colour = mean expression scaled to the gene's highest

   drawOverview(figure, {result, colors, count, mode, sc, onGene})
     result: the loaded result (result.js); colors: Map cell type → CSS colour;
     count: genes per cell type; mode: "reference" | "sc"; sc: SingleCell (sc.js) or null. */

import { readRamp, rampColor } from "./scplots.js";

const NS = "http://www.w3.org/2000/svg";
const COL_W = 15, ROW_H = 18, LABEL_W = 124, GROUP_H = 22, GENE_H = 64, LEGEND_H = 44;

/** The marker genes to show, grouped by cell type, most specific first: own CPM divided by
    the highest CPM among the other cell types. Returns [{type, genes: [gene]}]. */
export function overviewGenes(result, count) {
    const sig = result.signature;
    if (!sig || !sig.markers || !sig.reference) return [];
    const { rows, columns, values } = sig.reference;
    const index = new Map(rows.map((g, i) => [g, i]));
    const n = columns.length;
    const groups = [];
    for (const type of result.cellTypes) {
        const own = columns.indexOf(type);
        const markers = sig.markers.get(type);
        if (own < 0 || !markers) continue;
        const scored = [...new Set(markers)].filter((g) => index.has(g)).map((gene) => {
            const i = index.get(gene);
            let other = 0;
            for (let j = 0; j < n; j++) if (j !== own) other = Math.max(other, values[i * n + j] || 0);
            return { gene, score: ((values[i * n + own] || 0) + 1) / (other + 1) };
        });
        scored.sort((a, b) => b.score - a.score || (a.gene < b.gene ? -1 : 1));
        if (scored.length) groups.push({ type, genes: scored.slice(0, count).map((s) => s.gene) });
    }
    return groups;
}

export function drawOverview(figure, { result, colors, count, mode, sc, onGene }) {
    const plot = figure.querySelector(".figure-plot");
    const svg = plot.querySelector("svg");
    const tip = plot.querySelector(".tooltip");
    svg.replaceChildren();
    const groups = overviewGenes(result, count);
    const genes = groups.flatMap((g) => g.genes.map((gene) => ({ gene, type: g.type })));
    const ref = result.signature.reference;

    // Rows: the marker groups' cell types first (in the same order as the columns), then any
    // other cell types of the reference or of the single-cell file.
    const useSC = mode === "sc" && sc && sc.info && sc.info.mean;
    const available = useSC ? sc.info.categories : ref.columns;
    const types = [...groups.map((g) => g.type).filter((t) => available.includes(t)), ...available.filter((t) => !groups.some((g) => g.type === t))];

    const W = LABEL_W + Math.max(1, genes.length) * COL_W + 12;
    const top = GROUP_H + GENE_H;
    const H = top + types.length * ROW_H + LEGEND_H;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.style.width = W + "px";
    svg.setAttribute("aria-label", `${useSC ? "Dot plot" : "Heatmap"} of the top ${count} marker genes of each cell type (columns) in the cell types of the ${useSC ? "single-cell" : "pseudo-bulk"} reference (rows)`);
    const ramp = readRamp();
    const axis = el("g", { class: "axis" }, svg);

    // Group bands with the cell type's colour and name
    let x0 = LABEL_W;
    groups.forEach((g) => {
        const w = g.genes.length * COL_W;
        el("rect", { x: x0 + 1, y: 2, width: w - 2, height: 5, rx: 2, fill: colors.get(g.type) || "var(--series-other)" }, svg);
        const label = el("text", { x: x0 + 2, y: GROUP_H - 3, class: "overview-group" }, axis);
        label.textContent = truncate(g.type, Math.max(2, Math.floor(w / 6.3)));
        const title = el("title", {}, label);
        title.textContent = g.type;
        if (x0 > LABEL_W) el("line", { x1: x0, x2: x0, y1: GROUP_H + 4, y2: top + types.length * ROW_H, class: "overview-divider" }, svg);
        x0 += w;
    });

    // Row labels; the row of each group's own cell type is the diagonal block.
    types.forEach((t, i) => {
        el("text", { x: LABEL_W - 8, y: top + i * ROW_H + ROW_H / 2 + 4, "text-anchor": "end" }, axis).textContent = truncate(t, 18);
    });

    const refIndex = new Map(ref.rows.map((g, i) => [g, i]));
    const nRef = ref.columns.length;
    const cells = el("g", {}, svg);
    const rMax = Math.min(COL_W, ROW_H) / 2 - 0.5;
    genes.forEach(({ gene, type }, j) => {
        const x = LABEL_W + j * COL_W;
        const label = el("text", { x: x + COL_W / 2 + 3, y: top - 6, transform: `rotate(-60 ${x + COL_W / 2 + 3} ${top - 6})`, class: "gene-label" }, axis);
        label.textContent = truncate(gene, 10);
        label.addEventListener("click", () => onGene(gene));

        let values;
        if (useSC) {
            const stats = sc.stats(gene);
            const byType = new Map((stats || []).map((s) => [s.type, s]));
            values = types.map((t) => byType.get(t) || null);
        } else {
            const i = refIndex.get(gene);
            values = types.map((t) => {
                const c = ref.columns.indexOf(t);
                return c < 0 || i === undefined ? null : { cpm: ref.values[i * nRef + c] };
            });
        }
        const level = (v) => (useSC ? v.mean : v.cpm);
        const max = Math.max(1e-9, ...values.filter(Boolean).map(level).filter(Number.isFinite));
        values.forEach((v, i) => {
            const cy = top + i * ROW_H;
            if (v && Number.isFinite(level(v))) {
                const rel = level(v) / max;
                if (useSC) {
                    const r = Math.sqrt(v.fraction) * rMax;
                    if (r >= 0.4) el("circle", { cx: x + COL_W / 2, cy: cy + ROW_H / 2, r, fill: rampColor(ramp, rel) }, cells);
                } else {
                    el("rect", { x: x + 1, y: cy + 1, width: COL_W - 2, height: ROW_H - 2, rx: 2, fill: rampColor(ramp, rel) }, cells);
                }
            }
            const hit = el("rect", { x, y: cy, width: COL_W, height: ROW_H, fill: "transparent", class: "cell" }, cells);
            hit.addEventListener("pointermove", (e) => showTip(plot, tip, e, `${gene} · ${types[i]}`, [
                ["marker of", type],
                ...(!v ? [["", "not in this reference"]] : useSC
                    ? [["cells expressing", `${(v.fraction * 100).toFixed(1)}%`], ["mean log expression", v.mean.toFixed(2)]]
                    : [["expression", `${fmtCpm(v.cpm)} CPM`], ["of the gene's highest", `${Math.round((v.cpm / max) * 100)}%`]]),
            ]));
            hit.addEventListener("click", () => onGene(gene));
        });
    });
    svg.addEventListener("pointerleave", () => tip.classList.remove("is-visible"));

    // Legend
    const ly = H - LEGEND_H + 26;
    const legend = el("g", { class: "axis" }, svg);
    let gx = LABEL_W;
    if (useSC) {
        el("text", { x: gx, y: ly - 14 }, legend).textContent = "cells expressing";
        [0.25, 0.5, 1].forEach((f, k) => {
            const cx = gx + 8 + k * 46;
            el("circle", { cx, cy: ly, r: Math.sqrt(f) * rMax, fill: "var(--muted)" }, legend);
            el("text", { x: cx + rMax + 3, y: ly + 3.5 }, legend).textContent = `${f * 100}%`;
        });
        gx += 170;
    }
    el("text", { x: gx, y: ly - 14 }, legend).textContent = useSC ? "mean expression" : "expression";
    const id = `overview-ramp-${Math.random().toString(36).slice(2, 8)}`;
    const grad = el("linearGradient", { id }, el("defs", {}, svg));
    ramp.forEach((c, i) => el("stop", { offset: `${(i / (ramp.length - 1)) * 100}%`, "stop-color": c }, grad));
    el("text", { x: gx, y: ly + 3.5 }, legend).textContent = "low";
    el("rect", { x: gx + 24, y: ly - 5, width: 90, height: 10, rx: 2, fill: `url(#${id})` }, svg);
    el("text", { x: gx + 120, y: ly + 3.5 }, legend).textContent = "high (per gene)";

    return { genes: genes.length, types: types.length, mode: useSC ? "sc" : "reference", groups };
}

function fmtCpm(v) {
    if (!Number.isFinite(v)) return "–";
    return v >= 100 ? Math.round(v).toLocaleString("en") : v.toFixed(1);
}

function truncate(s, n) {
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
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
