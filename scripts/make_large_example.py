"""A large synthetic analysis (TCGA-sized) to test the explorer with thousands of samples.

Reuses the example's signature (public/example/finotello_hao.rect.h5) and makes up, for N
samples, cell-type fractions with a large unknown share (like tumour cells in TCGA), bulk
expression built from the signature's reference profiles plus an unknown "tumour" profile
and noise, and the leftovers and unknown-content correlations rectanglepy would save.

    PYTHONPATH=../Rectangle/src python scripts/make_large_example.py OUT_DIR [--samples 3000] [--orient genes|samples]

Writes OUT_DIR/large_<N>.rect.h5 and OUT_DIR/large_<N>_bulk.csv.gz (genes × samples, or
samples × genes with --orient samples). The files are large; keep them out of the repository.
"""

import argparse
import copy
import sys
from pathlib import Path

sys.modules["tensorflow"] = None  # umap-learn's optional TensorFlow import hangs on macOS
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import rectanglepy as rectangle  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
EXAMPLE = ROOT / "public/example/finotello_hao.rect.h5"

parser = argparse.ArgumentParser()
parser.add_argument("out", type=Path)
parser.add_argument("--samples", type=int, default=3000)
parser.add_argument("--orient", choices=["genes", "samples"], default="genes")
parser.add_argument("--seed", type=int, default=0)
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(args.seed)

_, sig = rectangle.read_result(EXAMPLE)
ref = sig.pseudobulk_sig_cpm  # genes × cell types, CPM
types = list(ref.columns)
bias = sig.bias_factors.reindex(types).to_numpy()
n, g = args.samples, ref.shape[0]

# TCGA-like barcodes: tissue source site, participant, sample type
sites = [f"{a}{b}" for a in "ABCDEFGH" for b in "0123456789"]
samples = [f"TCGA-{sites[i % len(sites)]}-{i:04d}-01A" for i in range(n)]

# Fractions: immune composition from a Dirichlet, unknown (tumour) share from a Beta
alpha = np.array([6, 0.5, 10, 4, 0.8, 0.5, 18, 9, 2, 1, 0.5])[: len(types)]
known = rng.dirichlet(alpha, size=n)
unknown = rng.beta(2.2, 2.5, size=n) * 0.9
fractions = known * (1 - unknown)[:, None]
estimations = pd.DataFrame(np.column_stack([fractions, unknown]), index=samples, columns=types + ["Unknown"])

# Bulk: reference profiles weighted by the fractions (and mRNA bias), plus a tumour profile
tumour = rng.lognormal(mean=2.0, sigma=1.6, size=g)
tumour[rng.random(g) < 0.03] *= 40  # a few highly expressed tumour genes
tumour = tumour / tumour.sum() * 1e6
reconstructed = (fractions * bias) @ ref.to_numpy().T  # samples × genes
bulk = reconstructed + unknown[:, None] * tumour[None, :] * 2.0
bulk *= rng.lognormal(0, 0.25, size=bulk.shape)
bulk = bulk / bulk.sum(axis=1, keepdims=True) * 1e6  # TPM-like
bulk_df = pd.DataFrame(bulk, index=samples, columns=ref.index)

# What rectanglepy saves about the unknown content
err = bulk - reconstructed
u = unknown - unknown.mean()


def corr(matrix):
    m = matrix - matrix.mean(axis=0)
    denom = np.sqrt((m**2).sum(axis=0) * (u**2).sum())
    with np.errstate(invalid="ignore", divide="ignore"):
        return (u @ m) / denom


new = copy.copy(sig)
new.unkn_bulk_err = pd.DataFrame(err, index=samples, columns=ref.index)
new.unkn_gene_corr = pd.DataFrame({"corr_expr": corr(bulk), "corr_err": corr(err)}, index=ref.index)

stem = args.out / f"large_{n}"
rectangle.write_result(f"{stem}.rect.h5", estimations, new)
table = bulk_df.T if args.orient == "genes" else bulk_df
table.to_csv(f"{stem}_bulk.csv.gz", float_format="%.4g", compression={"method": "gzip", "compresslevel": 4})
print(f"wrote {stem}.rect.h5 and {stem}_bulk.csv.gz ({n} samples × {g} genes, {args.orient} as rows)")
