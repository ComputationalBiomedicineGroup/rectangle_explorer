/* Reading the bulk expression table the deconvolution was run on (same rules as the web app's bulk_file.py).

   CSV, TSV or semicolon-separated, optionally gzip-compressed, in either orientation:
     genes × samples        samples × genes
     ,S1,S2,S3              ,GENE1,GENE2
     GENE1,0.5,1.2,0        S1,0.5,3.1
   Every sample of the result must be present (extra samples are ignored). The table is
   kept in memory as genes × samples in the result's sample order. Errors are thrown as
   BulkError with a message that can be shown as is. */

export const MAX_GENES = 100_000;
// Values kept in memory (as 32-bit floats, so 4 bytes each). Above this, only the genes the
// explorer needs up front are kept (the `wanted` option); others are read again on lookup.
export const MAX_KEPT_VALUES = 30_000_000;
const DELIMITERS = ["\t", ",", ";"];

export class BulkError extends Error {}

/** Parse a bulk table from its bytes for the given samples (small files, tests). */
export async function readBulk(bytes, filename, samples, options = {}) {
    const bulk = await readBulkFile(new Blob([bytes]), filename, samples, options);
    return { ...bulk, size: bytes.length };
}

/** Parse a bulk table from a File or Blob, reading it as a stream: the whole text is never
    held in memory, so tables of several GB (e.g. TCGA) work.

    options.wanted: genes to keep in any case (a Set). If keeping every gene would exceed
    `budget` values, only these are kept and the result has `partial: true`; readBulkGene reads
    any other gene from the file again. Without `wanted`, every gene is kept.
    options.onProgress(fraction): progress through the (compressed) file. */
export async function readBulkFile(blob, filename, samples, { wanted = null, budget = MAX_KEPT_VALUES, onProgress = null } = {}) {
    const reader = lines(await textStream(blob, onProgress));
    const { line: first, number: firstNumber } = await firstLine(reader);
    const delimiter = DELIMITERS.reduce((best, d) => (count(first, d) > count(first, best) ? d : best));
    if (!count(first, delimiter)) throw new BulkError("Could not find columns. Please use a comma- or tab-separated table.");

    const header = parseRow(first, delimiter);
    const columns = header.slice(1).map((c) => c.trim());
    const columnSet = new Set(columns);
    const layout = { delimiter, columns, orientation: null };
    let result;
    if (samples.every((s) => columnSet.has(s))) {
        layout.orientation = "genes";
        result = await genesBySamples(reader, layout, samples, firstNumber + 1, wanted, budget);
    } else if (samples.some((s) => columnSet.has(s))) {
        missing(samples.filter((s) => !columnSet.has(s)));
    } else {
        layout.orientation = "samples";
        result = await samplesByGenes(reader, layout, samples, firstNumber + 1, wanted, budget);
    }
    if (onProgress) onProgress(1);
    return { filename, size: blob.size, layout, ...result };
}

/** Read one gene from the file again (for a table kept only in part). Returns its values in
    the order of `samples`, or null if the table has no such gene. */
export async function readBulkGene(blob, samples, gene, layout) {
    const reader = lines(await textStream(blob, null));
    await firstLine(reader);
    const { delimiter, columns } = layout;
    if (layout.orientation === "genes") {
        const index = samples.map((s) => columns.indexOf(s) + 1);
        for await (const { line } of reader) {
            if (!line.trim() || firstField(line, delimiter) !== gene) continue;
            return numbers(index.map((i) => parseRow(line, delimiter)[i]), `gene “${gene.slice(0, 50)}”`);
        }
        return null;
    }
    const col = columns.indexOf(gene);
    if (col < 0) return null;
    const position = new Map(samples.map((s, j) => [s, j]));
    const out = new Float64Array(samples.length).fill(NaN);
    for await (const { line } of reader) {
        if (!line.trim()) continue;
        const j = position.get(firstField(line, delimiter));
        if (j === undefined) continue;
        out[j] = numbers([parseRow(line, delimiter)[col + 1] ?? ""], `sample “${samples[j].slice(0, 50)}”`)[0];
    }
    return out;
}

async function genesBySamples(reader, layout, samples, firstNumber, wanted, budget) {
    const { delimiter, columns } = layout;
    if (new Set(columns).size !== columns.length) throw new BulkError("The header has duplicate sample names.");
    const width = columns.length + 1;
    const index = samples.map((s) => columns.indexOf(s) + 1);
    const genes = [], rows = [], seen = new Set();
    let duplicates = 0, partial = false, keptOther = 0;
    for await (const { line, number } of reader) {
        if (!line.trim()) continue;
        const gene = firstField(line, delimiter);
        if (!gene) continue;
        if (seen.has(gene)) {
            duplicates += 1;
            continue;
        }
        seen.add(gene);
        if (seen.size > MAX_GENES) throw new BulkError(`Too many genes (max ${MAX_GENES.toLocaleString("en")}).`);
        const must = !wanted || wanted.has(gene);
        // Rows that won't be kept are only checked for their number of columns.
        if (!must && partial) {
            if (count(line, delimiter) + 1 !== width && line.indexOf('"') < 0) columnError(number, count(line, delimiter) + 1, width);
            continue;
        }
        const row = parseRow(line, delimiter);
        if (row.length !== width) columnError(number, row.length, width);
        genes.push(gene);
        rows.push(Float32Array.from(numbers(index.map((i) => row[i]), `gene “${gene.slice(0, 50)}”`)));
        if (!must) keptOther += 1;
        if (wanted && !partial && genes.length * samples.length > budget) {
            // Too large to keep: from here on only the wanted genes, and drop the others kept so far.
            partial = true;
            for (let k = genes.length - 1; k >= 0 && keptOther; k--) {
                if (!wanted.has(genes[k])) { genes.splice(k, 1); rows.splice(k, 1); keptOther -= 1; }
            }
        }
    }
    if (!seen.size) throw new BulkError("The table has no genes.");
    const values = new Float32Array(genes.length * samples.length);
    rows.forEach((row, g) => values.set(row, g * samples.length));
    return { genes, values, duplicates, partial, geneCount: seen.size };
}

async function samplesByGenes(reader, layout, samples, firstNumber, wanted, budget) {
    const { delimiter, columns } = layout;
    if (columns.length > MAX_GENES) throw new BulkError(`Too many genes (max ${MAX_GENES.toLocaleString("en")}).`);
    const keepAll = [], seen = new Set();
    let duplicates = 0;
    columns.forEach((gene, i) => {
        if (!gene) return;
        if (seen.has(gene)) {
            duplicates += 1;
            return;
        }
        seen.add(gene);
        keepAll.push(i);
    });
    if (!keepAll.length) throw new BulkError("The table has no genes.");
    const partial = Boolean(wanted) && keepAll.length * samples.length > budget;
    const keep = partial ? keepAll.filter((i) => wanted.has(columns[i])) : keepAll;

    const position = new Map(samples.map((s, j) => [s, j]));
    const n = samples.length;
    const values = new Float32Array(keep.length * n);
    const found = new Set();
    for await (const { line, number } of reader) {
        if (!line.trim()) continue;
        // Only rows of wanted samples are parsed in full.
        const name = firstField(line, delimiter);
        const j = position.get(name);
        if (j === undefined) continue;
        if (found.has(name)) throw new BulkError(`Sample “${name.slice(0, 50)}” appears twice.`);
        found.add(name);
        const row = parseRow(line, delimiter);
        if (row.length !== columns.length + 1) columnError(number, row.length, columns.length + 1);
        const parsed = numbers(keep.map((i) => row[i + 1]), `sample “${name.slice(0, 50)}”`);
        parsed.forEach((v, g) => { values[g * n + j] = v; });
    }
    const absent = samples.filter((s) => !found.has(s));
    if (absent.length === samples.length) {
        throw new BulkError(
            "None of the result's samples were found, neither as column names nor in the first column. " +
            `Expected sample names like “${samples[0].slice(0, 50)}”.`);
    }
    if (absent.length) missing(absent);
    return { genes: keep.map((i) => columns[i]), values, duplicates, partial, geneCount: keepAll.length };
}

function columnError(number, got, width) {
    throw new BulkError(`Line ${number} has ${got} columns, but the header has ${width}.`);
}

// Streaming --------------------------------------------------------------------------------

/** The file as a stream of text: gunzipped if needed, decoded as UTF-8 (strictly). */
async function textStream(blob, onProgress) {
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    let stream = blob.stream();
    if (onProgress) {
        let read = 0;
        const total = blob.size || 1;
        stream = stream.pipeThrough(new TransformStream({
            transform(chunk, controller) {
                read += chunk.byteLength;
                onProgress(Math.min(1, read / total));
                controller.enqueue(chunk);
            },
        }));
    }
    if (head[0] === 0x1f && head[1] === 0x8b) {
        if (typeof DecompressionStream === "undefined") throw new BulkError("This browser can't read .gz files. Please unpack the table first.");
        stream = stream.pipeThrough(new DecompressionStream("gzip"));
    }
    return stream.pipeThrough(new TextDecoderStream("utf-8", { fatal: true }));
}

/** Lines of a text stream with their 1-based numbers; any line ending (\n, \r\n, \r). */
async function* lines(stream) {
    const reader = stream.getReader();
    let rest = "", number = 0, first = true, finished = false;
    try {
        for (;;) {
            let chunk;
            try {
                chunk = await reader.read();
            } catch (err) {
                throw new BulkError(err instanceof TypeError && /decod|encod/i.test(err.message)
                    ? "The file is not UTF-8 text. Please use a CSV or TSV table."
                    : "The file could not be read. Please use a CSV or TSV table (optionally .gz).");
            }
            if (chunk.done) break;
            let text = rest + chunk.value;
            if (first && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
            first = false;
            let start = 0;
            for (let i = 0; i < text.length; i++) {
                const c = text.charCodeAt(i);
                if (c !== 10 && c !== 13) continue;
                if (c === 13 && i + 1 === text.length) break;  // \r at the end: wait for a possible \n
                number += 1;
                yield { line: text.slice(start, i), number };
                if (c === 13 && text.charCodeAt(i + 1) === 10) i += 1;
                start = i + 1;
            }
            rest = text.slice(start);
        }
        finished = true;
        if (rest.length) {
            number += 1;
            yield { line: rest.replace(/\r$/, ""), number };
        }
    } finally {
        // Stopped early (a gene was found, or an error): stop reading and unpacking the file.
        if (!finished) reader.cancel().catch(() => {});
        else reader.releaseLock();
    }
}

/** The first non-empty line. Uses next() rather than for-await, which would close the reader. */
async function firstLine(reader) {
    for (;;) {
        const { value, done } = await reader.next();
        if (done) throw new BulkError("The file is empty.");
        if (value.line.trim()) return value;
    }
}

/** The first field of a line (the gene or sample name), trimmed. */
function firstField(line, delimiter) {
    const cut = line.indexOf(delimiter);
    return parseRow(cut < 0 ? line : line.slice(0, cut), delimiter)[0].trim();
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
