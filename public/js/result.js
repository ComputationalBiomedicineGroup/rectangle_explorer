/* Reading a Rectangle result file (.rect.h5, written by rectanglepy.write_result) in the browser.

   Layout (format "rectangle-result", version 1):
     attrs: format, format_version, rectanglepy_version, created
     estimations   matrix: samples × cell types (+ "Unknown")
     parameters    JSON string (optional)
     signature/    marker_genes_per_cell_type (label-lists), pseudobulk_sig_cpm (matrix),
                   bias_factors (vector), unkn_gene_corr (matrix), … (optional)

   The file is read with h5wasm (HDF5 compiled to WebAssembly) from memory: it never
   leaves the computer. Only the parts the explorer needs are kept; the file is then
   released. Errors are thrown as ResultError with a message that can be shown as is. */

// h5wasm (about 4 MB) is loaded on demand, so the page responds before it has arrived.
let h5wasm = null;
let loading = null;

/** Load h5wasm; called early in the background by app.js and awaited before reading a file. */
export function loadHDF5() {
    loading ??= import("./vendor/h5wasm/hdf5_hl.js").then(async (module) => {
        await module.ready;
        h5wasm = module;
        return module;
    });
    return loading;
}

export const FORMAT_NAME = "rectangle-result";
export const SUPPORTED_FORMAT_VERSIONS = ["1"];
const SUM_TOLERANCE = 0.01;
const MAX_CELL_TYPES = 100;

export class ResultError extends Error {}

let counter = 0;

/** Read a result file from its bytes (Uint8Array). Returns the analysis model used by the page. */
export async function readResult(bytes, filename) {
    if (!isHDF5(bytes)) throw new ResultError("This is not an HDF5 file. Please choose a Rectangle result (.rect.h5).");
    let Module;
    try {
        Module = await (await loadHDF5()).ready;
    } catch (err) {
        loading = null;  // allow a retry, e.g. after a dropped connection
        throw new ResultError("The HDF5 reader could not be loaded. Please check your connection and try again.");
    }
    const path = `/result-${++counter}.h5`;
    Module.FS.writeFile(path, bytes);
    let file;
    try {
        try {
            file = new h5wasm.File(path, "r");
            return read(file, filename, bytes.length);
        } catch (err) {
            if (err instanceof ResultError) throw err;
            console.error(err);
            throw new ResultError("The file could not be read as a Rectangle result. It may be damaged or incomplete.");
        }
    } finally {
        if (file) file.close();
        Module.FS.unlink(path);
    }
}

/** HDF5 signature at offset 0, 512, 1024, 2048, … (a user block can precede the superblock). */
function isHDF5(bytes) {
    const signature = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let offset = 0; offset + 8 <= bytes.length; offset = offset ? offset * 2 : 512) {
        if (signature.every((b, i) => bytes[offset + i] === b)) return true;
    }
    return false;
}

function read(file, filename, size) {
    const format = attr(file, "format");
    if (format !== FORMAT_NAME) {
        throw new ResultError('This HDF5 file is not a Rectangle result (missing format="rectangle-result").');
    }
    const version = attr(file, "format_version");
    if (!SUPPORTED_FORMAT_VERSIONS.includes(version)) {
        throw new ResultError(
            `Unsupported result format version "${version}" (supported: ${SUPPORTED_FORMAT_VERSIONS.join(", ")}). ` +
            "Please update rectanglepy or reload this page.");
    }
    const estimations = child(file, "estimations");
    if (!(estimations instanceof h5wasm.Group) || attr(estimations, "encoding") !== "matrix") {
        throw new ResultError('The file has no "estimations" table.');
    }
    const fractions = readFractions(estimations);

    const model = {
        filename,
        size,
        formatVersion: version,
        rectanglepyVersion: attr(file, "rectanglepy_version") || "",
        created: attr(file, "created") || "",
        parameters: readParameters(child(file, "parameters")),
        ...fractions,
        signature: null,
    };

    const sig = child(file, "signature");
    if (sig instanceof h5wasm.Group) model.signature = readSignature(sig);
    return model;
}

function readFractions(group) {
    const { rows: samples, columns: cellTypes, values } = matrix(group, "estimations");
    if (!cellTypes.length) throw new ResultError('"estimations" has no cell-type columns.');
    if (cellTypes.length > MAX_CELL_TYPES) throw new ResultError(`Too many cell types (max ${MAX_CELL_TYPES}).`);
    if (new Set(cellTypes).size !== cellTypes.length) throw new ResultError('"estimations" has duplicate cell-type names.');
    if (!samples.length) throw new ResultError('"estimations" has no samples.');
    if (new Set(samples).size !== samples.length) throw new ResultError('"estimations" has duplicate sample names.');

    const rows = samples.map((_, i) => Array.from(values.subarray(i * cellTypes.length, (i + 1) * cellTypes.length)));
    rows.forEach((row, i) => {
        if (!row.every(Number.isFinite)) throw new ResultError('"estimations" contains missing or infinite values.');
        if (row.some((v) => v < -1e-9)) throw new ResultError('"estimations" contains negative fractions.');
        const sum = row.reduce((a, b) => a + b, 0);
        if (Math.abs(sum - 1) > SUM_TOLERANCE) {
            throw new ResultError(`Fractions must sum to 1 per sample, but sample "${samples[i]}" sums to ${sum.toFixed(3)}.`);
        }
    });
    return { samples, cellTypes, fractions: rows };
}

function readSignature(sig) {
    const out = { markers: null, reference: null, bias: null, unknownCorr: null };
    // Each part is optional; a broken part is skipped rather than failing the whole file.
    const tryRead = (key, fn) => {
        const node = child(sig, key);
        if (!node) return null;
        try {
            return fn(node);
        } catch (err) {
            console.warn(`Could not read signature/${key}:`, err);
            return null;
        }
    };
    out.markers = tryRead("marker_genes_per_cell_type", labelLists);
    out.reference = tryRead("pseudobulk_sig_cpm", (g) => matrix(g, "pseudobulk_sig_cpm"));
    out.bias = tryRead("bias_factors", vector);
    out.unknownCorr = tryRead("unkn_gene_corr", (g) => matrix(g, "unkn_gene_corr"));
    return out;
}

function readParameters(dataset) {
    if (!(dataset instanceof h5wasm.Dataset)) return {};
    let parsed;
    try {
        parsed = JSON.parse(String(dataset.value));
    } catch (err) {
        return {};
    }
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? flatten(parsed) : {};
}

function flatten(object, prefix = "", depth = 0) {
    const out = {};
    Object.entries(object).slice(0, 100).forEach(([key, value]) => {
        key = prefix + String(key).slice(0, 100);
        if (value && typeof value === "object" && !Array.isArray(value)) {
            if (depth < 2) Object.assign(out, flatten(value, key + ".", depth + 1));
        } else if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
            out[key] = value;
        } else if (typeof value === "string") {
            out[key] = value.slice(0, 500);
        }
    });
    return out;
}

// Encodings (see rectanglepy.result_file) ------------------------------------------------

function matrix(group, what) {
    const rows = labels(child(group, "rows"));
    const columns = labels(child(group, "columns"));
    const dataset = child(group, "values");
    if (!(dataset instanceof h5wasm.Dataset)) throw new ResultError(`"${what}" has no values.`);
    const shape = dataset.shape;
    if (shape.length !== 2 || shape[0] !== rows.length || shape[1] !== columns.length) {
        throw new ResultError(`"${what}" has the wrong shape.`);
    }
    return { rows, columns, values: numbers(dataset.value) };
}

function vector(group) {
    return { index: labels(child(group, "index")), values: numbers(child(group, "values").value) };
}

function labelLists(group) {
    const names = labels(child(group, "names"));
    const items = labels(child(group, "items"));
    const counts = Array.from(child(group, "counts").value, Number);
    if (counts.length !== names.length || counts.reduce((a, b) => a + b, 0) !== items.length) {
        throw new ResultError("A gene list in the signature is inconsistent.");
    }
    const out = new Map();
    let start = 0;
    names.forEach((name, i) => {
        out.set(name, items.slice(start, start + counts[i]));
        start += counts[i];
    });
    return out;
}

function labels(dataset) {
    if (!(dataset instanceof h5wasm.Dataset)) throw new ResultError("Labels are missing.");
    const value = dataset.value;
    return Array.from(value, (x) => String(x));  // strings, numbers and BigInts alike
}

function numbers(value) {
    if (value instanceof Float64Array) return value;
    return Float64Array.from(value, Number);
}

function child(group, name) {
    return group.keys().includes(name) ? group.get(name) : null;
}

function attr(node, name) {
    const a = node.attrs[name];
    if (!a) return null;
    const v = a.value;
    return Array.isArray(v) ? String(v[0]) : String(v);
}
