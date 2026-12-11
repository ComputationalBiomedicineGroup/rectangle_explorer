"""Expected values and small fixtures for the single-cell reader tests (tests/run.mjs).

    python scripts/make_sc_test_data.py

Reads public/example/hao_sub_example.h5ad and writes
- tests/expected/hao_sub_example_sc.json: cells per cell type, and per cell type the mean
  log1p(counts per 10,000) and share of expressing cells for a few genes (as scanpy computes them);
- tests/fixtures/sc_small_csc.h5ad: 150 cells × 200 genes, counts stored as a CSC matrix,
  cell types as a plain string column;
- tests/fixtures/sc_small_dense.h5ad: the same cells, log-normalised values stored dense, so the
  reader must use them as stored; plus the expected values for both.
"""

import json

import anndata as ad
import h5py
import numpy as np
import pandas as pd
import scanpy as sc
import scipy.sparse as sp

GENES = ["CD8A", "CD8B", "MS4A1", "LYZ", "NKG7", "PPBP", "GZMB", "FOXP3"]


def summary(adata, normalise):
    work = adata.copy()
    if normalise:
        sc.pp.normalize_total(work, target_sum=1e4)
        sc.pp.log1p(work)
    X = work.X.toarray() if sp.issparse(work.X) else np.asarray(work.X)
    types = work.obs["cell_type"].astype(str)
    out = {"cells": {t: int((types == t).sum()) for t in sorted(types.unique())}, "genes": {}}
    for gene in [g for g in GENES if g in work.var_names]:
        j = work.var_names.get_loc(gene)
        out["genes"][gene] = {
            t: {"mean": float(X[(types == t).values, j].mean()), "fraction": float((X[(types == t).values, j] > 0).mean())}
            for t in out["cells"]
        }
        nz = np.nonzero(X[:, j] > 0)[0]
        out["genes"][gene]["_cells"] = nz[:20].tolist()
        out["genes"][gene]["_values"] = X[nz[:20], j].astype(float).tolist()
        out["genes"][gene]["_count"] = int(len(nz))
    return out


full = ad.read_h5ad("public/example/hao_sub_example.h5ad")
expected = {"example": summary(full, True)}
expected["example"]["shape"] = list(full.shape)
expected["example"]["umap_first"] = full.obsm["X_umap"][:3].astype(float).tolist()

rng = np.random.default_rng(1)
cells = np.sort(rng.choice(full.n_obs, 150, replace=False))
genes = [g for g in GENES if g in full.var_names]
others = [g for g in full.var_names[rng.choice(full.n_vars, 400, replace=False)] if g not in genes][: 200 - len(genes)]
small = full[cells, sorted(genes + others)].copy()
small.obs = pd.DataFrame({"cell_type": small.obs["cell_type"].astype(str).values, "batch": "b1"}, index=small.obs_names)
del small.obsm["X_umap"]

csc = small.copy()
csc.X = sp.csc_matrix(csc.X)
csc.write_h5ad("tests/fixtures/sc_small_csc.h5ad")
# anndata writes string columns as categoricals; store cell_type as plain strings, as some tools do
with h5py.File("tests/fixtures/sc_small_csc.h5ad", "r+") as f:
    obs = f["obs"]
    values = small.obs["cell_type"].values.astype(str)
    del obs["cell_type"]
    ds = obs.create_dataset("cell_type", data=values.astype(object), dtype=h5py.string_dtype())
    ds.attrs["encoding-type"] = "string-array"
    ds.attrs["encoding-version"] = "0.2.0"
expected["csc"] = summary(small, True)

dense = small.copy()
sc.pp.normalize_total(dense, target_sum=1e4)
sc.pp.log1p(dense)
dense.X = np.asarray(dense.X.toarray(), dtype=np.float32)
dense.obs["cell_type"] = dense.obs["cell_type"].astype("category")
dense.write_h5ad("tests/fixtures/sc_small_dense.h5ad")
expected["dense"] = summary(dense, False)

with open("tests/expected/hao_sub_example_sc.json", "w") as f:
    json.dump(expected, f, indent=1)
print({k: v["cells"] for k, v in expected.items()})
