// Tests for the file readers and the explorer calculations: `npm test` (Node 18+; 16 works without the .gz test).
//
// - The example result was written by rectanglepy.write_result (format version 1). If the format
//   changes, regenerate public/example/ with rectanglepy and tests/expected/ (see tests/expected/README.md).
// - The expected explorer values come from the Python implementation (rectangle_django's
//   analyses/explore.py) on the same files, so the two must agree.

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import * as h5wasm from "../public/js/vendor/h5wasm/hdf5_hl.js";
import { readResult, ResultError, limits } from "../public/js/result.js";
import { readBulk, BulkError, readBulkFile, readBulkGene } from "../public/js/bulk.js";
import { cellTypeView, geneView, unknownView, neededGenes, ExploreError } from "../public/js/explore.js";
import { overviewGenes } from "../public/js/signature-overview.js";
import { csv } from "../public/js/exports.js";

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const EXAMPLE_RESULT = new Uint8Array(readFileSync(here("../public/example/finotello_hao.rect.h5")));
const EXAMPLE_BULK_GZ = new Uint8Array(readFileSync(here("../public/example/finotello_bulks_tpm.csv.gz")));
const EXAMPLE_BULK = new Uint8Array(gunzipSync(EXAMPLE_BULK_GZ));
const EXPECTED = JSON.parse(readFileSync(here("expected/finotello_hao.json"), "utf8"));
// What the explorer adds to the Python implementation's views (made by scripts/make_unknown_test_data.py).
const UNKNOWN_EXPECTED = JSON.parse(readFileSync(here("expected/finotello_hao_unknown.json"), "utf8"));
const EXPLORER_ONLY = { unknown: ["has_residuals", "reference_cell_types"], unknownGene: ["cpm", "mean_residual"], gene: ["residual"] };

/** A view without the fields only the explorer has, to compare with the Python implementation. */
function pythonFields(view, kind) {
    const out = { ...view };
    EXPLORER_ONLY[kind].forEach((k) => delete out[k]);
    if (kind === "unknown") out.genes = view.genes.map((g) => pythonFields(g, "unknownGene"));
    return out;
}
const text = (s) => new TextEncoder().encode(s);

// Minimal runner -----------------------------------------------------------------------------

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

function equal(actual, expected, message = "") {
    if (actual !== expected) throw new Error(`${message} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function rejects(promise, type, pattern) {
    try {
        await promise;
    } catch (err) {
        assert(err instanceof type, `expected ${type.name}, got ${err.constructor.name}: ${err.message}`);
        assert(pattern.test(err.message), `message ${JSON.stringify(err.message)} doesn't match ${pattern}`);
        return;
    }
    throw new Error(`expected ${type.name}, but nothing was thrown`);
}

/** Compare a computed view with the expected one: numbers within 1e-3 (Python rounds to 4 digits). */
function compare(actual, expected, path, problems) {
    if (typeof expected === "number" || typeof actual === "number") {
        if (typeof expected !== "number" || typeof actual !== "number") {
            if ((actual ?? null) !== (expected ?? null)) problems.push(`${path}: got ${actual}, expected ${expected}`);
        } else if (Math.abs(actual - expected) > 1e-3 + 1e-4 * Math.abs(expected)) {
            problems.push(`${path}: got ${actual}, expected ${expected}`);
        }
    } else if (Array.isArray(expected)) {
        if (!Array.isArray(actual) || actual.length !== expected.length) {
            problems.push(`${path}: length ${actual && actual.length}, expected ${expected.length}`);
            return;
        }
        expected.forEach((v, i) => compare(actual[i], v, `${path}[${i}]`, problems));
    } else if (expected && typeof expected === "object") {
        Object.keys(expected).forEach((k) => compare(actual ? actual[k] : undefined, expected[k], `${path}.${k}`, problems));
        Object.keys(actual || {}).forEach((k) => { if (!(k in expected)) problems.push(`${path}.${k}: unexpected`); });
    } else if ((actual ?? null) !== (expected ?? null)) {
        problems.push(`${path}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
}

/** Write a small HDF5 file with h5wasm and return its bytes. */
async function makeHDF5(build) {
    const Module = await h5wasm.ready;
    const path = `/test-${Math.random().toString(36).slice(2)}.h5`;
    const f = new h5wasm.File(path, "w");
    build(f);
    f.close();
    const bytes = Module.FS.readFile(path);
    Module.FS.unlink(path);
    return bytes;
}

// Result file --------------------------------------------------------------------------------

let example;  // read once, used by the explorer tests

test("reads the example result", async () => {
    example = await readResult(EXAMPLE_RESULT, "finotello_hao.rect.h5");
    equal(example.formatVersion, "1", "format version:");
    equal(example.samples.length, 9, "samples:");
    equal(example.cellTypes.length, 12, "cell types:");
    equal(example.cellTypes.at(-1), "Unknown", "last cell type:");
    example.fractions.forEach((row, i) => assert(Math.abs(row.reduce((a, b) => a + b, 0) - 1) < 0.01, `sample ${i} doesn't sum to 1`));
    equal(example.parameters.cell_type_col, "cell_type", "parameters.cell_type_col:");
    equal(example.parameters["advanced_parameters.number_of_bootstraps"], 20, "nested parameter:");
    const sig = example.signature;
    assert(sig && sig.markers && sig.reference && sig.bias && sig.unknownCorr, "signature parts missing");
    equal(sig.markers.get("B cells").length, 45, "B cell markers:");
});

test("rejects a file that isn't HDF5", () =>
    rejects(readResult(text("gene,a\nX,1\n"), "x.h5"), ResultError, /not an HDF5 file/));

test("rejects a truncated result", async () => {
    const log = console.error;
    console.error = () => {};  // the reader logs the HDF5 library's error for debugging
    try {
        await rejects(readResult(EXAMPLE_RESULT.slice(0, 100_000), "x.h5"), ResultError, /damaged or incomplete/);
    } finally {
        console.error = log;
    }
});

test("rejects an HDF5 file that isn't a Rectangle result", async () => {
    const bytes = await makeHDF5((f) => f.create_dataset({ name: "values", data: [1, 2, 3] }));
    await rejects(readResult(bytes, "x.h5"), ResultError, /not a Rectangle result/);
});

test("rejects a newer format version", async () => {
    const bytes = await makeHDF5((f) => {
        f.create_attribute("format", "rectangle-result");
        f.create_attribute("format_version", "2");
    });
    await rejects(readResult(bytes, "x.h5"), ResultError, /Unsupported result format version "2"/);
});

// Explorer (against the Python implementation) ------------------------------------------------

test("explorer matches the Python implementation", async () => {
    const bulk = await readBulk(EXAMPLE_BULK, "bulk.csv", example.samples);
    const problems = [];
    let views = 0;
    for (const [cellType, expected] of Object.entries(EXPECTED.cell_types)) {
        compare(cellTypeView(example, bulk, cellType), expected, `cellType[${cellType}]`, problems);
        views++;
    }
    compare(pythonFields(unknownView(example, bulk), "unknown"), EXPECTED.unknown, "unknown", problems);
    for (const [gene, expected] of Object.entries(EXPECTED.genes)) {
        let actual;
        try {
            actual = pythonFields(geneView(example, bulk, gene), "gene");
        } catch (err) {
            assert(err instanceof ExploreError, `gene ${gene}: ${err}`);
            actual = { error: err.message };
        }
        compare(actual, expected, `gene[${gene}]`, problems);
        views++;
    }
    assert(views === 18, `expected 18 views, compared ${views}`);
    assert(!problems.length, `${problems.length} differences:\n  ${problems.slice(0, 10).join("\n  ")}`);
});

test("explorer's unknown-content extras match the result file", () => {
    const problems = [];
    // Without the bulk table: everything here comes from the result file.
    const view = unknownView(example, null);
    equal(view.has_residuals, true, "has_residuals:");
    compare(view.reference_cell_types, UNKNOWN_EXPECTED.reference_cell_types, "reference_cell_types", problems);
    compare(view.genes.map((g) => ({ gene: g.gene, cpm: g.cpm, mean_residual: g.mean_residual })), UNKNOWN_EXPECTED.unknown_genes, "unknown.genes", problems);
    for (const [gene, expected] of Object.entries(UNKNOWN_EXPECTED.residuals)) {
        compare(geneView(example, null, gene).residual, expected, `residual[${gene}]`, problems);
    }
    assert(!problems.length, `${problems.length} differences:\n  ${problems.slice(0, 10).join("\n  ")}`);
    // A file without the leftovers still gives the unknown view, without them.
    const plain = { ...example, signature: { ...example.signature, residuals: null } };
    const without = unknownView(plain, null);
    equal(without.has_residuals, false, "has_residuals without leftovers:");
    assert(without.genes.every((g) => g.mean_residual === null) && !("residual" in geneView(plain, null, "LTF")), "leftovers without unkn_bulk_err");
});

test("keeps only the needed leftovers of a large result", async () => {
    const full = example.signature.residuals;
    const saved = limits.residualValues;
    limits.residualValues = 100;
    let part;
    try {
        part = (await readResult(EXAMPLE_RESULT, "finotello_hao.rect.h5")).signature.residuals;
    } finally {
        limits.residualValues = saved;
    }
    equal(full.partial, false, "the example is kept whole:");
    equal(part.partial, true, "partial:");
    assert(part.genes.length < full.genes.length && part.genes.includes("LTF") && part.genes.includes("CD8A"), "keeps the unknown-content and marker genes");
    const n = part.genes.length, N = full.genes.length;
    for (const gene of ["LTF", "CD8A"]) {
        const j = part.genes.indexOf(gene), J = full.genes.indexOf(gene);
        const a = part.samples.map((_, i) => part.values[i * n + j]), b = full.samples.map((_, i) => full.values[i * N + J]);
        equal(a.join(), b.join(), `${gene} leftovers:`);
    }
});

test("the signature overview ranks each cell type's markers by specificity", () => {
    const groups = overviewGenes(example, 5);
    const { rows, columns, values } = example.signature.reference;
    equal(groups.map((g) => g.type).join(), example.cellTypes.filter((t) => t !== "Unknown").join(), "cell types in result order:");
    equal(groups[0].genes.join(), "LINC00926,MS4A1,CD22,VPREB3,PAX5", "B cells:");
    const n = columns.length;
    for (const { type, genes } of groups) {
        const markers = new Set(example.signature.markers.get(type));
        assert(genes.length === 5 && genes.every((g) => markers.has(g)), `${type}: five of its own markers`);
        // Independently: own CPM over the highest other, both + 1
        const own = columns.indexOf(type);
        const score = (g) => {
            const i = rows.indexOf(g);
            const other = Math.max(...columns.map((_, j) => (j === own ? 0 : values[i * n + j])));
            return (values[i * n + own] + 1) / (other + 1);
        };
        const best = [...markers].filter((g) => rows.includes(g)).map(score).sort((a, b) => b - a).slice(0, 5);
        equal(genes.map(score).map((v) => v.toFixed(6)).join(), best.map((v) => v.toFixed(6)).join(), `${type} scores:`);
    }
    assert(overviewGenes({ ...example, signature: null }, 5).length === 0, "no signature, no genes");
});

test("a large bulk table keeps the marker and unknown-content genes", () => {
    const needed = neededGenes(example);
    for (const genes of example.signature.markers.values()) assert(genes.every((g) => needed.has(g)), "every marker is kept");
    for (const g of unknownView(example, null).genes) assert(needed.has(g.gene), `unknown-content gene ${g.gene} is kept`);
    assert(needed.size < example.signature.reference.rows.length / 10, `only a few genes (${needed.size})`);
    return `${needed.size} genes`;
});

test("explorer without bulk data", () => {
    const view = cellTypeView(example, null, "T cells CD8");
    equal(view.has_bulk, false, "has_bulk:");
    assert(!("score" in view), "score without bulk");
    assert(view.genes.every((g) => !("r" in g)), "r without bulk");
});

test("explorer explains a result without signature", () => {
    assert(throws(() => cellTypeView({ ...example, signature: null }, null, "B cells"), /include_signature=False/), "no message");
});

function throws(fn, pattern) {
    try {
        fn();
    } catch (err) {
        return pattern.test(err.message);
    }
    return false;
}

// Bulk table ----------------------------------------------------------------------------------

const SAMPLES = ["S1", "S2", "S3"];

test("reads genes × samples and samples × genes alike", async () => {
    const a = await readBulk(text(",S1,S2,S3,extra\nCD8A,1,2,3,9\nMS4A1,0,5.5,,9\n"), "a.csv", SAMPLES);
    const b = await readBulk(text("sample\tCD8A\tMS4A1\nS3\t3\t\nother\t7\t7\nS1\t1\t0\nS2\t2\t5.5\n"), "b.tsv", SAMPLES);
    for (const t of [a, b]) {
        equal(t.genes.join(), "CD8A,MS4A1", "genes:");
        equal(Array.from(t.values.slice(0, 5)).join(), "1,2,3,0,5.5", "values:");
        assert(Number.isNaN(t.values[5]), "empty cell should be NaN");
    }
});

test("handles quotes, semicolons, BOM and duplicates", async () => {
    const t = await readBulk(text('﻿"gene";"S1";"S2";"S3"\n"HLA-A, B";1;2;3\nX;1;1;1\nX;2;2;2\n'), "c.csv", SAMPLES);
    equal(t.genes.join("|"), "HLA-A, B|X", "genes:");
    equal(t.duplicates, 1, "duplicates:");
    equal(Array.from(t.values.slice(3)).join(), "1,1,1", "first duplicate kept:");
});

test("reads the gzip-compressed example", async () => {
    if (typeof DecompressionStream === "undefined") return "skipped (Node < 18)";
    const t = await readBulk(EXAMPLE_BULK_GZ, "bulk.csv.gz", example.samples);
    equal(t.genes.length, 19423, "genes:");
});

test("explains bulk tables that don't fit", async () => {
    await rejects(readBulk(text("gene,A,B\nX,1,2\n"), "x.csv", SAMPLES), BulkError, /None of the result's samples were found/);
    await rejects(readBulk(text("gene,S1,S2\nX,1,2\n"), "x.csv", SAMPLES), BulkError, /missing from the table: “S3”/);
    await rejects(readBulk(text("gene,S1,S2,S3\nX,1,two,3\n"), "x.csv", SAMPLES), BulkError, /Non-numeric value “two” for gene “X”/);
    await rejects(readBulk(text("gene,S1,S2,S3\nX,1,2\n"), "x.csv", SAMPLES), BulkError, /Line 2 has 3 columns/);
    await rejects(readBulk(text("just one column\n"), "x.csv", SAMPLES), BulkError, /Could not find columns/);
    await rejects(readBulk(new Uint8Array([0xff, 0xfe, 0x00]), "x.csv", SAMPLES), BulkError, /not UTF-8/);
});

test("reads any line ending", async () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const t = await readBulk(text(["gene,S1,S2,S3", "X,1,2,3", "Y,4,5,6", ""].join(eol)), "x.csv", SAMPLES);
        equal(t.genes.join() + " " + Array.from(t.values).join(), "X,Y 1,2,3,4,5,6", `line ending ${JSON.stringify(eol)}:`);
    }
});

test("keeps only the needed genes of a large table and reads others on request", async () => {
    if (typeof Blob === "undefined" || typeof TextDecoderStream === "undefined") return "skipped (Node < 18)";
    const genes = Array.from({ length: 50 }, (_, g) => `G${g}`);
    const value = (g, j) => g * 10 + j;
    const byGene = [",S1,S2,S3,extra", ...genes.map((g, k) => `${g},${value(k, 0)},${value(k, 1)},${value(k, 2)},0`)].join("\n");
    const bySample = ["sample," + genes.join(","), ...SAMPLES.map((s, j) => `${s},${genes.map((_, k) => value(k, j)).join(",")}`), "other," + genes.map(() => 1).join(",")].join("\n");
    for (const [name, table] of [["genes × samples", byGene], ["samples × genes", bySample]]) {
        const blob = new Blob([table]);
        // Budget of 30 values = 10 genes × 3 samples: too small for all 50, so only the wanted ones.
        const t = await readBulkFile(blob, "x.csv", SAMPLES, { wanted: new Set(["G7", "G40", "NOPE"]), budget: 30 });
        equal(t.partial, true, `${name} partial:`);
        equal(t.geneCount, 50, `${name} gene count:`);
        equal(t.genes.join(), "G7,G40", `${name} kept genes:`);
        equal(Array.from(t.values).join(), "70,71,72,400,401,402", `${name} kept values:`);
        equal(Array.from(await readBulkGene(blob, SAMPLES, "G23", t.layout)).join(), "230,231,232", `${name} G23 on request:`);
        equal(await readBulkGene(blob, SAMPLES, "NOPE", t.layout), null, `${name} missing gene:`);
        const all = await readBulkFile(blob, "x.csv", SAMPLES, { wanted: new Set(["G7"]) });
        equal(all.partial, false, `${name} within the budget keeps every gene:`);
        equal(all.genes.length, 50, `${name} all genes:`);
    }
});

// Exports -------------------------------------------------------------------------------------

test("CSV export quotes text and leaves missing values empty", async () => {
    if (typeof Blob === "undefined") return "skipped (Node < 18)";
    const out = await csv(["gene", "value"], [["A,B", 1.5], ['say "hi"', null], ["C", NaN]]).text();
    equal(out, 'gene,value\n"A,B",1.5\n"say ""hi""",\nC,\n', "csv:");
});

// Page ----------------------------------------------------------------------------------------

test("the security policy allows the inline theme script and blocks other sites", async () => {
    const { createHash } = await import("node:crypto");
    const html = readFileSync(here("../public/index.html"), "utf8");
    const policy = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1];
    assert(policy, "no Content-Security-Policy in index.html");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    for (const body of scripts) {
        const hash = `'sha256-${createHash("sha256").update(body).digest("base64")}'`;
        assert(policy.includes(hash), `inline script not allowed: put ${hash} in script-src`);
    }
    assert(/connect-src 'self'(;|$)/.test(policy), "connect-src must stay 'self'");
    assert(/default-src 'self'/.test(policy) && /form-action 'none'/.test(policy), "default-src/form-action changed");
});

test("the version is the same in package.json, the page and the changelog", () => {
    const { version } = JSON.parse(readFileSync(here("../package.json"), "utf8"));
    const html = readFileSync(here("../public/index.html"), "utf8");
    assert(/^\d+\.\d+\.\d+$/.test(version), `package.json version ${version}`);
    assert(html.includes(`v${version} · <span data-commit>dev</span>`), `the footer doesn't show v${version} (with the commit placeholder the deploy fills in)`);
    assert(readFileSync(here("../CHANGELOG.md"), "utf8").includes(`## ${version} `), `CHANGELOG.md has no entry for ${version}`);
    return `v${version}`;
});

// Single-cell reader (sc-worker.js, run here without a worker) ------------------------------
//
// Expected values come from scanpy on the same files (scripts/make_sc_test_data.py).

const SC_EXPECTED = JSON.parse(readFileSync(here("expected/hao_sub_example_sc.json"), "utf8"));
const workerOut = [];
globalThis.self = { postMessage: (m) => workerOut.push(m) };
await import("../public/js/sc-worker.js");
const FileClass = globalThis.File ?? (await import("node:buffer")).File;  // undefined before Node 18.13

async function worker(message) {
    workerOut.length = 0;
    await globalThis.self.onmessage({ data: { id: 1, ...message } });
    return workerOut.filter((m) => m.type !== "progress").pop();
}

function scFile(path) {
    return new FileClass([readFileSync(here(path))], path.split("/").pop());
}

function close(a, b, message, tol = 1e-4) {
    if (!(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)))) throw new Error(`${message}: expected ${b}, got ${a}`);
}

function checkSummary(opened, expected, label) {
    const types = opened.categories;
    Object.entries(expected.cells).forEach(([t, n]) => equal(opened.cellCounts[types.indexOf(t)], n, `${label} cells of ${t}`));
    const n = opened.genes.length;
    Object.entries(expected.genes).forEach(([gene, perType]) => {
        const g = opened.genes.indexOf(gene);
        assert(g >= 0, `${label}: ${gene} missing`);
        types.forEach((t, c) => {
            close(opened.mean[c * n + g], perType[t].mean, `${label} ${gene} mean in ${t}`);
            close(opened.fraction[c * n + g], perType[t].fraction, `${label} ${gene} fraction in ${t}`);
        });
    });
}

async function checkGene(gene, expected, label) {
    const msg = await worker({ type: "gene", gene });
    equal(msg.cells.length, expected._count, `${label} ${gene} expressing cells`);
    expected._cells.forEach((cell, k) => {
        equal(msg.cells[k], cell, `${label} ${gene} cell ${k}`);
        close(msg.values[k], expected._values[k], `${label} ${gene} value ${k}`);
    });
}

test("reads the single-cell example like scanpy", async () => {
    if (!FileClass) return "skipped (Node < 18.13)";
    const e = SC_EXPECTED.example;
    const opened = await worker({ type: "open", file: scFile("../public/example/hao_sub_example.h5ad"), cellTypes: ["T cells CD8", "B cells"], genes: ["CD8A"] });
    equal(opened.type, "opened", opened.message);
    equal(opened.cells, e.shape[0], "cells");
    equal(opened.geneCount, e.shape[1], "genes");
    equal(opened.column, "cell_type", "guessed cell-type column");
    equal(opened.layout, "csr", "layout");
    equal(opened.normalised, "log1p(counts per 10,000)", "normalisation");
    e.umap_first.forEach(([x, y], i) => { close(opened.umap[2 * i], x, "umap x"); close(opened.umap[2 * i + 1], y, "umap y"); });
    checkSummary(opened, e, "example");
    equal(opened.tracked.CD8A.cells.length, e.genes.CD8A._count, "tracked CD8A cells");
    await checkGene("MS4A1", e.genes.MS4A1, "example");  // not tracked: one more pass
    return `${opened.cells} cells`;
});

test("reads CSC counts with a plain string cell-type column", async () => {
    if (!FileClass) return "skipped (Node < 18.13)";
    const opened = await worker({ type: "open", file: scFile("fixtures/sc_small_csc.h5ad"), cellTypeColumn: "cell_type" });
    equal(opened.type, "opened", opened.message);
    equal(opened.layout, "csc", "layout");
    equal(opened.umap, null, "no UMAP");
    checkSummary(opened, SC_EXPECTED.csc, "csc");
    await checkGene("LYZ", SC_EXPECTED.csc.genes.LYZ, "csc");
});

test("uses dense log-normalised values as stored", async () => {
    if (!FileClass) return "skipped (Node < 18.13)";
    const opened = await worker({ type: "open", file: scFile("fixtures/sc_small_dense.h5ad"), cellTypes: ["Monocytes"] });
    equal(opened.type, "opened", opened.message);
    equal(opened.layout, "dense", "layout");
    equal(opened.normalised, "as stored", "normalisation");
    equal(opened.column, "cell_type", "guessed column");
    checkSummary(opened, SC_EXPECTED.dense, "dense");
    await checkGene("NKG7", SC_EXPECTED.dense.genes.NKG7, "dense");
});

test("explains single-cell files it can't read", async () => {
    if (!FileClass) return "skipped (Node < 18.13)";
    let msg = await worker({ type: "open", file: new FileClass([text("gene,a\nX,1\n")], "table.h5ad") });
    equal(msg.type, "error", "csv");
    assert(/not an HDF5 file/.test(msg.message), msg.message);
    msg = await worker({ type: "open", file: new FileClass([EXAMPLE_RESULT], "result.h5ad") });
    equal(msg.type, "error", "rectangle result");
    assert(/not an AnnData/.test(msg.message), msg.message);
    msg = await worker({ type: "open", file: scFile("fixtures/sc_small_csc.h5ad"), cellTypes: ["no such type"] });
    equal(msg.type, "opened", "without a matching column it still opens");
    equal(msg.column, null, "no column guessed");
    equal(msg.mean, null, "no summary without cell types");
});

// Run -----------------------------------------------------------------------------------------

let failed = 0;
for (const { name, fn } of tests) {
    try {
        const note = await fn();
        console.log(`  ok    ${name}${typeof note === "string" ? ` – ${note}` : ""}`);
    } catch (err) {
        failed++;
        console.log(`  FAIL  ${name}\n        ${String(err.message).replace(/\n/g, "\n        ")}`);
    }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
