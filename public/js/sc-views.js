/* Single-cell views in the explorer.

   - Cell-type panel: a dot plot of the cell type's marker genes across the reference's cell types.
   - Unknown panel: the same dot plot for the genes linked to the unknown content.
   - Gene panel: one UMAP with a switch, coloured either by the selected cell type's label or by
     the selected gene's expression. Opening a cell type switches it to the cell type; choosing a
     gene (dot plot, table, heatmap, lookup) switches it to the gene. It sits in the gene panel
     because that panel is visible in every view, the unknown content included.

   Data comes from a SingleCell (sc.js); all names go in with textContent. */

import { dotPlot, umapPlot } from "./scplots.js";
import { download } from "./exports.js";

const MAX_DOT_GENES = 16;

// What the UMAP shows; kept here so the cell-type and gene panels can both change it.
const view = { sc: null, fileStem: "", cellType: null, color: null, gene: null, mode: "cell-type", genePanel: null, request: 0, dot: null };

/** Called by the explorer for each cell type it shows. */
export function cellTypeSC(panel, { sc, scError, cellType, markers, color, onGene, fileStem }) {
    const block = panel.querySelector("[data-sc-cell-type]");
    const empty = block.querySelector("[data-sc-empty]");
    const dotFig = block.querySelector("[data-sc-dot-figure]");
    const info = sc && sc.info;
    if (view.cellType !== cellType) view.mode = "cell-type";
    Object.assign(view, { sc, fileStem, cellType, color });
    view.dot = null;

    if (!info || !info.categories.length) {
        dotFig.hidden = true;
        empty.hidden = false;
        empty.querySelector("p").textContent = scError || (info
            ? "No cell-type column of the single-cell file matches the result's cell types. Choose the column under Files, above."
            : "Add the single-cell reference (.h5ad) under Files, above, to see these genes cell by cell: how many cells of each type express them, and where the cells sit in a UMAP.");
        drawUmap();
        return;
    }
    empty.hidden = Boolean(info.umap);
    if (!info.umap) {
        empty.querySelector("p").textContent = "This single-cell file has no UMAP (obsm[\"X_umap\"]). To see one, run sc.pp.neighbors(adata) and sc.tl.umap(adata) in scanpy and save the file again.";
    }

    const genes = markers.filter((g) => sc.geneIndex.has(g)).slice(0, MAX_DOT_GENES);
    dotFig.hidden = !genes.length;
    if (genes.length) {
        view.dot = () => dotPlot(dotFig.querySelector('[data-chart="dotplot"]'), {
            genes, types: info.categories, stats: genes.map((g) => sc.stats(g)), selected: cellType, onGene,
        });
        view.dot();
        const missing = markers.filter((g) => !sc.geneIndex.has(g)).length;
        dotFig.querySelector("figcaption").textContent =
            `${markers.length > genes.length + missing ? `The top ${genes.length} marker genes. ` : ""}` +
            `Expression is ${info.normalised}; colours are relative to each gene's highest cell type.` +
            (missing ? ` ${missing} marker gene${missing > 1 ? "s are" : " is"} not in the single-cell file.` : "");
    }
    drawUmap();
}

/** Called by the explorer when it shows the unknown content (no cell type to colour by):
    a dot plot of the genes linked to it, to see whether any reference cell type expresses them. */
export function unknownSC(panel, { sc, scError, genes = [], onGene, fileStem } = {}) {
    view.cellType = null;
    view.mode = "gene";
    view.dot = null;
    if (fileStem !== undefined) Object.assign(view, { sc, fileStem });
    const block = panel && panel.querySelector("[data-sc-unknown]");
    if (block) {
        const empty = block.querySelector("[data-sc-empty]");
        const dotFig = block.querySelector("[data-sc-dot-figure]");
        const info = sc && sc.info;
        const shown = info && info.categories.length ? genes.filter((g) => sc.geneIndex.has(g)).slice(0, MAX_DOT_GENES) : [];
        dotFig.hidden = !shown.length;
        empty.hidden = Boolean(shown.length);
        if (shown.length) {
            view.dot = () => dotPlot(dotFig.querySelector('[data-chart="dotplot-unknown"]'), {
                genes: shown, types: info.categories, stats: shown.map((g) => sc.stats(g)), selected: null, onGene,
                label: "Dot plot of the genes linked to the unknown content in the single-cell reference",
            });
            view.dot();
            dotFig.querySelector("figcaption").textContent =
                `The top ${shown.length} genes linked to the unknown content that are in the single-cell file. Expression is ${info.normalised}.`;
        } else {
            empty.querySelector("p").textContent = scError || (!info
                ? "Add the single-cell reference (.h5ad) under Files, above, to see how many of its cells express these genes."
                : !info.categories.length
                    ? "No cell-type column of the single-cell file matches the result's cell types. Choose the column under Files, above."
                    : "None of these genes is in the single-cell file.");
        }
    }
    drawUmap();
}

/** Called by the explorer for each gene it shows. auto: chosen by the explorer, not the user. */
export function geneSC(panel, { sc, gene, auto, fileStem }) {
    Object.assign(view, { sc, fileStem, gene, genePanel: panel });
    if (!auto) view.mode = "gene";
    bindSwitch(panel);
    drawUmap();
}

/** Redraw both figures, e.g. after the theme changed. */
export function redrawSC() {
    if (view.dot) view.dot();
    drawUmap();
}

function bindSwitch(panel) {
    const fig = panel.querySelector("[data-sc-umap-figure]");
    if (fig.dataset.bound) return;
    fig.dataset.bound = "1";
    fig.querySelectorAll("[data-umap-mode]").forEach((button) => button.addEventListener("click", () => {
        view.mode = button.dataset.umapMode;
        drawUmap();
    }));
    addCanvasExport(fig, () => `${view.fileStem}_umap_${slugify(view.shown || "cells")}`);
}

async function drawUmap() {
    const panel = view.genePanel;
    if (!panel || !panel.isConnected) return;
    const fig = panel.querySelector("[data-sc-umap-figure]");
    const info = view.sc && view.sc.info;
    if (!info || !info.umap) {
        fig.hidden = true;
        return;
    }
    fig.hidden = false;
    const status = fig.querySelector("[data-sc-umap-status]");
    const plot = fig.querySelector('[data-chart="umap"]');
    const caption = fig.querySelector("figcaption");
    const typeButton = fig.querySelector('[data-umap-mode="cell-type"]');
    const geneButton = fig.querySelector('[data-umap-mode="gene"]');

    const code = view.cellType ? info.categories.indexOf(view.cellType) : -1;
    const hasType = code >= 0;
    const hasGene = Boolean(view.gene) && view.sc.geneIndex.has(view.gene);
    let mode = view.mode;
    if (mode === "gene" && !hasGene && hasType) mode = "cell-type";
    if (mode === "cell-type" && !hasType && hasGene) mode = "gene";

    typeButton.hidden = !view.cellType;
    typeButton.disabled = !hasType;
    typeButton.querySelector("[data-label]").textContent = view.cellType || "";
    typeButton.querySelector(".swatch").style.background = view.color || "var(--ink)";
    typeButton.title = hasType ? `Colour the cells labelled ${view.cellType}` : `No cells are labelled “${view.cellType}” in the single-cell file`;
    geneButton.hidden = !view.gene;
    geneButton.disabled = !hasGene;
    geneButton.querySelector("[data-label]").textContent = view.gene || "";
    geneButton.title = hasGene ? `Colour the cells by ${view.gene} expression` : `${view.gene} is not in the single-cell file`;
    typeButton.setAttribute("aria-pressed", String(mode === "cell-type" && hasType));
    geneButton.setAttribute("aria-pressed", String(mode === "gene" && hasGene));

    const notes = [];
    if (view.cellType && !hasType) notes.push(`No cells are labelled “${view.cellType}” in obs “${info.column}”.`);
    if (view.gene && !hasGene) notes.push(`${view.gene} is not in the single-cell file.`);
    status.hidden = true;
    const request = ++view.request;

    if (!hasType && !hasGene) {
        plot.replaceChildren();
        view.shown = null;
        caption.textContent = notes.join(" ");
        return;
    }
    if (mode === "cell-type") {
        umapPlot(plot, { umap: info.umap, codes: info.codes, categories: info.categories, mode: { highlight: code, label: view.cellType, color: resolveColor(view.color) } });
        view.shown = view.cellType;
        caption.textContent = [`Cell types from obs “${info.column}”.`, ...notes].join(" ");
        return;
    }
    const gene = view.gene;
    let values = view.sc.cache.get(gene);
    if (!values) {
        status.hidden = false;
        status.textContent = `Reading ${gene} from the single-cell file…`;
        try {
            values = await view.sc.gene(gene);
        } catch (err) {
            status.textContent = err.message;
            return;
        }
        if (request !== view.request) return;
        status.hidden = true;
    }
    umapPlot(plot, { umap: info.umap, codes: info.codes, categories: info.categories, mode: { gene, cells: values.cells, values: values.values } });
    view.shown = gene;
    caption.textContent = [`Expression is ${info.normalised}; the brightest 1% of cells share the top colour.`, ...notes].join(" ");
}

function addCanvasExport(figure, name) {
    if (figure.querySelector(".figure-exports")) return;
    const bar = document.createElement("div");
    bar.className = "figure-exports";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link-button";
    b.textContent = "PNG";
    b.title = "Download this figure as PNG";
    b.addEventListener("click", () => {
        const canvas = figure.querySelector("canvas");
        if (canvas) canvas.toBlob((blob) => download(`${name()}.png`, blob), "image/png");
    });
    bar.appendChild(b);
    figure.appendChild(bar);
}

/** Canvas needs a real colour, not var(--series-1). */
function resolveColor(color) {
    const m = /^var\((--[\w-]+)\)$/.exec(color || "");
    if (!m) return color || "#257de0";
    return getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || "#257de0";
}

function slugify(s) {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}
