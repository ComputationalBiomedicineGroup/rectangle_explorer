"""Expected values for the explorer's unknown-content extras (tests/expected/finotello_hao_unknown.json).

The explorer adds to the Python implementation's unknown view: each gene's reference expression
(signature/pseudobulk_sig_cpm) and mean leftover per sample (signature/unkn_bulk_err), and per
gene the leftover in every sample. This reads both straight from the example result with h5py,
for the unknown-content genes in tests/expected/finotello_hao.json and for LCN2 and LTF.

    python scripts/make_unknown_test_data.py
"""

import json
from pathlib import Path

import h5py
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RESULT = ROOT / "public/example/finotello_hao.rect.h5"
EXPECTED = ROOT / "tests/expected/finotello_hao.json"
OUT = ROOT / "tests/expected/finotello_hao_unknown.json"
GENES = ["LCN2", "LTF"]


def labels(dataset):
    return [x.decode() if isinstance(x, bytes) else str(x) for x in dataset[:]]


def number(v):
    v = float(v)
    return v if np.isfinite(v) else None


with h5py.File(RESULT, "r") as f:
    samples = labels(f["estimations/rows"])
    ref = f["signature/pseudobulk_sig_cpm"]
    ref_rows, ref_types, ref_values = labels(ref["rows"]), labels(ref["columns"]), ref["values"][:]
    err = f["signature/unkn_bulk_err"]
    err_samples, err_genes, err_values = labels(err["rows"]), labels(err["columns"]), err["values"][:]

order = [err_samples.index(s) for s in samples]


def residual(gene):
    return [number(v) for v in err_values[order, err_genes.index(gene)]]


unknown_genes = [g["gene"] for g in json.loads(EXPECTED.read_text())["unknown"]["genes"]]
out = {
    "reference_cell_types": ref_types,
    "unknown_genes": [
        {
            "gene": gene,
            "cpm": [number(v) for v in ref_values[ref_rows.index(gene)]] if gene in ref_rows else None,
            "mean_residual": number(np.mean(err_values[:, err_genes.index(gene)])),
        }
        for gene in unknown_genes
    ],
    "residuals": {gene: residual(gene) for gene in GENES},
}
OUT.write_text(json.dumps(out, indent=1) + "\n")
print(f"wrote {OUT.relative_to(ROOT)}: {len(unknown_genes)} unknown-content genes, residuals for {', '.join(GENES)}")
