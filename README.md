# Rectangle explorer

Explore the results of [Rectangle](https://github.com/ComputationalBiomedicineGroup/Rectangle)
cell-type deconvolution in your browser: the estimated fractions, the signature genes behind
each cell type, how specific they are in the single-cell reference (also cell by cell, in a
UMAP and a dot plot), and how they follow the fractions across your bulk samples.

**Your files stay on your computer.** The page reads them in the browser and never uploads
them. There is no server code, database or account: the site is plain static files.

## Using it

1. Run Rectangle in Python and save the result (and, optionally, the bulk table you deconvolved
   and the single-cell reference):

   ```python
   import rectanglepy as rectangle

   estimations, signature_result = rectangle.rectangle(sc_adata, bulks)
   rectangle.write_result("my_analysis.rect.h5", estimations, signature_result)
   bulks.to_csv("my_bulks.csv")
   sc_adata.write_h5ad("my_reference.h5ad")  # run sc.tl.umap(sc_adata) first for the UMAP
   ```

2. Open the explorer and choose the files, or try the example (Finotello et al. 2019 PBMC bulks
   deconvolved with the Hao et al. 2021 single-cell reference; the example's single-cell file is
   a subset of 2,834 of its cells, up to 400 per cell type).

Bulk samples' fractions are shown as stacked bars and, per cell type, as a box plot with every
sample as a dot. Below them, the signature overview shows the most specific marker genes of
every cell type side by side, in the pseudo-bulk reference or, with the single-cell file, as a
dot plot; click a gene to explore it.

Large cohorts (e.g. TCGA, thousands of samples) work too. Above 120 samples the bar chart
shows an overview strip of all samples and 100 of them as bars below it (drag on the strip or
use the slider), sorted as in the file, grouped by each sample's main cell type or by any cell
type, and a sample can be found by name. The box plot then shows each cell type's
distribution instead of thousands of dots, and the scatter plots use small dots. Bulk tables
are read as a stream, so a table of several GB is never in memory as a whole: when it has more
than 30 million values, only the marker and unknown-content genes are kept and any other gene
is read from the file again when you look it up (a few seconds). Result files are read in a
web worker that reads only the parts it needs; the per-sample leftovers (`unkn_bulk_err`) of
a large result are kept for the marker and unknown-content genes. A synthetic 10,000-sample
cohort with a 334 MB bulk table opens in about 10 seconds
(`python scripts/make_large_example.py`).

The unknown content (the part of each sample the reference doesn't explain) has its own tab: its
share per sample; the genes rectanglepy found to follow it (`unkn_gene_corr`), with their
expression in the reference's cell types on one scale, to see whether any reference cell type
makes them or whether cells are missing from the reference; and per gene its leftover in every
sample (bulk minus reconstructed, `unkn_bulk_err`) against the unknown content. These come from
the result file, so they need no bulk table.

Everything can be exported: fractions, marker gene tables and per-sample values as CSV, and
every figure as SVG or PNG.

The bulk table can be CSV, TSV or semicolon-separated, optionally gzip-compressed, with genes
× samples or samples × genes. It must contain every sample of the result.

The single-cell reference is an AnnData `.h5ad` file (anndata 0.7 or newer): counts or
normalised values in `X` (sparse CSR or CSC, or dense), cell-type labels in an `obs` column
(picked automatically by matching the result's cell types, or chosen on the page) and,
optionally, a UMAP in `obsm["X_umap"]`. Counts are shown as log1p(counts per 10,000), as in
scanpy; other values as stored. The file is read in a web worker straight from disk, a part
at a time, so large references work: the 344 MB, 14,744-cell Hao subset opens in about 8
seconds.

## Privacy

No data is transferred. The page is static files with no server program behind it; the
browser reads the chosen files and computes everything locally. A Content-Security-Policy in
`public/index.html` only lets the page load its own files and connect to its own site, so it
can't send data elsewhere, and a test (`npm test`) checks that the policy stays that way. The
single-cell reader runs in a web worker, which removes the browser's network functions before
it reads anything. The
policy allows the inline theme script by its hash: when changing that script, run the tests,
which print the new hash.

## Development

No build step and no dependencies. Serve `public/` with any static server (ES modules don't
load from `file://`):

```bash
npm start
```

then open <http://localhost:8010> (`scripts/serve.py` tells the browser to check for newer files on
every load, so it never mixes new and old modules while you edit). Run the tests (Node 18 or newer):

```bash
npm test
```

Pushes to `main` are tested and published to GitHub Pages by `.github/workflows/pages.yml`.
Before publishing, `scripts/stamp_deploy.sh` puts the commit in the footer and adds it to every
CSS and JS address (`site.css?v=<commit>`), so browsers never combine a new page with cached
old files.
The page footer shows the version and, on the published page, the commit. To release a new
version, change it in `package.json` and the footer in `public/index.html` and add an entry to
`CHANGELOG.md` (the tests check that the three agree).

| Path | What it is |
|---|---|
| `public/index.html` | The page: start screen, analysis view, explorer template |
| `public/js/app.js` | Opening files, rendering, exports of the fractions |
| `public/js/result.js`, `public/js/result-worker.js` | Reads result files (`rectangle-result` format, version 1) with h5wasm in a web worker |
| `public/js/bulk.js` | Reads bulk tables as a stream |
| `public/js/explore.js` | Explorer calculations: marker specificity, correlations, marker scores |
| `public/js/explorer.js`, `public/js/fraction-chart.js`, `public/js/boxplot.js`, `public/js/signature-overview.js` | Charts (plain SVG; the fraction overview strip is a canvas) |
| `public/js/sc-worker.js`, `public/js/sc.js` | Reads single-cell `.h5ad` files in a web worker |
| `public/js/sc-views.js`, `public/js/scplots.js` | UMAP (canvas) and dot plot |
| `public/js/exports.js` | CSV and SVG/PNG exports |
| `public/js/theme.js` | Light/dark theme, file drop zones |
| `public/example/` | The example result, bulk table and single-cell reference |
| `scripts/` | Make the single-cell example, the test fixtures (need scanpy) and a large synthetic cohort |
| `tests/` | Tests for the readers and the explorer calculations |

### Result file format

The explorer reads the HDF5 files written by `rectanglepy.write_result` (format
`rectangle-result`, version 1, documented in `rectanglepy/result_file.py`). The tests read an
example written by rectanglepy and compare the explorer's numbers with the Python implementation
(`tests/expected/`); the unknown-content values the Python implementation doesn't compute are
checked against the result file itself (`python scripts/make_unknown_test_data.py`). When
rectanglepy writes a new format version, add it to
`SUPPORTED_FORMAT_VERSIONS` in `public/js/result.js` and update the example and the expected values.

## Licence

BSD 3-Clause, see [LICENSE](LICENSE). Includes [h5wasm](https://github.com/usnistgov/h5wasm)
(NIST, see `public/js/vendor/h5wasm/LICENSE.txt`) and the IBM Plex fonts (SIL Open Font
License, see `public/fonts/`). The Finotello Lab's display font and title-band image are not in
this repository: the page loads them from the lab site (`/fonts/`, `/images/dna_band.jpg` on
finotellolab.org), which serves the explorer.

### Single-cell reader

`tests/run.mjs` compares the reader's per-cell-type means, shares of expressing cells and per-cell
values with scanpy on the example and on two small fixtures (CSC counts with a plain string
column, dense log-normalised values). Regenerate them with `python scripts/make_sc_test_data.py`
after changing the example (`python scripts/make_sc_example.py path/to/haosub.h5ad`).
