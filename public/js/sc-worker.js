/* Single-cell reference (AnnData .h5ad) reader, run as a module web worker.

   The file is mounted with Emscripten's WORKERFS, so HDF5 reads only the bytes it needs from
   the File object: references of several GB work without loading them into memory. One pass
   over the expression matrix (in blocks) collects, per cell type and gene, the mean
   log-normalised expression and the share of cells expressing it (the dot plot), and keeps
   every cell's values for the genes asked for in advance (the UMAP colouring). Other genes
   need one more pass.

   Supported layouts (anndata ≥ 0.8 encoding): X, raw/X or layers/<name>, each a CSR or CSC
   sparse matrix or a dense array; obs columns as categoricals or strings; obsm/X_umap.

   Messages in:  {type: "open", file, cellTypeColumn, matrix, genes: [...]}, {type: "gene", gene}
   Messages out: {type: "progress", message, fraction}, {type: "opened", ...}, {type: "gene", ...},
                 {type: "error", message} */

import * as h5wasm from "./vendor/h5wasm/hdf5_hl.js";

// This worker never needs the network: remove the APIs, so it can't send data anywhere.
for (const api of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts"]) {
    try { self[api] = undefined; } catch (err) { /* read-only in some browsers */ }
}

const BLOCK_NNZ = 4_000_000;   // values read per block
const TARGET_SUM = 1e4;        // counts are normalised to 10,000 per cell, then log1p

let state = null;

self.onmessage = async (event) => {
    const msg = event.data;
    try {
        if (msg.type === "open") await open(msg);
        else if (msg.type === "gene") geneValues(msg.gene, msg.id);
    } catch (err) {
        self.postMessage({ type: "error", id: msg.id, message: err.userMessage || "The single-cell file could not be read. It may be damaged or not an AnnData .h5ad file." });
        if (!err.userMessage) console.error(err);
    }
};

class ScError extends Error {
    constructor(message) {
        super(message);
        this.userMessage = message;
    }
}

// Opening --------------------------------------------------------------------------------

async function open({ file, cellTypeColumn, cellTypes, matrix: preferredMatrix, genes: tracked, id }) {
    const Module = await h5wasm.ready;
    if (state) close();
    progress("Opening the single-cell file…", 0);
    if (!(await isHDF5(file))) throw new ScError("This is not an HDF5 file. Please choose an AnnData .h5ad file.");
    const name = (file.name || "data.h5ad").replace(/[\/]/g, "_");
    Module.FS.mkdir("/sc");
    if (typeof FileReaderSync !== "undefined") {
        Module.FS.mount(Module.WORKERFS, { blobs: [{ name, data: file }] }, "/sc");
    } else {
        Module.FS.writeFile(`/sc/${name}`, new Uint8Array(await file.arrayBuffer()));  // Node (tests): in memory
    }
    let f;
    try {
        f = new h5wasm.File(`/sc/${name}`, "r");
        f.keys();  // fails for files that aren't HDF5
    } catch (err) {
        unmount();
        throw new ScError("This is not an HDF5 file. Please choose an AnnData .h5ad file.");
    }
    state = { file: f };
    if (attr(f, "encoding-type") !== "anndata" && !(has(f, "obs") && has(f, "X"))) {
        throw new ScError("This HDF5 file is not an AnnData .h5ad file (no obs and X).");
    }
    if (f.get("obs") instanceof h5wasm.Dataset) {
        throw new ScError("This .h5ad file uses the AnnData layout from before anndata 0.7. Open it with a current anndata or scanpy and save it again (adata.write_h5ad), then try again.");
    }

    // Expression matrix and its genes
    const where = chooseMatrix(f, preferredMatrix);
    const m = describeMatrix(f, where.path);
    const genes = readIndex(f, where.varPath);
    if (genes.length !== m.nGenes) throw new ScError(`The matrix has ${m.nGenes} genes but ${where.varPath} names ${genes.length}.`);

    // Cell types
    const obs = f.get("obs");
    const columns = obsColumns(obs);
    const column = cellTypeColumn && columns.includes(cellTypeColumn) ? cellTypeColumn : guessColumn(obs, columns, cellTypes || []);
    const { codes, categories } = column ? readCategorical(obs, column, m.nCells) : { codes: null, categories: [] };

    // UMAP
    let umap = null;
    if (has(f, "obsm") && has(f.get("obsm"), "X_umap")) {
        const d = f.get("obsm").get("X_umap");
        if (d instanceof h5wasm.Dataset && d.shape.length === 2 && d.shape[0] === m.nCells) {
            const all = toFloat32(d.value);
            umap = new Float32Array(m.nCells * 2);
            const width = d.shape[1];
            for (let i = 0; i < m.nCells; i++) { umap[2 * i] = all[i * width]; umap[2 * i + 1] = all[i * width + 1]; }
        }
    }

    state = { ...state, m, genes, geneIndex: new Map(genes.map((g, i) => [g, i])), codes, categories, column };

    let stats = null;
    if (codes) {
        stats = pass(new Set((tracked || []).map((g) => state.geneIndex.get(g)).filter((i) => i !== undefined)));
    }

    const message = {
        type: "opened", id,
        cells: m.nCells, geneCount: genes.length, matrix: where.label, layout: m.layout,
        normalised: state.isCounts ? "log1p(counts per 10,000)" : "as stored",
        obsColumns: columns, column, categories,
        cellCounts: stats ? Array.from(stats.cellCounts) : null,
        umap, codes,
        genes,
        mean: stats ? stats.mean : null, fraction: stats ? stats.fraction : null,
        tracked: stats ? Object.fromEntries([...stats.tracked].map(([g, v]) => [genes[g], v])) : {},
    };
    const transfer = [umap, codes, stats && stats.mean, stats && stats.fraction].filter(Boolean).map((a) => a.buffer);
    self.postMessage(message, transfer.filter((b, i, all) => all.indexOf(b) === i));
}

function chooseMatrix(f, preferred) {
    const options = [];
    if (preferred && preferred.startsWith("layers/") && has(f, "layers") && has(f.get("layers"), preferred.slice(7))) {
        options.push({ path: preferred, varPath: "var", label: preferred });
    }
    if (preferred === "raw/X" && has(f, "raw") && has(f.get("raw"), "X")) options.push({ path: "raw/X", varPath: "raw/var", label: "raw/X" });
    options.push({ path: "X", varPath: "var", label: "X" });
    return options[0];
}

function describeMatrix(f, path) {
    const node = f.get(path);
    if (node instanceof h5wasm.Dataset) {
        if (node.shape.length !== 2) throw new ScError(`${path} is not a matrix.`);
        return { node, layout: "dense", nCells: node.shape[0], nGenes: node.shape[1] };
    }
    const encoding = attr(node, "encoding-type") || attr(node, "h5sparse_format");
    const shape = (node.attrs.shape || node.attrs.h5sparse_shape || {}).value;
    if (!shape) throw new ScError(`${path} has no shape.`);
    const [nCells, nGenes] = Array.from(shape, Number);
    if (encoding === "csr_matrix" || encoding === "csr") return { node, layout: "csr", nCells, nGenes };
    if (encoding === "csc_matrix" || encoding === "csc") return { node, layout: "csc", nCells, nGenes };
    throw new ScError(`${path} is stored as "${encoding}", which this page can't read yet.`);
}

function readIndex(f, varPath) {
    const v = f.get(varPath);
    const name = attr(v, "_index") || "_index";
    if (!has(v, name)) throw new ScError(`${varPath} has no gene names.`);
    return labels(v.get(name));
}

function obsColumns(obs) {
    const index = attr(obs, "_index");
    return obs.keys().filter((k) => k !== index && k !== "__categories");
}

/** The categorical obs column whose categories best match the result's cell types. */
function guessColumn(obs, columns, cellTypes) {
    const wanted = new Set(cellTypes);
    let best = null, bestHits = 0;
    for (const column of columns) {
        const node = obs.get(column);
        let categories = null;
        if (node instanceof h5wasm.Group && has(node, "categories")) categories = labels(node.get("categories"));
        else if (has(obs, "__categories") && has(obs.get("__categories"), column)) categories = labels(obs.get("__categories").get(column));
        if (!categories) continue;
        const hits = categories.filter((c) => wanted.has(c)).length;
        if (hits > bestHits) { best = column; bestHits = hits; }
    }
    return best;
}

function readCategorical(obs, column, n) {
    const node = obs.get(column);
    let codes, categories;
    if (node instanceof h5wasm.Group && has(node, "codes")) {
        categories = labels(node.get("categories"));
        codes = Int32Array.from(node.get("codes").value, Number);
    } else if (node instanceof h5wasm.Dataset && has(obs, "__categories") && has(obs.get("__categories"), column)) {
        categories = labels(obs.get("__categories").get(column));  // anndata < 0.8
        codes = Int32Array.from(node.value, Number);
    } else if (node instanceof h5wasm.Dataset) {
        const values = labels(node);
        categories = [...new Set(values)].sort();
        if (categories.length > 500) throw new ScError(`“${column}” has ${categories.length} different values; choose a cell-type column.`);
        const index = new Map(categories.map((c, i) => [c, i]));
        codes = Int32Array.from(values, (v) => index.get(v));
    } else {
        throw new ScError(`The obs column “${column}” could not be read.`);
    }
    if (codes.length !== n) throw new ScError(`The obs column “${column}” doesn't have one value per cell.`);
    return { codes, categories };
}

// The pass over the matrix -----------------------------------------------------------------

/** One pass: per cell type × gene sums and expressing counts; per-cell values of tracked genes. */
function pass(trackedGenes) {
    const { m, codes, categories } = state;
    const nTypes = categories.length, nGenes = m.nGenes;
    const sum = new Float64Array(nTypes * nGenes);
    const expressing = new Float64Array(nTypes * nGenes);
    const cellCounts = new Float64Array(nTypes);
    codes.forEach((c) => { if (c >= 0) cellCounts[c]++; });
    const tracked = new Map([...trackedGenes].map((g) => [g, { cells: [], values: [] }]));
    const slot = new Array(nGenes).fill(null);
    tracked.forEach((t, g) => { slot[g] = t; });

    const visit = (cell, gene, value) => {
        if (!(value > 0)) return;
        const t = slot[gene];
        if (t) { t.cells.push(cell); t.values.push(value); }
        const c = codes[cell];
        if (c < 0) return;
        sum[c * nGenes + gene] += value;
        expressing[c * nGenes + gene] += 1;
    };
    forEachValue(visit, "Summarising the single-cell data");

    const mean = new Float32Array(nTypes * nGenes), fraction = new Float32Array(nTypes * nGenes);
    for (let c = 0; c < nTypes; c++) {
        for (let g = 0; g < nGenes; g++) {
            const n = cellCounts[c] || 1;
            mean[c * nGenes + g] = sum[c * nGenes + g] / n;
            fraction[c * nGenes + g] = expressing[c * nGenes + g] / n;
        }
    }
    state.tracked = new Map([...tracked].map(([g, t]) => [g, { cells: Int32Array.from(t.cells), values: Float32Array.from(t.values) }]));
    return { mean, fraction, cellCounts, tracked: state.tracked };
}

/** One gene's value in every cell (zeros left out), from the cache or with a pass. */
function geneValues(gene, id) {
    const g = state && state.geneIndex.get(gene);
    if (g === undefined) {
        self.postMessage({ type: "gene", id, gene, values: null });
        return;
    }
    state.tracked ??= new Map();
    let t = state.tracked.get(g);
    if (!t) {
        librarySizes(`Reading ${gene}`);
        const cells = [], values = [];
        if (state.m.layout === "csc") {
            readColumns(g, g + 1, (cell, gene_, v) => { if (v > 0) { cells.push(cell); values.push(v); } });
        } else {
            forEachValue((cell, gene_, v) => { if (gene_ === g && v > 0) { cells.push(cell); values.push(v); } }, `Reading ${gene}`);
        }
        t = { cells: Int32Array.from(cells), values: Float32Array.from(values) };
        state.tracked.set(g, t);
    }
    self.postMessage({ type: "gene", id, gene, cells: t.cells, values: t.values });
}

/** Call visit(cell, gene, normalisedValue) for every stored non-zero value. */
function forEachValue(visit, label) {
    const { m } = state;
    const lib = librarySizes(label);
    const norm = state.isCounts ? (cell, v) => Math.log1p((v / lib[cell]) * TARGET_SUM) : (cell, v) => v;
    if (m.layout === "csr") {
        const indptr = state.indptr;
        let row = 0;
        while (row < m.nCells) {
            let end = row + 1;
            while (end < m.nCells && indptr[end + 1] - indptr[row] <= BLOCK_NNZ) end++;
            const s = indptr[row], e = indptr[end];
            const idx = toInt32(m.node.get("indices").slice([[s, e]]));
            const data = toFloat64(m.node.get("data").slice([[s, e]]));
            for (let r = row; r < end; r++) {
                for (let k = indptr[r] - s; k < indptr[r + 1] - s; k++) visit(r, idx[k], norm(r, data[k]));
            }
            row = end;
            progress(label, row / m.nCells);
        }
    } else if (m.layout === "csc") {
        const step = Math.max(1, Math.floor(BLOCK_NNZ / Math.max(1, state.indptr[m.nGenes] / m.nGenes)));
        for (let g0 = 0; g0 < m.nGenes; g0 += step) {
            readColumns(g0, Math.min(m.nGenes, g0 + step), (cell, gene, v) => visit(cell, gene, norm(cell, v)), true);
            progress(label, Math.min(1, (g0 + step) / m.nGenes));
        }
    } else {
        const rows = Math.max(1, Math.floor(BLOCK_NNZ / m.nGenes));
        for (let r0 = 0; r0 < m.nCells; r0 += rows) {
            const r1 = Math.min(m.nCells, r0 + rows);
            const block = toFloat64(m.node.slice([[r0, r1], [0, m.nGenes]]));
            for (let r = r0; r < r1; r++) {
                const off = (r - r0) * m.nGenes;
                for (let g = 0; g < m.nGenes; g++) { const v = block[off + g]; if (v) visit(r, g, norm(r, v)); }
            }
            progress(label, r1 / m.nCells);
        }
    }
}

/** Raw values of columns g0..g1 of a CSC matrix: visit(cell, gene, rawValue). */
function readColumns(g0, g1, visit, raw = false) {
    const { m } = state;
    const lib = state.lib;
    const indptr = state.indptr;
    const s = indptr[g0], e = indptr[g1];
    if (e <= s) return;
    const idx = toInt32(m.node.get("indices").slice([[s, e]]));
    const data = toFloat64(m.node.get("data").slice([[s, e]]));
    for (let g = g0; g < g1; g++) {
        for (let k = indptr[g] - s; k < indptr[g + 1] - s; k++) {
            const cell = idx[k];
            const v = raw || !state.isCounts ? data[k] : Math.log1p((data[k] / lib[cell]) * TARGET_SUM);
            visit(cell, g, v);
        }
    }
}

/** Total counts per cell (computed once) and whether the matrix holds counts. */
function librarySizes(label) {
    if (state.lib) return state.lib;
    const { m } = state;
    const lib = new Float64Array(m.nCells);
    let integers = true, checked = 0;
    const check = (v) => { if (checked < 100_000) { checked++; if (v !== Math.round(v) || v < 0) integers = false; } };
    if (m.layout === "csr" || m.layout === "csc") {
        const n = m.layout === "csr" ? m.nCells : m.nGenes;
        state.indptr = Float64Array.from(m.node.get("indptr").value, Number);
        if (state.indptr.length !== n + 1) throw new ScError("The sparse matrix's indptr has the wrong length.");
        const total = state.indptr[n];
        for (let s = 0; s < total; s += BLOCK_NNZ) {
            const e = Math.min(total, s + BLOCK_NNZ);
            const data = toFloat64(m.node.get("data").slice([[s, e]]));
            if (m.layout === "csr") {
                // rows are contiguous: find the row of position s by binary search, then walk
                let row = upperBound(state.indptr, s) - 1;
                for (let k = 0; k < data.length; k++) {
                    while (state.indptr[row + 1] <= s + k) row++;
                    lib[row] += data[k];
                    check(data[k]);
                }
            } else {
                const idx = toInt32(m.node.get("indices").slice([[s, e]]));
                for (let k = 0; k < data.length; k++) { lib[idx[k]] += data[k]; check(data[k]); }
            }
            progress(`${label}: counting`, e / total);
        }
    } else {
        const rows = Math.max(1, Math.floor(BLOCK_NNZ / m.nGenes));
        for (let r0 = 0; r0 < m.nCells; r0 += rows) {
            const r1 = Math.min(m.nCells, r0 + rows);
            const block = toFloat64(m.node.slice([[r0, r1], [0, m.nGenes]]));
            for (let r = r0; r < r1; r++) for (let g = 0; g < m.nGenes; g++) { const v = block[(r - r0) * m.nGenes + g]; lib[r] += v; check(v); }
            progress(`${label}: counting`, r1 / m.nCells);
        }
    }
    state.isCounts = integers;
    for (let i = 0; i < lib.length; i++) if (!(lib[i] > 0)) lib[i] = 1;
    state.lib = lib;
    return lib;
}

// Helpers --------------------------------------------------------------------------------

const SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];

/** HDF5 files start with a signature at offset 0, 512, 1024, 2048, … (after a user block). */
async function isHDF5(file) {
    for (let offset = 0; offset + 8 <= file.size && offset <= 1 << 20; offset = offset ? offset * 2 : 512) {
        const bytes = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
        if (SIGNATURE.every((b, i) => bytes[i] === b)) return true;
    }
    return false;
}

function progress(message, fraction) {
    self.postMessage({ type: "progress", message, fraction });
}

function close() {
    try { state.file.close(); } catch (err) { /* already closed */ }
    unmount();
    state = null;
}

function unmount() {
    const FS = h5wasm.FS;
    try { FS.unmount("/sc"); } catch (err) {
        try { FS.readdir("/sc").filter((n) => n !== "." && n !== "..").forEach((n) => FS.unlink(`/sc/${n}`)); } catch (e) { /* none */ }
    }
    try { FS.rmdir("/sc"); } catch (err) { /* not there */ }
}

function has(group, name) {
    return group && typeof group.keys === "function" && group.keys().includes(name);
}

function attr(node, name) {
    const a = node && node.attrs[name];
    if (!a) return null;
    const v = a.value;
    return Array.isArray(v) || ArrayBuffer.isView(v) ? String(v[0]) : String(v);
}

function labels(dataset) {
    return Array.from(dataset.value, (x) => String(x));
}

function toFloat64(a) {
    if (a instanceof Float64Array) return a;
    return Float64Array.from(a, Number);
}

function toFloat32(a) {
    return a instanceof Float32Array ? a : Float32Array.from(a, Number);
}

function toInt32(a) {
    if (a instanceof Int32Array) return a;
    return Int32Array.from(a, Number);
}

function upperBound(sorted, value) {
    let lo = 0, hi = sorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] <= value) lo = mid + 1; else hi = mid; }
    return lo;
}
