/* Single-cell views in the explorer: for a cell type, a UMAP with its cells highlighted and a
   dot plot of its marker genes across the reference's cell types; for a gene, a UMAP coloured
   by its expression. Data comes from a SingleCell (sc.js); all names go in with textContent. */

import { dotPlot, umapPlot } from "./scplots.js";
import { download } from "./exports.js";

const MAX_DOT_GENES = 16;

/** Called by the explorer for each cell type it shows. */
export function cellTypeSC(panel, { sc, scError, cellType, markers, color, onGene, fileStem }) {
    const block = panel.querySelector("[data-sc-cell-type]");
    const empty = block.querySelector("[data-sc-empty]");
    const umapFig = block.querySelector("[data-sc-umap-figure]");
    const dotFig = block.querySelector("[data-sc-dot-figure]");
    const info = sc && sc.info;
    if (!info || !info.categories.length) {
        umapFig.hidden = dotFig.hidden = true;
        empty.hidden = false;
        empty.querySelector("p").textContent = scError || (info
            ? "No cell-type column of the single-cell file matches the result's cell types. Choose the column under Files, above."
            : "Add the single-cell reference (.h5ad) under Files, above, to see these genes in single cells: where the cells sit in a UMAP and how many of them express each marker.");
        return;
    }
    const code = info.categories.indexOf(cellType);
    empty.hidden = Boolean(info.umap);
    if (!info.umap) {
        empty.querySelector("p").textContent = "This single-cell file has no UMAP (obsm[\"X_umap\"]). To see one, run sc.pp.neighbors(adata) and sc.tl.umap(adata) in scanpy and save the file again.";
    }

    umapFig.hidden = !info.umap;
    if (info.umap) {
        const plot = umapFig.querySelector('[data-chart="umap-type"]');
        if (code >= 0) {
            umapPlot(plot, { umap: info.umap, codes: info.codes, categories: info.categories, mode: { highlight: code, label: cellType, color: resolveColor(color) } });
            umapFig.querySelector("figcaption").textContent = `Each dot is a cell of the single-cell reference; the cells labelled ${cellType} are coloured (cell types from obs “${info.column}”).`;
        } else {
            plot.replaceChildren();
            umapFig.querySelector("figcaption").textContent = `No cells are labelled “${cellType}” in obs “${info.column}”.`;
        }
        addCanvasExport(umapFig, () => `${fileStem}_umap_${slugify(cellType)}`);
    }

    const genes = markers.filter((g) => sc.geneIndex.has(g)).slice(0, MAX_DOT_GENES);
    dotFig.hidden = !genes.length;
    if (genes.length) {
        dotPlot(dotFig.querySelector('[data-chart="dotplot"]'), {
            genes, types: info.categories, stats: genes.map((g) => sc.stats(g)), selected: cellType, onGene,
        });
        const missing = markers.filter((g) => !sc.geneIndex.has(g)).length;
        dotFig.querySelector("figcaption").textContent =
            `Marker genes of ${cellType}${markers.length > genes.length + missing ? ` (top ${genes.length})` : ""} in the single cells: ` +
            `dot size is the share of cells with any expression, colour the mean ${info.normalised} expression relative to the gene's highest cell type.` +
            (missing ? ` ${missing} marker gene${missing > 1 ? "s are" : " is"} not in the file.` : "");
    }
}

/** Called by the explorer for each gene it shows. */
export async function geneSC(panel, { sc, gene, isCurrent, fileStem }) {
    const fig = panel.querySelector("[data-sc-gene-figure]");
    const status = panel.querySelector("[data-sc-gene-status]");
    const info = sc && sc.info;
    status.hidden = true;
    if (!info || !info.umap) {
        fig.hidden = true;
        return;
    }
    if (!sc.geneIndex.has(gene)) {
        fig.hidden = true;
        status.hidden = false;
        status.textContent = `${gene} is not in the single-cell file.`;
        return;
    }
    let values = sc.cache.get(gene);
    if (!values) {
        status.hidden = false;
        status.textContent = `Reading ${gene} from the single-cell file…`;
        try {
            values = await sc.gene(gene);
        } catch (err) {
            status.textContent = err.message;
            return;
        }
        if (!isCurrent()) return;
        status.hidden = true;
    }
    fig.hidden = false;
    umapPlot(fig.querySelector('[data-chart="umap-gene"]'), {
        umap: info.umap, codes: info.codes, categories: info.categories,
        mode: { gene, cells: values.cells, values: values.values },
    });
    fig.querySelector("figcaption").textContent =
        `${gene} in each cell of the single-cell reference (${info.normalised}; the brightest 1% share the top colour).`;
    addCanvasExport(fig, () => `${fileStem}_umap_${slugify(gene)}`);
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
