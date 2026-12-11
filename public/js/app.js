/* Rectangle explorer: a static page that opens a Rectangle result (.rect.h5) and, optionally,
   the bulk table, entirely in the browser. Nothing is sent anywhere: files are read with the
   File API, HDF5 with h5wasm, and all figures and exports are made on this page.

   All text from the files goes into the page with textContent. */

import { openResult } from "./result.js";
import { readBulkFile, readBulkGene } from "./bulk.js";
import { cellTypeView, geneView, unknownView, neededGenes } from "./explore.js";
import { drawFractionChart } from "./fraction-chart.js";
import { drawBoxplot, quantile } from "./boxplot.js";
import { mountExplorer } from "./explorer.js";
import { drawOverview } from "./signature-overview.js";
import { addFigureExports, downloadCSV, slug } from "./exports.js";
import { initDropzones } from "./theme.js";
import { SingleCell } from "./sc.js";
import { cellTypeSC, geneSC, redrawSC, unknownSC } from "./sc-views.js";

const EXAMPLE = {
    result: "example/finotello_hao.rect.h5",
    bulk: "example/finotello_bulks_tpm.csv.gz",
    sc: "example/hao_sub_example.h5ad",
};
const MAX_SERIES = 8;

const $ = (selector, scope = document) => scope.querySelector(selector);
const views = { start: $('[data-view="start"]'), analysis: $('[data-view="analysis"]') };
const state = { result: null, bulk: null, sc: null, scFile: null, scError: null, scLoading: false, explorer: null };
const overview = { mode: "reference", count: 5 };

initDropzones();

// Opening files ---------------------------------------------------------------------------

const form = $("[data-open-form]");
const openError = $("[data-open-error]");
const openStatus = $("[data-open-status]");

form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const resultFile = $("[data-result-input]").files[0];
    const bulkFile = $("[data-bulk-input]").files[0];
    const scFile = $("[data-sc-input]").files[0];
    if (!resultFile) return showError(openError, "Choose a Rectangle result file (.rect.h5).");
    await open(
        async () => resultFile,
        bulkFile ? async () => bulkFile : null,
        scFile ? async () => scFile : null,
    );
});

$("[data-example]").addEventListener("click", () => open(
    () => fetchFile(EXAMPLE.result),
    () => fetchFile(EXAMPLE.bulk),
    () => fetchFile(EXAMPLE.sc),
));

async function open(loadResult, loadBulk, loadSC) {
    showError(openError, "");
    setBusy(true, "Reading the result…");
    try {
        const result = await openResult(await loadResult());
        let bulk = null;
        if (loadBulk) {
            setBusy(true, "Reading the bulk table…");
            bulk = await bulkOf(await loadBulk(), result, (text) => setBusy(true, text));
        }
        state.result = result;
        state.bulk = bulk;
        closeSC();
        state.scLoading = Boolean(loadSC);  // so the explorer says it's coming
        render();
        // The single-cell file is read in the background; the views fill in when it's ready.
        if (loadSC) loadSC().then((file) => openSC(file)).catch((err) => scFailed(err));
    } catch (err) {
        console.error(err);
        showError(openError, err.message || "The file could not be read.");
    } finally {
        setBusy(false, "");
    }
}

function setBusy(busy, message) {
    form.querySelectorAll("button").forEach((b) => { b.disabled = busy; });
    openStatus.textContent = message;
}

/** Read a bulk table as a stream, with progress. A table too large to keep whole keeps the
    genes the views need; others are read from the file when asked for (see lookupGene). */
async function bulkOf(file, result, report) {
    let shown = -1;
    const bulk = await readBulkFile(file, file.name, result.samples, {
        wanted: neededGenes(result),
        onProgress: (f) => {
            const p = Math.floor(f * 100);
            if (p !== shown && file.size > 5e6) report(`Reading the bulk table… ${p}%`);
            shown = p;
        },
    });
    bulk.file = file;
    bulk.extra = new Map();
    return bulk;
}

/** For a table kept in part: read a gene the views ask for from the file (once). */
async function lookupGene(bulk, samples, gene) {
    if (!bulk || !bulk.partial || bulk.extra.has(gene) || bulk.genes.includes(gene)) return;
    const values = await readBulkGene(bulk.file, samples, gene, bulk.layout);
    if (values) bulk.extra.set(gene, Float32Array.from(values));
}

async function fetchFile(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load the example (${response.status}).`);
    return new File([await response.blob()], url.split("/").pop());
}

// Adding or replacing the bulk table later

$("[data-bulk-add]").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file || !state.result) return;
    const status = $("[data-bulk-status]");
    const error = $("[data-bulk-error]");
    showError(error, "");
    status.textContent = "Reading…";
    try {
        state.bulk = await bulkOf(file, state.result, (text) => { status.textContent = text; });
        render();
    } catch (err) {
        console.error(err);
        showError(error, err.message || "The table could not be read.");
    } finally {
        status.textContent = "";
    }
});

$("[data-open-other]").addEventListener("click", () => show("start"));

// Single-cell reference: read in a worker (sc-worker.js), only the parts that are needed

$("[data-sc-add]").addEventListener("change", (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file && state.result) openSC(file);
});

$("[data-sc-column]").addEventListener("change", (e) => {
    if (state.scFile) openSC(state.scFile, e.target.value);
});

async function openSC(file, column) {
    closeSC();
    const sc = new SingleCell();
    state.sc = sc;
    state.scFile = file;
    state.scLoading = true;
    const status = $("[data-sc-status]");
    sc.onProgress = (message, fraction) => {
        if (state.sc === sc) status.textContent = `${message}${fraction ? ` ${Math.round(fraction * 100)}%` : ""}`;
    };
    renderFiles();
    try {
        const markers = state.result.signature ? [...new Set([...state.result.signature.markers.values()].flat())] : [];
        await sc.open(file, { cellTypeColumn: column, cellTypes: state.result.cellTypes, genes: markers });
        if (state.sc !== sc) return;
        state.scLoading = false;
        status.textContent = "";
        renderFiles();
        renderExplorer(fileStem(state.result.filename));
    } catch (err) {
        if (state.sc === sc) scFailed(err);
    }
}

function scFailed(err) {
    console.error(err);
    if (state.sc) state.sc.close();
    state.sc = null;
    state.scLoading = false;
    $("[data-sc-status]").textContent = "";
    showError($("[data-sc-error]"), err.message || "The single-cell file could not be read.");
    renderFiles();
    renderExplorer(fileStem(state.result.filename));
}

function closeSC() {
    if (state.sc) state.sc.close();
    state.sc = null;
    state.scFile = null;
    state.scLoading = false;
    showError($("[data-sc-error]"), "");
}

document.addEventListener("themechange", () => redrawSC());

// Rendering -------------------------------------------------------------------------------

function render() {
    const { result, bulk } = state;
    const stem = fileStem(result.filename);
    document.title = `${result.filename} · Rectangle explorer`;

    $("[data-analysis-name]").textContent = result.filename;
    const meta = $("[data-analysis-meta]");
    meta.replaceChildren(...[
        `${result.samples.length} samples`,
        `${result.cellTypes.length} cell types`,
        result.rectanglepyVersion && `rectanglepy ${result.rectanglepyVersion}`,
        result.created && `saved ${result.created.slice(0, 16).replace("T", " ")}`,
    ].filter(Boolean).map((t) => span(t)));

    // Fractions
    const chartData = { samples: result.samples, cell_types: result.cellTypes, values: result.fractions };
    const figure = $("[data-fractions-figure]");
    figure.querySelector("svg").replaceChildren();
    drawFractionChart(figure, chartData);
    addFigureExports(figure, () => `${fileStem(state.result.filename)}_fractions`);

    const colors = new Map(cellTypeColors(result.cellTypes).map((t) => [t.name, t.color]));
    colors.set("Unknown", "var(--series-unknown)");
    const boxFigure = $("[data-boxplot-figure]");
    drawBoxplot(boxFigure, chartData, colors);
    addFigureExports(boxFigure, () => `${fileStem(state.result.filename)}_fractions_boxplot`);

    $("[data-summary]").replaceChildren(...result.cellTypes.map((name, j) => {
        const column = result.fractions.map((row) => row[j]);
        const sorted = [...column].sort((a, b) => a - b);
        const tr = document.createElement("tr");
        tr.append(cell(name), cell(fmt3(quantile(sorted, 0.5)), true), cell(fmt3(mean(column)), true),
            cell(fmt3(sorted[0]), true), cell(fmt3(sorted[sorted.length - 1]), true));
        return tr;
    }));

    renderFiles();
    const params = Object.entries(result.parameters);
    $("[data-parameters-block]").hidden = !params.length;
    kv($("[data-parameters]"), params.map(([k, v]) => [k, String(v)]));

    renderExplorer(stem);
    show("analysis");
}

function renderFiles() {
    const { result, bulk, sc } = state;
    const info = sc && sc.info;
    let scText = "not added";
    if (state.scLoading) scText = state.scFile ? `${state.scFile.name} · reading…` : "loading…";
    else if (info) scText = `${state.scFile.name} · ${formatSize(state.scFile.size)} · ${info.cells.toLocaleString("en")} cells × ${info.geneCount.toLocaleString("en")} genes` +
        (info.umap ? "" : " · no UMAP");
    kv($("[data-files]"), [
        ["Result", `${result.filename} · ${formatSize(result.size)}`],
        ["Format", `v${result.formatVersion}${result.signature ? "" : " · no signature"}`],
        ["Bulk", bulk ? `${bulk.filename} · ${formatSize(bulk.size)} · ${bulk.geneCount.toLocaleString("en")} genes${bulk.duplicates ? ` (${bulk.duplicates} duplicates skipped)` : ""}` +
            (bulk.partial ? ` · the ${bulk.genes.length.toLocaleString("en")} marker and unknown-content genes kept in memory, others read from the file when you look them up` : "") : "not added"],
        ["Single cell", scText],
    ]);
    $("[data-bulk-add-label]").textContent = bulk ? "Replace bulk expression" : "Add bulk expression";
    $("[data-sc-add-label]").textContent = sc || state.scLoading ? "Replace single-cell reference" : "Add single-cell reference";

    const field = $("[data-sc-column-field]");
    field.hidden = !info;
    if (info) {
        const select = $("[data-sc-column]");
        select.replaceChildren(...(info.column ? [] : [option("", "Choose a column")]), ...info.obsColumns.map((c) => option(c, c)));
        select.value = info.column || "";
    }
}

function option(value, label) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    return o;
}

// Signature overview ------------------------------------------------------------------------

const overviewFigure = $("[data-overview-figure]");
overviewFigure.querySelectorAll("[data-overview-mode]").forEach((b) => b.addEventListener("click", () => {
    overview.mode = b.dataset.overviewMode;
    renderOverview();
}));
$("[data-overview-count]").addEventListener("change", (e) => {
    overview.count = Number(e.target.value);
    renderOverview();
});
document.addEventListener("themechange", () => state.result && !overviewFigure.hidden && renderOverview());

function renderOverview() {
    const { result, sc } = state;
    const sig = result.signature;
    overviewFigure.hidden = !(sig && sig.markers && sig.reference);
    if (overviewFigure.hidden) return;
    const hasSC = Boolean(sc && sc.info && sc.info.mean);
    if (!hasSC) overview.mode = "reference";
    overviewFigure.querySelectorAll("[data-overview-mode]").forEach((b) => {
        b.setAttribute("aria-pressed", String(b.dataset.overviewMode === overview.mode));
        if (b.dataset.overviewMode === "sc") {
            b.disabled = !hasSC;
            b.title = hasSC ? "" : state.scLoading ? "Reading the single-cell file…" : "Add the single-cell reference (under Files, below) to see this";
        }
    });
    const colors = new Map(cellTypeColors(result.cellTypes).map((t) => [t.name, t.color === "var(--series-other)" ? "var(--muted)" : t.color]));
    const drawn = drawOverview(overviewFigure, {
        result, colors, count: overview.count, mode: overview.mode, sc,
        onGene: (gene) => state.explorer && state.explorer.showGene(gene),
    });
    $("[data-overview-desc]").textContent = drawn.mode === "sc"
        ? "The most specific marker genes of each cell type (columns, grouped), in the cells of the single-cell reference (rows). Dot size is the share of cells expressing the gene, colour its mean expression relative to its highest cell type. Click a gene to explore it."
        : "The most specific marker genes of each cell type (columns, grouped), in the pseudo-bulk reference (rows), each relative to its highest cell type. Bright blocks along the diagonal mean the cell types are told apart well. Click a gene to explore it.";
    const shown = drawn.groups.reduce((s, g) => s + g.genes.length, 0);
    const total = [...sig.markers.values()].reduce((s, g) => s + new Set(g).size, 0);
    $("[data-overview-caption]").textContent = `${shown} of ${total.toLocaleString("en")} marker genes, ranked by expression in their cell type over the next-highest cell type.`;
    addFigureExports(overviewFigure, () => `${fileStem(state.result.filename)}_signature_overview`);
}

function renderExplorer(stem) {
    const { result, bulk } = state;
    renderOverview();
    const slot = $("[data-explore-slot]");
    if (!result.signature) {
        const note = document.createElement("div");
        note.className = "explore explore-empty";
        note.textContent = "This result file has no signature (it was saved with include_signature=False), so there is nothing to explore beyond the fractions. Save it again with the signature to see the genes behind each cell type.";
        slot.replaceChildren(note);
        return;
    }
    const section = $("#explore-template").content.firstElementChild.cloneNode(true);
    $("[data-explore-intro]", section).textContent =
        "Pick a cell type to see the genes its estimate rests on: how specific they are in the single-cell reference" +
        (bulk ? " and how they follow its fraction in your bulk samples." : ". Add the bulk table to see how they follow its fraction across samples.");

    const tabs = $("[data-tabs]", section);
    cellTypeColors(result.cellTypes).forEach(({ name, color }) => {
        const tab = tabButton(name);
        tab.dataset.cellType = name;
        tab.querySelector(".swatch").style.background = color;
        tabs.appendChild(tab);
    });
    if (result.cellTypes.includes("Unknown")) {
        const tab = tabButton("Unknown content");
        tab.dataset.unknownTab = "";
        tab.querySelector(".swatch").classList.add("swatch-unknown");
        tabs.appendChild(tab);
    }
    const select = $("[data-compare]", section);
    result.cellTypes.forEach((name) => {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        select.appendChild(option);
    });

    slot.replaceChildren(section);
    state.explorer = mountExplorer(section, {
        fractions: { samples: result.samples, cell_types: result.cellTypes, values: result.fractions },
        explore: async (view, name) => {
            if (view === "cell-type") return cellTypeView(result, bulk, name);
            if (view === "gene") {
                await lookupGene(bulk, result.samples, name);
                return geneView(result, bulk, name);
            }
            return unknownView(result, bulk);
        },
        hasBulk: Boolean(bulk),
        noBulkMessage: "Add the bulk table you deconvolved (under Files, above) to see this gene across your samples.",
        fileStem: stem,
        onCellType: (panel, name, view, showGene) => {
            if (state.scLoading) {
                return cellTypeSC(panel, { sc: null, scError: "Reading the single-cell file… (progress under Files, above)", cellType: name, markers: [] });
            }
            let color = (cellTypeColors(result.cellTypes).find((t) => t.name === name) || {}).color;
            // Cell types folded into "Other" have a grey that wouldn't stand out from the other cells.
            if (!color || color === "var(--series-other)") color = "var(--ink)";
            cellTypeSC(panel, { sc: state.sc, cellType: name, markers: view.genes.map((g) => g.gene), color, onGene: showGene, fileStem: stem });
        },
        onUnknown: (panel, view, showGene) => unknownSC(panel, state.scLoading
            ? { scError: "Reading the single-cell file… (progress under Files, above)" }
            : { sc: state.sc, genes: view.genes.map((g) => g.gene), onGene: showGene, fileStem: stem }),
        onGene: (panel, gene, isCurrent, auto) => geneSC(panel, { sc: state.sc, gene, auto, fileStem: stem }),
    });
}

$("[data-export-fractions]").addEventListener("click", () => {
    const { result } = state;
    if (!result) return;
    downloadCSV(`${fileStem(result.filename)}_fractions.csv`, ["sample", ...result.cellTypes],
        result.samples.map((s, i) => [s, ...result.fractions[i]]));
});

function show(name) {
    Object.entries(views).forEach(([k, el]) => { el.hidden = k !== name; });
    window.scrollTo({ top: 0 });
}

// Helpers -----------------------------------------------------------------------------------

/** Same colour rule as the fraction chart: column order, the 8th and later folded into "Other". */
function cellTypeColors(cellTypes) {
    const known = cellTypes.filter((t) => t !== "Unknown");
    const colored = known.length > MAX_SERIES ? MAX_SERIES - 1 : known.length;
    return known.map((name, i) => ({ name, color: i < colored ? `var(--series-${i + 1})` : "var(--series-other)" }));
}

function tabButton(label) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "tab";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "false");
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    tab.append(swatch, document.createTextNode(label));
    return tab;
}

function kv(dl, pairs) {
    dl.replaceChildren(...pairs.flatMap(([k, v]) => {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.textContent = v;
        return [dt, dd];
    }));
}

function cell(text, num = false) {
    const td = document.createElement("td");
    td.textContent = text;
    if (num) td.className = "num";
    return td;
}

function span(text) {
    const s = document.createElement("span");
    s.textContent = text;
    return s;
}

function showError(el, message) {
    el.textContent = message;
    el.hidden = !message;
}

function fileStem(name) {
    return slug(name.replace(/\.rect\.h5$|\.h5$|\.hdf5$/i, ""));
}

function mean(values) {
    return values.reduce((a, b) => a + b, 0) / values.length;
}

function fmt3(v) {
    return v.toFixed(3);
}

function formatSize(bytes) {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
}
