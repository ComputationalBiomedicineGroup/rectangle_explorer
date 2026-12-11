/* Explorer: connects cell-type fractions, the signature and the bulk expression.
   ES module version of the web app's static/js/explorer.js: the data comes from
   options.explore(view, name) (computed in the browser, see explore.js) instead of the server.

   Markup: a section with
     [data-cell-type="…"] tab buttons, [data-unknown-tab],
     [data-panel="cell-type" | "unknown" | "gene"] panels (see index.html),
     [data-export="…"] buttons for CSV downloads.

   Charts are plain SVG. Colours:
   - heatmap: one blue ramp (--ramp), low values close to the surface, per theme; relative to each
     gene's highest cell type (markers) or on one log CPM scale (genes linked to the unknown content);
   - scatter and bars: series slot 1 (one series, so no legend box; the title names it).
   All text from the data goes in with textContent. */
import { addFigureExports, downloadCSV, slug } from "./exports.js";

const NS = "http://www.w3.org/2000/svg";
const HEATMAP_ROWS = 20;  // marker genes shown before "Show all"
const FEW_UNKNOWN_SAMPLES = 5;
const MANY_DOTS = 600;  // above this many samples, scatter dots are smaller and found by proximity
const MANY_BARS = 120;  // above this many samples, the unknown share is drawn sorted, without sample labels
const ABSOLUTE_MAX = 1000;  // CPM at the dark end of the log scale for the genes linked to the unknown content  // below this many samples with unknown content, say the correlations rest on few samples
// Sequential blue from --ramp in base.css (per theme): low values recede toward the surface.
let RAMP = readRamp();
let redrawHeatmap = null;
document.addEventListener("themechange", () => {
    RAMP = readRamp();
    if (redrawHeatmap) redrawHeatmap();
});

/** options: { fractions: {samples, cell_types, values}, explore(view, name), hasBulk, noBulkMessage, fileStem,
    onCellType(panel, name, result, showGene), onUnknown(panel, result, showGene), onGene(panel, gene, isCurrent, auto) } (the last three optional;
    auto: the explorer chose the gene itself, e.g. the first marker of a cell type) */
export function mountExplorer(root, options) {
    const fractions = options.fractions;
    const data = { cellType: null, unknown: null, gene: null };

    const panels = {
        cellType: root.querySelector('[data-panel="cell-type"]'),
        unknown: root.querySelector('[data-panel="unknown"]'),
        gene: root.querySelector('[data-panel="gene"]'),
    };
    const tabs = [...root.querySelectorAll("[data-cell-type], [data-unknown-tab]")];
    const compareSelect = panels.gene.querySelector("[data-compare]");
    let current = { cellType: null, gene: null };

    // Navigation -----------------------------------------------------------

    tabs.forEach((tab) => tab.addEventListener("click", () => {
        if (tab.hasAttribute("data-unknown-tab")) showUnknown();
        else showCellType(tab.dataset.cellType);
    }));

    const lookup = root.querySelector("[data-gene-lookup]");
    lookup.addEventListener("submit", (e) => {
        e.preventDefault();
        const name = lookup.querySelector("input").value.trim();
        if (name) showGene(name, null);
    });
    compareSelect.addEventListener("change", () => current.gene && showGene(current.gene, compareSelect.value, true));

    function select(tab) {
        tabs.forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
    }

    async function showCellType(name) {
        select(tabs.find((t) => t.dataset.cellType === name));
        current.cellType = name;
        panels.unknown.hidden = true;
        const panel = panels.cellType;
        panel.hidden = false;
        setStatus(panel, "Loading…");
        let result;
        try {
            result = await get({ view: "cell-type", name });
        } catch (err) {
            return setStatus(panel, err.message);
        }
        if (current.cellType !== name) return;
        data.cellType = result;
        setStatus(panel, "");
        text(panel, "[data-title]", name);
        fill(panel, { cell: name });
        const facts = [`${result.marker_count} marker genes in the signature`];
        if (result.bias_factor !== null) facts.push(`mRNA bias factor ${result.bias_factor.toFixed(2)}`);
        if (result.has_bulk) facts.push(`${result.genes_in_bulk} found in the bulk expression`);
        text(panel, "[data-facts]", facts.join(" · "));

        const more = panel.querySelector("[data-heatmap-more]");
        let showAll = false;
        const drawHeatmap = () => {
            heatmap(panel.querySelector('[data-chart="heatmap"]'), {
                types: result.reference_cell_types, genes: result.genes, selected: name,
                label: `Reference expression of ${name} marker genes across cell types`,
            }, (gene) => showGene(gene, name), showAll ? Infinity : HEATMAP_ROWS);
            more.hidden = result.genes.length <= HEATMAP_ROWS;
            more.textContent = showAll ? `Show the top ${HEATMAP_ROWS} only` : `Show all ${result.genes.length} marker genes`;
        };
        more.onclick = () => { showAll = !showAll; drawHeatmap(); };
        drawHeatmap();
        geneTable(panel.querySelector("[data-table]"), result.genes, [
            { label: "Gene", value: (g) => g.gene, gene: true },
            { label: "log2 FC vs. next", value: (g) => fmt(g.log2_fc, 2), num: true, title: "Reference expression in this cell type vs. the next highest (log2 of CPM+1 ratio)" },
            { label: "Next highest", value: (g) => g.runner_up || "–" },
            ...(result.has_bulk ? [{ label: "r with fraction", value: (g) => fmt(g.r, 2), num: true, title: "Pearson correlation across samples between log2(expression+1) in the bulk and this cell type's fraction" }] : []),
        ], (gene) => showGene(gene, name));

        const scoreFigure = panel.querySelector("[data-score]");
        scoreFigure.hidden = !(result.has_bulk && result.score);
        if (!scoreFigure.hidden) {
            const x = fractionsOf(name);
            scatter(scoreFigure.querySelector('[data-chart="score"]'), {
                x, y: result.score, xLabel: `${name} fraction`, yLabel: "Marker score (mean z)",
            });
            text(scoreFigure, "figcaption",
                "Marker score: the mean of the marker genes' bulk expression, each z-scored across samples." +
                (result.score_r === null ? "" : ` Pearson r = ${result.score_r.toFixed(2)}.`));
        }
        if (options.onCellType) options.onCellType(panel, name, result, (gene) => showGene(gene, name));
        const first = result.genes[0];
        if (first) showGene(first.gene, name, true);
    }

    async function showUnknown() {
        select(tabs.find((t) => t.hasAttribute("data-unknown-tab")));
        current.cellType = "Unknown";
        panels.cellType.hidden = true;
        const panel = panels.unknown;
        panel.hidden = false;
        setStatus(panel, "Loading…");
        let result;
        try {
            result = await get({ view: "unknown" });
        } catch (err) {
            return setStatus(panel, err.message);
        }
        if (current.cellType !== "Unknown") return;
        data.unknown = result;
        setStatus(panel, "");

        // How much of each sample is unknown
        const share = fractionsOf("Unknown");
        const withUnknown = share.filter((v) => v > 0.0005).length;
        const top = share.reduce((best, v, i) => (v > share[best] ? i : best), 0);
        text(panel, "[data-facts]", [
            `Mean ${pct(mean(share))} of a sample`,
            `highest ${pct(share[top])} (${fractions.samples[top]})`,
            `${withUnknown} of ${share.length} samples have any`,
        ].join(" · "));
        const shareFigure = panel.querySelector("[data-unknown-share]");
        sampleBars(shareFigure.querySelector('[data-chart="unknown-share"]'), fractions.samples, share, "Unknown content");
        text(shareFigure, "figcaption", withUnknown < FEW_UNKNOWN_SAMPLES
            ? `Only ${withUnknown} sample${withUnknown === 1 ? " has" : "s have"} unknown content, so the genes linked to it below rest on few samples. Check each gene's leftover before reading much into it.`
            : "");

        // Do the reference cell types express the linked genes?
        const refFigure = panel.querySelector("[data-unknown-reference]");
        const withRef = result.genes.filter((g) => g.cpm);
        refFigure.hidden = !withRef.length || !result.reference_cell_types.length;
        if (!refFigure.hidden) {
            const more = refFigure.querySelector("[data-heatmap-more]");
            let showAll = false;
            const draw = () => {
                heatmap(refFigure.querySelector('[data-chart="unknown-heatmap"]'), {
                    types: result.reference_cell_types, genes: withRef, absolute: true,
                    label: "Reference expression of the genes linked to the unknown content",
                }, (gene) => showGene(gene, "Unknown"), showAll ? Infinity : HEATMAP_ROWS);
                more.hidden = withRef.length <= HEATMAP_ROWS;
                more.textContent = showAll ? `Show the top ${HEATMAP_ROWS} only` : `Show all ${withRef.length} genes`;
            };
            more.onclick = () => { showAll = !showAll; draw(); };
            draw();
        }

        geneTable(panel.querySelector("[data-table]"), result.genes, [
            { label: "Gene", value: (g) => g.gene, gene: true },
            { label: "r with reconstruction error", value: (g) => fmt(g.corr_err, 2), num: true, title: "Correlation across samples between the unknown content and the gene's bulk minus reconstructed expression" },
            { label: "r with expression", value: (g) => fmt(g.corr_expr, 2), num: true, title: "Correlation across samples between the unknown content and the gene's bulk expression" },
            ...(result.has_residuals ? [{ label: "Mean leftover", value: (g) => fmtCpm(g.mean_residual), num: true, title: "Mean across samples of the bulk minus the reconstructed expression (bulk units)" }] : []),
            ...(withRef.length ? [{ label: "Highest in reference", value: (g) => highestType(g, result.reference_cell_types), title: "Reference cell type with the highest average expression (pseudo-bulk CPM)" }] : []),
        ], (gene) => showGene(gene, "Unknown"));
        if (options.onUnknown) options.onUnknown(panel, result, (gene) => showGene(gene, "Unknown"));
        if (result.genes[0]) showGene(result.genes[0].gene, "Unknown", true);
    }

    async function showGene(gene, compareWith, auto = false) {
        current.gene = gene;
        const panel = panels.gene;
        panel.hidden = false;
        if (compareWith && fractions.cell_types.includes(compareWith)) compareSelect.value = compareWith;
        setStatus(panel, "Loading…");
        let result;
        try {
            result = await get({ view: "gene", name: gene });
        } catch (err) {
            return setStatus(panel, err.message);
        }
        if (current.gene !== gene) return;
        data.gene = result;
        // A looked-up marker gene is compared with the cell type it marks.
        if (compareWith === null && result.marker_of && result.marker_of.length && !result.marker_of.includes(compareSelect.value)) {
            compareSelect.value = result.marker_of[0];
        }
        const versus = compareSelect.value;
        setStatus(panel, "");
        text(panel, "[data-title]", result.gene);
        fill(panel, { gene: result.gene, cell: versus });
        const facts = [];
        facts.push(result.marker_of && result.marker_of.length ? `Marker of ${result.marker_of.join(", ")}` : "Not a marker gene");
        if (result.unknown_corr && result.unknown_corr.corr_err !== null) facts.push(`r with unknown-content error ${result.unknown_corr.corr_err.toFixed(2)}`);
        text(panel, "[data-facts]", facts.join(" · "));

        const bulkFigure = panel.querySelector("[data-bulk]");
        const bulkMissing = panel.querySelector("[data-bulk-missing]");
        if (result.bulk_log2) {
            bulkFigure.hidden = false;
            bulkMissing.hidden = true;
            const x = fractionsOf(versus);
            scatter(bulkFigure.querySelector('[data-chart="bulk"]'), {
                x, y: result.bulk_log2, raw: result.bulk, xLabel: `${versus} fraction`, yLabel: `${result.gene} log2(expression + 1)`,
            });
            const r = pearson(x, result.bulk_log2);
            text(bulkFigure, "figcaption", r === null ? "" : `Pearson r = ${r.toFixed(2)} across ${x.length} samples.`);
        } else {
            bulkFigure.hidden = true;
            bulkMissing.hidden = false;
            text(bulkMissing, "p", options.hasBulk
                ? `${result.gene} is not in the bulk expression.`
                : options.noBulkMessage);
        }

        // The leftover against the unknown content, when comparing with it (rectanglepy's own data).
        const residualFigure = panel.querySelector("[data-residual]");
        residualFigure.hidden = !(result.residual && versus === "Unknown");
        if (!residualFigure.hidden) {
            const x = fractionsOf("Unknown");
            scatter(residualFigure.querySelector('[data-chart="residual"]'), {
                x, y: result.residual, xLabel: "Unknown content", yLabel: `${result.gene} bulk − reconstructed`, zero: true,
            });
            const r = pearson(x, result.residual);
            text(residualFigure, "figcaption",
                "Leftover in the units of the bulk you deconvolved (bulk minus the bulk reconstructed from the known cell types)." +
                (r === null ? "" : ` Pearson r = ${r.toFixed(2)}.`));
        }

        const refFigure = panel.querySelector("[data-reference]");
        refFigure.hidden = !result.cpm;
        if (result.cpm) {
            bars(refFigure.querySelector('[data-chart="reference"]'), result.reference_cell_types, result.cpm, versus);
            text(refFigure, "figcaption", "Pseudo-bulk counts per million (CPM).");
        }
        if (options.onGene) options.onGene(panel, result.gene, () => current.gene === gene, auto);
    }

    // Data -------------------------------------------------------------------

    async function get(params) {
        await new Promise((resolve) => setTimeout(resolve));  // let "Loading…" paint
        return options.explore(params.view, params.name);
    }

    function fractionsOf(cellType) {
        const i = fractions.cell_types.indexOf(cellType);
        return fractions.values.map((row) => row[i]);
    }

    function pearson(x, y) {
        const pairs = x.map((v, i) => [v, y[i]]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
        if (pairs.length < 3) return null;
        const mean = (k) => pairs.reduce((s, p) => s + p[k], 0) / pairs.length;
        const mx = mean(0), my = mean(1);
        let sxy = 0, sxx = 0, syy = 0;
        pairs.forEach(([a, b]) => { sxy += (a - mx) * (b - my); sxx += (a - mx) ** 2; syy += (b - my) ** 2; });
        return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
    }

    // Tables -----------------------------------------------------------------

    function geneTable(container, rows, columns, onGene) {
        const table = document.createElement("table");
        table.className = "data-table data-table-compact";
        const head = table.createTHead().insertRow();
        columns.forEach((c) => {
            const th = document.createElement("th");
            th.textContent = c.label;
            if (c.num) th.className = "num";
            if (c.title) th.title = c.title;
            head.appendChild(th);
        });
        const body = table.createTBody();
        rows.forEach((row) => {
            const tr = body.insertRow();
            columns.forEach((c) => {
                const td = tr.insertCell();
                if (c.num) td.className = "num";
                if (c.gene) {
                    const button = document.createElement("button");
                    button.type = "button";
                    button.className = "link-button";
                    button.textContent = c.value(row);
                    button.addEventListener("click", () => onGene(row.gene));
                    td.appendChild(button);
                } else {
                    td.textContent = c.value(row);
                }
            });
        });
        container.replaceChildren(table);
        if (!rows.length) container.textContent = "No genes.";
    }

    // Charts -----------------------------------------------------------------

    function el(name, attrs, parent) {
        const n = document.createElementNS(NS, name);
        for (const k in attrs) {
            if ((k === "fill" || k === "stroke") && String(attrs[k]).startsWith("var(")) n.style[k] = attrs[k];
            else n.setAttribute(k, attrs[k]);
        }
        if (parent) parent.appendChild(n);
        return n;
    }

    function frame(container, width, height, label) {
        const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": label });
        const tip = document.createElement("div");
        tip.className = "tooltip";
        tip.setAttribute("role", "presentation");
        container.replaceChildren(svg, tip);
        container.classList.add("figure-plot");
        return { svg, tip };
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
        if (left + 200 > box.width) left = event.clientX - box.left - 210;
        tip.style.left = Math.max(0, left) + "px";
        tip.style.top = Math.max(0, event.clientY - box.top - 50) + "px";
        tip.classList.add("is-visible");
    }

    /** data: { types, genes: [{gene, cpm}], selected (a column to highlight, optional), label,
        absolute (one log scale from 0 to ABSOLUTE_MAX CPM for all genes instead of each gene's highest) } */
    function heatmap(container, data, onGene, limit = Infinity) {
        redrawHeatmap = () => heatmap(container, data, onGene, limit);
        const types = data.types;
        const genes = data.genes.slice(0, limit);
        const own = data.selected ? types.indexOf(data.selected) : -1;
        const W = 520, labelW = 92, top = 92, rowH = 16, GAP = 2;
        const colW = (W - labelW) / types.length;
        const H = top + Math.max(1, genes.length) * rowH + 4;
        const { svg, tip } = frame(container, W, H, data.label);

        // The selected cell type's column sits on a faint band; its label is in the ink colour.
        if (own >= 0) el("rect", { x: labelW + own * colW, y: top - 4, width: colW, height: H - top + 4, fill: "var(--band)", rx: 3 }, svg);
        const axis = el("g", { class: "axis" }, svg);
        types.forEach((t, j) => {
            const x = labelW + j * colW + colW / 2;
            const label = el("text", { x, y: top - 8, transform: `rotate(-45 ${x} ${top - 8})` }, axis);
            label.textContent = truncate(t, 16);
            if (j === own) label.setAttribute("class", "is-selected");
        });

        const cells = el("g", {}, svg);
        genes.forEach((g, i) => {
            const y = top + i * rowH;
            const max = Math.max(...g.cpm.filter(Number.isFinite), 0);
            const name = el("text", { x: labelW - 8, y: y + rowH / 2 + 3.5, "text-anchor": "end", class: "gene-label" }, axis);
            name.textContent = truncate(g.gene, 13);
            name.addEventListener("click", () => onGene(g.gene));
            g.cpm.forEach((v, j) => {
                const rel = max > 0 && Number.isFinite(v) ? v / max : 0;
                const level = data.absolute ? absoluteLevel(v) : rel;
                const cell = el("rect", {
                    x: labelW + j * colW + GAP / 2, y: y + GAP / 2, width: colW - GAP, height: rowH - GAP, rx: 2,
                    fill: rampColor(level), class: "cell",
                }, cells);
                cell.addEventListener("pointermove", (e) => showTip(container, tip, e, g.gene, data.absolute
                    ? [[types[j], `${fmtCpm(v)} CPM`]]
                    : [[types[j], `${fmtCpm(v)} CPM`], ["of the gene's highest", `${Math.round(rel * 100)}%`]]));
                cell.addEventListener("click", () => onGene(g.gene));
            });
        });
        svg.addEventListener("pointerleave", () => tip.classList.remove("is-visible"));

        const legend = container.parentElement.querySelector("[data-ramp-legend]");
        if (legend) legend.style.background = `linear-gradient(90deg, ${RAMP.join(", ")})`;
    }

    function scatter(container, { x, y, raw, xLabel, yLabel, zero = false }) {
        const W = 520, H = 280, m = { top: 10, right: 12, bottom: 40, left: 52 };
        const iw = W - m.left - m.right, ih = H - m.top - m.bottom;
        const { svg, tip } = frame(container, W, H, `${yLabel} against ${xLabel}, one dot per sample`);
        const finite = (a) => a.filter(Number.isFinite);
        const xs = niceScale(0, Math.max(0.01, ...finite(x)));
        const yv = finite(y);
        if (zero) yv.push(0);  // keep the zero line in view: above it the bulk has more than reconstructed
        // Not anchored at zero: dots encode position, not length.
        const pad = (Math.max(...yv) - Math.min(...yv)) * 0.08 || 0.5;
        const ys = niceScale(Math.min(...yv) - pad, Math.max(...yv) + pad);
        const sx = (v) => m.left + ((v - xs.min) / (xs.max - xs.min)) * iw;
        const sy = (v) => m.top + ih - ((v - ys.min) / (ys.max - ys.min)) * ih;

        const axis = el("g", { class: "axis" }, svg);
        ys.ticks.forEach((v) => {
            el("line", { class: v === ys.min || (zero && v === 0) ? "baseline" : "gridline", x1: m.left, x2: W - m.right, y1: sy(v), y2: sy(v) }, axis);
            el("text", { x: m.left - 8, y: sy(v) + 3.5, "text-anchor": "end" }, axis).textContent = fmtTick(v);
        });
        xs.ticks.forEach((v) => {
            el("text", { x: sx(v), y: H - m.bottom + 16, "text-anchor": "middle" }, axis).textContent = Math.round(v * 100) + "%";
        });
        el("text", { x: m.left + iw / 2, y: H - 4, "text-anchor": "middle", class: "axis-title" }, axis).textContent = xLabel;
        el("text", { x: 12, y: m.top + ih / 2, "text-anchor": "middle", class: "axis-title", transform: `rotate(-90 12 ${m.top + ih / 2})` }, axis).textContent = yLabel;

        const dots = el("g", {}, svg);
        const tipRows = (i) => {
            const rows = [[xLabel, (x[i] * 100).toFixed(1) + "%"], [yLabel, fmt(y[i], 2)]];
            if (raw) rows.push(["expression", fmtCpm(raw[i])]);
            return rows;
        };
        if (fractions.samples.length > MANY_DOTS) {
            // Many samples: small translucent dots, and the tooltip for the nearest one.
            const pts = [];
            fractions.samples.forEach((_, i) => {
                if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) return;
                pts.push([sx(x[i]), sy(y[i]), i]);
                el("circle", { cx: sx(x[i]), cy: sy(y[i]), r: 2, fill: "var(--series-1)", class: "dot-many" }, dots);
            });
            const ring = el("circle", { r: 5, fill: "none", stroke: "var(--ink)", "stroke-width": 1.5, visibility: "hidden" }, svg);
            const overlay = el("rect", { x: m.left, y: m.top, width: iw, height: ih, fill: "transparent" }, svg);
            overlay.addEventListener("pointermove", (e) => {
                const p = svg.createSVGPoint();
                p.x = e.clientX; p.y = e.clientY;
                const at = p.matrixTransform(svg.getScreenCTM().inverse());
                let best = null, bestD = 144;  // within 12 units
                for (const pt of pts) {
                    const d = (pt[0] - at.x) ** 2 + (pt[1] - at.y) ** 2;
                    if (d < bestD) { bestD = d; best = pt; }
                }
                if (!best) { ring.setAttribute("visibility", "hidden"); tip.classList.remove("is-visible"); return; }
                ring.setAttribute("cx", best[0]); ring.setAttribute("cy", best[1]); ring.setAttribute("visibility", "visible");
                showTip(container, tip, e, fractions.samples[best[2]], tipRows(best[2]));
            });
            overlay.addEventListener("pointerleave", () => { ring.setAttribute("visibility", "hidden"); tip.classList.remove("is-visible"); });
            return;
        }
        fractions.samples.forEach((sample, i) => {
            if (!Number.isFinite(x[i]) || !Number.isFinite(y[i])) return;
            const g = el("g", { class: "dot" }, dots);
            el("circle", { cx: sx(x[i]), cy: sy(y[i]), r: 4.5, fill: "var(--series-1)", stroke: "var(--bg)", "stroke-width": 2 }, g);
            const hit = el("circle", { cx: sx(x[i]), cy: sy(y[i]), r: 11, fill: "transparent" }, g);
            hit.addEventListener("pointermove", (e) => {
                dots.classList.add("is-hovering");
                g.classList.add("is-active");
                showTip(container, tip, e, sample, tipRows(i));
            });
            hit.addEventListener("pointerleave", () => {
                dots.classList.remove("is-hovering");
                g.classList.remove("is-active");
                tip.classList.remove("is-visible");
            });
        });
    }

    function bars(container, labels, values, highlight) {
        const W = 520, labelW = 130, rowH = 22, barH = 12, valueW = 56;
        const H = labels.length * rowH + 4;
        const { svg, tip } = frame(container, W, H, "Reference expression per cell type");
        const max = Math.max(...values.filter(Number.isFinite), 1e-9);
        const iw = W - labelW - valueW;
        const axis = el("g", { class: "axis" }, svg);
        el("line", { class: "baseline", x1: labelW, x2: labelW, y1: 0, y2: H }, axis);
        labels.forEach((label, i) => {
            const v = Number.isFinite(values[i]) ? values[i] : 0;
            const y = i * rowH + (rowH - barH) / 2;
            const w = Math.max(0, (v / max) * iw);
            const name = el("text", { x: labelW - 8, y: y + barH / 2 + 3.5, "text-anchor": "end" }, axis);
            name.textContent = truncate(label, 20);
            if (label === highlight) name.setAttribute("class", "is-selected");
            if (w > 0) {
                const r = Math.min(4, w, barH / 2);
                el("path", {
                    d: `M${labelW},${y}H${labelW + w - r}Q${labelW + w},${y} ${labelW + w},${y + r}V${y + barH - r}Q${labelW + w},${y + barH} ${labelW + w - r},${y + barH}H${labelW}Z`,
                    fill: "var(--series-1)",
                }, svg);
            }
            el("text", { x: labelW + w + 6, y: y + barH / 2 + 3.5, class: "value" }, axis).textContent = fmtCpm(values[i]);
            const hit = el("rect", { x: 0, y: i * rowH, width: W, height: rowH, fill: "transparent" }, svg);
            hit.addEventListener("pointermove", (e) => showTip(container, tip, e, label, [["CPM", fmtCpm(values[i])]]));
        });
        svg.addEventListener("pointerleave", () => tip.classList.remove("is-visible"));
    }

    /** One column per sample (a share, 0–1), in the order of the fraction chart; with many
        samples, sorted from highest to lowest, without sample labels. */
    function sampleBars(container, samples, values, label) {
        if (samples.length > MANY_BARS) {
            const order = samples.map((_, i) => i).sort((a, b) => (values[b] || 0) - (values[a] || 0));
            samples = order.map((i) => samples[i]);
            values = order.map((i) => values[i]);
        }
        const many = samples.length > MANY_BARS;
        const W = 520, H = many ? 180 : 210, m = { top: 10, right: 0, bottom: many ? 22 : 46, left: 40 };
        const iw = W - m.left - m.right, ih = H - m.top - m.bottom;
        const { svg, tip } = frame(container, W, H, `${label} per sample`);
        const ys = niceScale(0, Math.max(0.01, ...values.filter(Number.isFinite)), 4);
        const sy = (v) => m.top + ih - (v / ys.max) * ih;
        const band = iw / samples.length;
        const barW = many ? band : Math.max(1, Math.min(22, band * 0.6));
        const axis = el("g", { class: "axis" }, svg);
        ys.ticks.forEach((v) => {
            el("line", { class: v === 0 ? "baseline" : "gridline", x1: m.left, x2: W - m.right, y1: sy(v), y2: sy(v) }, axis);
            el("text", { x: m.left - 8, y: sy(v) + 3.5, "text-anchor": "end" }, axis).textContent = pctTick(v, ys.max);
        });
        const every = Math.max(1, Math.ceil((samples.length * 16) / iw));  // rotated labels need ~16 px each
        const bars = el("g", {}, svg);
        samples.forEach((s, i) => {
            const v = Number.isFinite(values[i]) ? values[i] : 0;
            const cx = m.left + band * i + band / 2;
            const h = Math.max(0, sy(0) - sy(v));
            if (h > 0 && many) {
                el("rect", { x: cx - barW / 2, y: sy(v), width: barW + 0.3, height: h, fill: "var(--series-1)" }, bars);
            } else if (h > 0) {
                const r = Math.min(4, h, barW / 2), x0 = cx - barW / 2, y0 = sy(v);
                el("path", { d: `M${x0},${y0 + h}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + barW - r}Q${x0 + barW},${y0} ${x0 + barW},${y0 + r}V${y0 + h}Z`, fill: "var(--series-1)", class: "bar" }, bars);
            }
            if (!many && i % every === 0) {
                const t = el("text", { x: cx, y: H - m.bottom + 14, "text-anchor": "end", transform: `rotate(-35 ${cx} ${H - m.bottom + 14})` }, axis);
                t.textContent = truncate(s, 14);
            }
            if (many) return;
            const hit = el("rect", { x: m.left + band * i, y: m.top, width: band, height: ih, fill: "transparent" }, svg);
            hit.addEventListener("pointermove", (e) => showTip(container, tip, e, s, [[label, pct(values[i])]]));
        });
        if (many) {
            el("text", { x: m.left + iw / 2, y: H - 4, "text-anchor": "middle", class: "axis-title" }, axis).textContent =
                `${samples.length.toLocaleString("en")} samples, highest first`;
            const overlay = el("rect", { x: m.left, y: m.top, width: iw, height: ih, fill: "transparent" }, svg);
            overlay.addEventListener("pointermove", (e) => {
                const box = overlay.getBoundingClientRect();
                const i = Math.max(0, Math.min(samples.length - 1, Math.floor(((e.clientX - box.left) / box.width) * samples.length)));
                showTip(container, tip, e, samples[i], [[label, pct(values[i])], ["rank", `${i + 1} of ${samples.length.toLocaleString("en")}`]]);
            });
        }
        svg.addEventListener("pointerleave", () => tip.classList.remove("is-visible"));
    }

    // Helpers ----------------------------------------------------------------

    /** Position on the ramp for one log scale shared by all genes: 0 CPM → 0, ABSOLUTE_MAX CPM or more → 1. */
    function absoluteLevel(v) {
        return Number.isFinite(v) && v > 0 ? Math.min(1, Math.log10(v + 1) / Math.log10(ABSOLUTE_MAX + 1)) : 0;
    }

    function highestType(g, types) {
        if (!g.cpm) return "–";
        let best = -1;
        g.cpm.forEach((v, j) => { if (Number.isFinite(v) && (best < 0 || v > g.cpm[best])) best = j; });
        return best < 0 ? "–" : `${types[best]} (${fmtCpm(g.cpm[best])})`;
    }

    function mean(values) {
        const ok = values.filter(Number.isFinite);
        return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN;
    }

    function pct(v) {
        if (!Number.isFinite(v)) return "–";
        return v > 0 && v < 0.001 ? "<0.1%" : (v * 100).toFixed(1) + "%";
    }

    function pctTick(v, max) {
        return (v * 100).toFixed(max < 0.05 ? 1 : 0) + "%";
    }

    function rampColor(t) {
        const p = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
        const i = Math.min(RAMP.length - 2, Math.floor(p));
        const a = hex(RAMP[i]), b = hex(RAMP[i + 1]), f = p - i;
        return `rgb(${a.map((c, k) => Math.round(c + (b[k] - c) * f)).join(",")})`;
    }

    function hex(h) {
        return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    }

    function niceScale(min, max, count = 5) {
        if (min === max) max = min + 1;
        const step = niceStep((max - min) / count);
        const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
        const ticks = [];
        for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
        return { min: lo, max: hi, ticks };
    }

    function niceStep(raw) {
        const power = 10 ** Math.floor(Math.log10(raw));
        const n = raw / power;
        return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * power;
    }

    function fmt(v, digits) {
        return v === null || v === undefined || !Number.isFinite(v) ? "–" : v.toFixed(digits);
    }

    function fmtTick(v) {
        return Math.abs(v) >= 10 || Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(1);
    }

    function fmtCpm(v) {
        if (v === null || v === undefined || !Number.isFinite(v)) return "–";
        return v >= 100 ? Math.round(v).toLocaleString("en") : v.toFixed(1);
    }

    function truncate(s, n) {
        return s.length > n ? s.slice(0, n - 1) + "…" : s;
    }

    /** Fill {cell} and {gene} in the [data-fill] titles and descriptions of a panel. */
    function fill(scope, values) {
        scope.querySelectorAll("[data-fill]").forEach((node) => {
            node.dataset.template ??= node.textContent;
            node.textContent = node.dataset.template.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
        });
    }

    function text(scope, selector, value) {
        const node = scope.querySelector(selector);
        if (node) node.textContent = value;
    }

    function setStatus(panel, message) {
        const status = panel.querySelector("[data-status]");
        status.textContent = message;
        status.hidden = !message;
    }

    // Exports ----------------------------------------------------------------

    const stem = options.fileStem;
    const exporters = {
        "cell-type": () => {
            const d = data.cellType;
            if (!d) return;
            downloadCSV(`${stem}_${slug(d.cell_type)}_markers.csv`,
                ["gene", "log2_fc_vs_next", "next_highest", ...(d.has_bulk ? ["r_with_fraction"] : []), ...d.reference_cell_types.map((t) => `cpm_${t}`)],
                d.genes.map((g) => [g.gene, g.log2_fc, g.runner_up, ...(d.has_bulk ? [g.r] : []), ...g.cpm]));
        },
        "unknown": () => {
            const d = data.unknown;
            if (!d) return;
            const types = d.reference_cell_types;
            downloadCSV(`${stem}_unknown_content_genes.csv`,
                ["gene", "r_with_reconstruction_error", "r_with_expression", ...(d.has_residuals ? ["mean_leftover"] : []), ...types.map((t) => `cpm_${t}`)],
                d.genes.map((g) => [g.gene, g.corr_err, g.corr_expr, ...(d.has_residuals ? [g.mean_residual] : []), ...types.map((_, j) => (g.cpm ? g.cpm[j] : null))]));
        },
        "gene": () => {
            const d = data.gene;
            if (!d) return;
            const header = ["sample", ...fractions.cell_types.map((t) => `fraction_${t}`)];
            if (d.bulk) header.push(`${d.gene}_expression`, `${d.gene}_log2_expression_plus_1`);
            if (d.residual) header.push(`${d.gene}_bulk_minus_reconstructed`);
            downloadCSV(`${stem}_${slug(d.gene)}_samples.csv`, header,
                fractions.samples.map((s, i) => [s, ...fractions.values[i], ...(d.bulk ? [d.bulk[i], d.bulk_log2[i]] : []), ...(d.residual ? [d.residual[i]] : [])]));
        },
    };
    root.querySelectorAll("[data-export]").forEach((b) => b.addEventListener("click", () => exporters[b.dataset.export]()));

    const figureName = {
        heatmap: () => `${stem}_${slug(current.cellType)}_reference`,
        score: () => `${stem}_${slug(current.cellType)}_marker_score`,
        bulk: () => `${stem}_${slug(current.gene)}_vs_${slug(compareSelect.value)}`,
        reference: () => `${stem}_${slug(current.gene)}_reference`,
        residual: () => `${stem}_${slug(current.gene)}_leftover_vs_unknown`,
        "unknown-share": () => `${stem}_unknown_content`,
        "unknown-heatmap": () => `${stem}_unknown_genes_reference`,
    };
    Object.entries(figureName).forEach(([chart, name]) => {
        const fig = root.querySelector(`[data-chart="${chart}"]`).closest("figure");
        addFigureExports(fig, name);
    });

    // Start with the first cell type.
    const first = tabs.find((t) => t.dataset.cellType);
    if (first) showCellType(first.dataset.cellType);

    return {
        /** Show a gene (e.g. clicked in the signature overview) and bring its panel into view. */
        showGene: (gene) => {
            showGene(gene, null);
            panels.gene.scrollIntoView({ behavior: "smooth", block: "start" });
        },
    };
}

function readRamp() {
    const value = getComputedStyle(document.documentElement).getPropertyValue("--ramp");
    const colors = value.split(",").map((c) => c.trim()).filter((c) => /^#[0-9a-f]{6}$/i.test(c));
    return colors.length >= 2 ? colors : ["#14123a", "#cce3fd"];
}
