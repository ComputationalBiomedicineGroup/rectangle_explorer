/* Data for the explorer, computed in the browser (port of the web app's analyses/explore.py).

   Every function takes the loaded result (result.js) and bulk table (bulk.js, or null) and
   returns the same JSON-like objects the explorer charts use. ExploreError carries a message
   that can be shown as is. */

export const MAX_MARKERS = 200;
export const MAX_UNKNOWN_GENES = 40;

export class ExploreError extends Error {}

/** A cell type's marker genes: reference expression across cell types and, with bulk data,
    how their bulk expression follows the cell type's estimated fraction. */
export function cellTypeView(result, bulk, cellType) {
    if (!result.cellTypes.includes(cellType) || cellType === "Unknown") throw new ExploreError("Unknown cell type.");
    const sig = signature(result);
    if (!sig.markers || !sig.reference) throw new ExploreError("The signature has no marker genes or reference expression.");
    let markers = sig.markers.get(cellType);
    if (!markers) throw new ExploreError(`The signature has no marker genes for “${cellType}”.`);
    const ref = reference(sig);
    const types = ref.columns;
    const own = types.indexOf(cellType);
    if (own < 0) throw new ExploreError(`“${cellType}” is not in the signature's reference.`);
    markers = [...new Set(markers)].filter((g) => ref.row.has(g));
    const otherTypes = types.filter((t) => t !== cellType);

    let rows = markers.map((gene) => {
        const values = ref.get(gene);
        const others = values.filter((_, j) => j !== own);
        let runnerUp = null, best = -Infinity;
        others.forEach((v, j) => { if (v > best) { best = v; runnerUp = j; } });  // first maximum, like argmax
        const maxOther = others.length ? Math.max(...others) : 0;
        return {
            gene,
            cpm: values,
            log2_fc: finite(Math.log2((values[own] + 1) / (maxOther + 1))),
            runner_up: runnerUp === null ? null : otherTypes[runnerUp],
        };
    });
    rows.sort((a, b) => (b.log2_fc ?? -Infinity) - (a.log2_fc ?? -Infinity));
    rows = rows.slice(0, MAX_MARKERS);

    const biasIndex = sig.bias ? sig.bias.index.indexOf(cellType) : -1;
    const out = {
        cell_type: cellType,
        reference_cell_types: types,
        bias_factor: biasIndex >= 0 ? finite(sig.bias.values[biasIndex]) : null,
        marker_count: markers.length,
        genes: rows,
        has_bulk: Boolean(bulk),
    };
    if (bulk) {
        const fraction = fractionsOf(result, cellType);
        const found = [];
        rows.forEach((r) => {
            const values = bulkRow(bulk, r.gene);
            if (!values) {
                r.r = null;
                return;
            }
            const logged = log(values);
            r.r = pearson(logged, fraction);
            found.push(logged);
        });
        const score = markerScore(found);
        out.score = score;
        out.score_r = score ? pearson(score, fraction) : null;
        out.genes_in_bulk = found.length;
    }
    return out;
}

/** One gene: reference expression per cell type, which cell types use it as a marker,
    its bulk expression per sample and its correlation with the unknown content. */
export function geneView(result, bulk, gene) {
    gene = gene.trim();
    const out = { gene, samples: result.samples };
    const sig = result.signature;
    if (sig) {
        if (sig.reference) {
            const ref = reference(sig);
            if (ref.row.has(gene)) {
                out.reference_cell_types = ref.columns;
                out.cpm = ref.get(gene);
            }
        }
        out.marker_of = sig.markers ? [...sig.markers].filter(([, genes]) => genes.includes(gene)).map(([t]) => t) : [];
        if (sig.unknownCorr) {
            const i = sig.unknownCorr.rows.indexOf(gene);
            if (i >= 0) {
                const n = sig.unknownCorr.columns.length;
                out.unknown_corr = Object.fromEntries(sig.unknownCorr.columns.map((c, j) => [c, finite(sig.unknownCorr.values[i * n + j])]));
            }
        }
        const residual = residualsOf(result, gene);
        if (residual) out.residual = residual;
    }
    if (bulk) {
        const values = bulkRow(bulk, gene);
        if (values) {
            out.bulk = Array.from(values, finite);
            out.bulk_log2 = Array.from(log(values), finite);
        }
    }
    if (!out.cpm && !out.bulk) throw new ExploreError(`“${gene}” is neither in the signature's reference nor in the bulk expression.`);
    return out;
}

/** Genes whose reconstruction error, or expression, best follows the estimated unknown content,
    ranked by the correlation with the error as rectanglepy computed it (unkn_gene_corr), with
    their reference expression and, if the file has them, their mean leftover per sample. */
export function unknownView(result, bulk) {
    if (!result.cellTypes.includes("Unknown")) throw new ExploreError("This result has no unknown content estimate.");
    const sig = signature(result);
    if (!sig.unknownCorr) throw new ExploreError("The result file has no unknown-content gene correlations.");
    const { rows: genes, columns, values } = sig.unknownCorr;
    const e = columns.indexOf("corr_err"), x = columns.indexOf("corr_expr");
    if (e < 0 || x < 0) throw new ExploreError("The unknown-content gene correlations are incomplete.");
    const n = columns.length;
    const order = topUnknown(sig.unknownCorr, e);
    const ref = sig.reference ? reference(sig) : null;
    return {
        has_bulk: Boolean(bulk),
        has_residuals: Boolean(sig.residuals),
        reference_cell_types: ref ? ref.columns : [],
        genes: order.map((i) => {
            const gene = genes[i];
            const residual = residualsOf(result, gene);
            const ok = residual ? residual.filter(Number.isFinite) : [];
            return {
                gene,
                corr_err: finite(values[i * n + e]),
                corr_expr: finite(values[i * n + x]),
                cpm: ref && ref.row.has(gene) ? ref.get(gene) : null,
                mean_residual: ok.length ? finite(mean(ok)) : null,
            };
        }),
    };
}

export function fractionsOf(result, cellType) {
    const j = result.cellTypes.indexOf(cellType);
    return result.fractions.map((row) => row[j]);
}

// Reading --------------------------------------------------------------------------------

function signature(result) {
    if (!result.signature) {
        throw new ExploreError(
            "The result file has no signature (it was saved with include_signature=False). " +
            "Open a file saved with the signature to explore it.");
    }
    return result.signature;
}

/** Reference expression with a gene index, built once per result. */
function reference(sig) {
    if (!sig.referenceIndex) {
        const { rows, columns, values } = sig.reference;
        const row = new Map();
        rows.forEach((g, i) => { if (!row.has(g)) row.set(g, i); });
        const n = columns.length;
        sig.referenceIndex = { row, columns, get: (g) => Array.from(values.subarray(row.get(g) * n, (row.get(g) + 1) * n), finite) };
    }
    return sig.referenceIndex;
}

/** Rows of unkn_gene_corr with the strongest link to the unknown content (corr_err), best first. */
function topUnknown({ rows, columns, values }, e) {
    const n = columns.length;
    return rows.map((_, i) => i)
        .filter((i) => Number.isFinite(values[i * n + e]))
        .sort((a, b) => values[b * n + e] - values[a * n + e])
        .slice(0, MAX_UNKNOWN_GENES);
}

/** The genes the views need from the bulk table up front: the marker genes and the genes
    shown for the unknown content. Others are only looked up on request (a gene's page). */
export function neededGenes(result) {
    const out = new Set();
    const sig = result.signature;
    if (!sig) return out;
    if (sig.markers) for (const genes of sig.markers.values()) genes.forEach((g) => out.add(g));
    const e = sig.unknownCorr ? sig.unknownCorr.columns.indexOf("corr_err") : -1;
    if (e >= 0) topUnknown(sig.unknownCorr, e).forEach((i) => out.add(sig.unknownCorr.rows[i]));
    return out;
}

/** A gene's leftover (bulk minus reconstructed) per sample, in the order of result.samples. */
function residualsOf(result, gene) {
    const res = result.signature && result.signature.residuals;
    if (!res) return null;
    if (!res.index) {
        res.index = new Map();
        res.genes.forEach((g, j) => { if (!res.index.has(g)) res.index.set(g, j); });
        const row = new Map(res.samples.map((s, i) => [s, i]));
        res.order = result.samples.map((s) => (row.has(s) ? row.get(s) : -1));
    }
    const j = res.index.get(gene);
    if (j === undefined) return null;
    const n = res.genes.length;
    const values = res.order.map((i) => (i < 0 ? null : finite(res.values[i * n + j])));
    return values.some((v) => v !== null) ? values : null;
}

function bulkRow(bulk, gene) {
    // Genes read from the file on request (a large table kept only in part, see bulk.js)
    if (bulk.extra && bulk.extra.has(gene)) return bulk.extra.get(gene);
    if (!bulk.index) {
        bulk.index = new Map();
        bulk.genes.forEach((g, i) => bulk.index.set(g, i));
    }
    const i = bulk.index.get(gene);
    if (i === undefined) return null;
    const n = bulk.values.length / bulk.genes.length;
    return Float64Array.from(bulk.values.subarray(i * n, (i + 1) * n));
}

// Statistics (as in explore.py) ----------------------------------------------------------

/** log2(x + 1) for non-negative data; data with negative values is taken as already logged. */
export function log(values) {
    let min = 0;
    values.forEach((v) => { if (v < min) min = v; });
    return min >= 0 ? Array.from(values, (v) => Math.log2(v + 1)) : Array.from(values);
}

export function pearson(x, y) {
    const pairs = [];
    for (let i = 0; i < x.length; i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i])) pairs.push([x[i], y[i]]);
    if (pairs.length < 3) return null;
    const mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]));
    let sxy = 0, sxx = 0, syy = 0;
    pairs.forEach(([a, b]) => { sxy += (a - mx) * (b - my); sxx += (a - mx) ** 2; syy += (b - my) ** 2; });
    return sxx > 0 && syy > 0 ? finite(sxy / Math.sqrt(sxx * syy)) : null;
}

/** Mean z-score of the marker genes per sample (genes without variation are skipped). */
function markerScore(rows) {
    const z = [];
    rows.forEach((r) => {
        const ok = r.filter(Number.isFinite);
        const m = mean(ok);
        const sd = Math.sqrt(mean(ok.map((v) => (v - m) ** 2)));
        if (sd > 0) z.push(r.map((v) => (Number.isFinite(v) ? (v - m) / sd : NaN)));
    });
    if (!z.length) return null;
    return z[0].map((_, j) => {
        const col = z.map((r) => r[j]).filter(Number.isFinite);
        return col.length ? mean(col) : null;
    });
}

function mean(values) {
    return values.reduce((a, b) => a + b, 0) / values.length;
}

function finite(v) {
    return Number.isFinite(v) ? v : null;
}
