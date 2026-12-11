/* Reading the bulk expression table the deconvolution was run on (same rules as the web app's bulk_file.py).

   CSV, TSV or semicolon-separated, optionally gzip-compressed, in either orientation:
     genes × samples        samples × genes
     ,S1,S2,S3              ,GENE1,GENE2
     GENE1,0.5,1.2,0        S1,0.5,3.1
   Every sample of the result must be present (extra samples are ignored). The table is
   kept in memory as genes × samples in the result's sample order. Errors are thrown as
   BulkError with a message that can be shown as is. */

export const MAX_GENES = 100_000;
const DELIMITERS = ["\t", ",", ";"];

export class BulkError extends Error {}

/** Parse a bulk table from its bytes for the given samples. */
export async function readBulk(bytes, filename, samples) {
    const text = await decode(bytes);
    const lines = splitLines(text);
    const firstIndex = lines.findIndex((l) => l.trim());
    if (firstIndex < 0) throw new BulkError("The file is empty.");
    const first = lines[firstIndex];
    const delimiter = DELIMITERS.reduce((best, d) => (count(first, d) > count(first, best) ? d : best));
    if (!count(first, delimiter)) throw new BulkError("Could not find columns. Please use a comma- or tab-separated table.");

    const header = parseRow(first, delimiter);
    const columns = header.slice(1).map((c) => c.trim());
    const body = lines.slice(firstIndex + 1);
    const columnSet = new Set(columns);
    const wanted = new Set(samples);
    let result;
    if (samples.every((s) => columnSet.has(s))) {
        result = genesBySamples(body, delimiter, columns, samples, firstIndex + 2);
    } else if (samples.some((s) => columnSet.has(s))) {
        missing(samples.filter((s) => !columnSet.has(s)));
    } else {
        result = samplesByGenes(body, delimiter, columns, samples, wanted, firstIndex + 2);
    }
    return { filename, size: bytes.length, ...result };
}

async function decode(bytes) {
    let data = bytes;
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        if (typeof DecompressionStream === "undefined") {
            throw new BulkError("This browser can't read .gz files. Please unpack the table first.");
        }
        try {
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
            data = new Uint8Array(await new Response(stream).arrayBuffer());
        } catch (err) {
            throw new BulkError("The file could not be read. Please use a CSV or TSV table (optionally .gz).");
        }
    }
    try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data);
    } catch (err) {
        throw new BulkError("The file is not UTF-8 text. Please use a CSV or TSV table.");
    }
}

function genesBySamples(lines, delimiter, columns, samples, firstLine) {
    if (new Set(columns).size !== columns.length) throw new BulkError("The header has duplicate sample names.");
    const width = columns.length + 1;
    const index = samples.map((s) => columns.indexOf(s) + 1);
    const genes = [];
    const seen = new Set();
    let duplicates = 0;
    const chunks = [];
    lines.forEach((line, k) => {
        if (!line.trim()) return;
        const row = parseRow(line, delimiter);
        if (row.length !== width) throw new BulkError(`Line ${firstLine + k} has ${row.length} columns, but the header has ${width}.`);
        const gene = row[0].trim();
        if (!gene) return;
        if (seen.has(gene)) {
            duplicates += 1;
            return;
        }
        seen.add(gene);
        if (genes.length >= MAX_GENES) throw new BulkError(`Too many genes (max ${MAX_GENES.toLocaleString("en")}).`);
        genes.push(gene);
        chunks.push(numbers(index.map((i) => row[i]), `gene “${gene.slice(0, 50)}”`));
    });
    if (!genes.length) throw new BulkError("The table has no genes.");
    const values = new Float32Array(genes.length * samples.length);
    chunks.forEach((row, g) => values.set(row, g * samples.length));
    return { genes, values, duplicates };
}

function samplesByGenes(lines, delimiter, columns, samples, wanted, firstLine) {
    const found = new Map();
    lines.forEach((line, k) => {
        if (!line.trim()) return;
        // Only rows of wanted samples are parsed in full.
        const cut = line.indexOf(delimiter);
        const name = parseRow(cut < 0 ? line : line.slice(0, cut), delimiter)[0].trim();
        if (!wanted.has(name)) return;
        if (found.has(name)) throw new BulkError(`Sample “${name.slice(0, 50)}” appears twice.`);
        const row = parseRow(line, delimiter);
        if (row.length !== columns.length + 1) {
            throw new BulkError(`Line ${firstLine + k} has ${row.length} columns, but the header has ${columns.length + 1}.`);
        }
        found.set(name, numbers(row.slice(1), `sample “${name.slice(0, 50)}”`));
    });
    const absent = samples.filter((s) => !found.has(s));
    if (absent.length === samples.length) {
        throw new BulkError(
            "None of the result's samples were found, neither as column names nor in the first column. " +
            `Expected sample names like “${samples[0].slice(0, 50)}”.`);
    }
    if (absent.length) missing(absent);
    if (columns.length > MAX_GENES) throw new BulkError(`Too many genes (max ${MAX_GENES.toLocaleString("en")}).`);

    const keep = [];
    const seen = new Set();
    let duplicates = 0;
    columns.forEach((gene, i) => {
        if (!gene) return;
        if (seen.has(gene)) {
            duplicates += 1;
            return;
        }
        seen.add(gene);
        keep.push(i);
    });
    if (!keep.length) throw new BulkError("The table has no genes.");
    const n = samples.length;
    const values = new Float32Array(keep.length * n);
    samples.forEach((s, j) => {
        const row = found.get(s);
        keep.forEach((i, g) => { values[g * n + j] = row[i]; });
    });
    return { genes: keep.map((i) => columns[i]), values, duplicates };
}

function missing(names) {
    const shown = names.slice(0, 5).map((s) => `“${s.slice(0, 50)}”`).join(", ");
    const more = names.length > 5 ? ` and ${names.length - 5} more` : "";
    throw new BulkError(`These samples of the result are missing from the table: ${shown}${more}.`);
}

function numbers(cells, where) {
    const out = new Float64Array(cells.length);
    cells.forEach((cell, i) => {
        const c = cell.trim();
        if (!c) {
            out[i] = NaN;
            return;
        }
        const v = Number(c);
        if (Number.isNaN(v) && !/^[+-]?nan$/i.test(c)) throw new BulkError(`Non-numeric value “${c.slice(0, 20)}” for ${where}.`);
        if (!Number.isFinite(v) && !Number.isNaN(v)) throw new BulkError(`Infinite value for ${where}.`);
        out[i] = v;
    });
    return out;
}

// Text helpers ----------------------------------------------------------------------------

function splitLines(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return text.split(/\r\n|\n|\r/);
}

function count(line, ch) {
    let n = 0;
    for (let i = line.indexOf(ch); i >= 0; i = line.indexOf(ch, i + 1)) n += 1;
    return n;
}

/** Split one line into fields, honouring double quotes ("a,b" and "" for a quote). */
function parseRow(line, delimiter) {
    if (line.indexOf('"') < 0) return line.split(delimiter);
    const out = [];
    let field = "", quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
            if (ch === '"' && line[i + 1] === '"') { field += '"'; i++; }
            else if (ch === '"') quoted = false;
            else field += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === delimiter) { out.push(field); field = ""; }
        else field += ch;
    }
    out.push(field);
    return out;
}
