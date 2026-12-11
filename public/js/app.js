/* Rectangle explorer: a static page that opens a Rectangle result (.rect.h5) and, optionally,
   the bulk table, entirely in the browser. Nothing is sent anywhere: files are read with the
   File API, HDF5 with h5wasm, and all figures and exports are made on this page.

   All text from the files goes into the page with textContent. */

import { loadHDF5, readResult } from "./result.js";
import { readBulk } from "./bulk.js";
import { cellTypeView, geneView, unknownView } from "./explore.js";
import { drawFractionChart } from "./fraction-chart.js";
import { mountExplorer } from "./explorer.js";
import { addFigureExports, downloadCSV, slug } from "./exports.js";
import { initDropzones } from "./theme.js";

const EXAMPLE = {
    result: "example/finotello_hao.rect.h5",
    bulk: "example/finotello_bulks_tpm.csv.gz",
};
const MAX_SERIES = 8;

const $ = (selector, scope = document) => scope.querySelector(selector);
const views = { start: $('[data-view="start"]'), analysis: $('[data-view="analysis"]') };
const state = { result: null, bulk: null };

initDropzones();
loadHDF5().catch(() => { /* reported when a file is opened */ });

// Opening files ---------------------------------------------------------------------------

const form = $("[data-open-form]");
const openError = $("[data-open-error]");
const openStatus = $("[data-open-status]");

form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const resultFile = $("[data-result-input]").files[0];
    const bulkFile = $("[data-bulk-input]").files[0];
    if (!resultFile) return showError(openError, "Choose a Rectangle result file (.rect.h5).");
    await open(
        async () => ({ bytes: await bytesOf(resultFile), name: resultFile.name }),
        bulkFile ? async () => ({ bytes: await bytesOf(bulkFile), name: bulkFile.name }) : null,
    );
});

$("[data-example]").addEventListener("click", () => open(
    () => fetchBytes(EXAMPLE.result),
    () => fetchBytes(EXAMPLE.bulk),
));

async function open(loadResult, loadBulk) {
    showError(openError, "");
    setBusy(true, "Reading the result…");
    try {
        const r = await loadResult();
        const result = await readResult(r.bytes, r.name);
        let bulk = null;
        if (loadBulk) {
            setBusy(true, "Reading the bulk table…");
            const b = await loadBulk();
            bulk = await readBulk(b.bytes, b.name, result.samples);
        }
        state.result = result;
        state.bulk = bulk;
        render();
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

async function bytesOf(file) {
    return new Uint8Array(await file.arrayBuffer());
}

async function fetchBytes(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load the example (${response.status}).`);
    return { bytes: new Uint8Array(await response.arrayBuffer()), name: url.split("/").pop() };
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
        state.bulk = await readBulk(await bytesOf(file), file.name, state.result.samples);
        render();
    } catch (err) {
        console.error(err);
        showError(error, err.message || "The table could not be read.");
    } finally {
        status.textContent = "";
    }
});

$("[data-open-other]").addEventListener("click", () => show("start"));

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
    addFigureExports(figure, () => `${stem}_fractions`);

    $("[data-summary]").replaceChildren(...result.cellTypes.map((name, j) => {
        const column = result.fractions.map((row) => row[j]);
        const tr = document.createElement("tr");
        tr.append(cell(name), cell(fmt3(mean(column)), true), cell(fmt3(Math.min(...column)), true), cell(fmt3(Math.max(...column)), true));
        return tr;
    }));

    // Files and parameters
    kv($("[data-files]"), [
        ["Result", `${result.filename} · ${formatSize(result.size)}`],
        ["Format", `v${result.formatVersion}${result.signature ? "" : " · no signature"}`],
        ["Bulk", bulk ? `${bulk.filename} · ${bulk.genes.length.toLocaleString("en")} genes${bulk.duplicates ? ` (${bulk.duplicates} duplicates skipped)` : ""}` : "not added"],
    ]);
    $("[data-bulk-add-label]").textContent = bulk ? "Replace bulk expression" : "Add bulk expression";
    const params = Object.entries(result.parameters);
    $("[data-parameters-block]").hidden = !params.length;
    kv($("[data-parameters]"), params.map(([k, v]) => [k, String(v)]));

    renderExplorer(stem);
    show("analysis");
}

function renderExplorer(stem) {
    const { result, bulk } = state;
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
    mountExplorer(section, {
        fractions: { samples: result.samples, cell_types: result.cellTypes, values: result.fractions },
        explore: (view, name) => {
            if (view === "cell-type") return cellTypeView(result, bulk, name);
            if (view === "gene") return geneView(result, bulk, name);
            return unknownView(result, bulk);
        },
        hasBulk: Boolean(bulk),
        noBulkMessage: "Add the bulk table you deconvolved (under Files, above) to see this gene across your samples.",
        fileStem: stem,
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
