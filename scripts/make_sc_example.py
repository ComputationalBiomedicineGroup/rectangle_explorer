"""Make public/example/hao_sub_example.h5ad: a small single-cell reference for the example.

Source: the Hao et al. 2021 PBMC subset used in the Rectangle paper (haosub.h5ad, 14,744 cells,
11 cell types). Keeps up to 400 cells per cell type (all cells of rarer types), all genes and
raw counts, and adds a UMAP (scanpy defaults on log-normalised highly variable genes).

    python scripts/make_sc_example.py path/to/haosub.h5ad
"""

import sys

# umap-learn imports TensorFlow when it is installed (for an optional model); loading it next to
# numba's OpenMP can hang on macOS, and it isn't needed here.
sys.modules["tensorflow"] = None

import anndata as ad  # noqa: E402
import numpy as np  # noqa: E402
import scanpy as sc  # noqa: E402
import scipy.sparse as sp  # noqa: E402

MAX_CELLS_PER_TYPE = 400
OUT = "public/example/hao_sub_example.h5ad"

print("reading", flush=True)
adata = ad.read_h5ad(sys.argv[1])
rng = np.random.default_rng(0)
keep = []
for cell_type, idx in adata.obs.groupby("cell_type", observed=True).indices.items():
    keep.extend(idx if len(idx) <= MAX_CELLS_PER_TYPE else rng.choice(idx, MAX_CELLS_PER_TYPE, replace=False))
adata = adata[np.sort(keep)].copy()
adata.X = sp.csr_matrix(adata.X, dtype=np.int32)
adata.obs = adata.obs[["cell_type"]]

work = adata.copy()
sc.pp.normalize_total(work, target_sum=1e4)
sc.pp.log1p(work)
sc.pp.highly_variable_genes(work, n_top_genes=2000)
work = work[:, work.var.highly_variable].copy()
sc.pp.scale(work, max_value=10)
sc.tl.pca(work, random_state=0)
sc.pp.neighbors(work, random_state=0)
print("umap", flush=True)
sc.tl.umap(work, random_state=0)
adata.obsm["X_umap"] = work.obsm["X_umap"].astype(np.float32)

adata.write_h5ad(OUT, compression="gzip")
print(adata)
print(adata.obs["cell_type"].value_counts().to_dict())
