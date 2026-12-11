# Rectangle explorer

Explore the results of [Rectangle](https://github.com/ComputationalBiomedicineGroup/Rectangle)
cell-type deconvolution in your browser: the estimated fractions, the signature genes behind
each cell type, how specific they are in the single-cell reference, and how they follow the
fractions across your bulk samples.

**Your files stay on your computer.** The page reads them in the browser and never uploads
them. There is no server code, database or account: the site is plain static files.

## Using it

1. Run Rectangle in Python and save the result (and, optionally, the bulk table you deconvolved):

   ```python
   import rectanglepy as rectangle

   estimations, signature_result = rectangle.rectangle(sc_adata, bulks)
   rectangle.write_result("my_analysis.rect.h5", estimations, signature_result)
   bulks.to_csv("my_bulks.csv")
   ```

2. Open the explorer and choose the files, or try the example (Finotello et al. 2019 PBMC bulks
   deconvolved with the Hao et al. 2021 single-cell reference).

Everything can be exported: fractions, marker gene tables and per-sample values as CSV, and
every figure as SVG or PNG.

The bulk table can be CSV, TSV or semicolon-separated, optionally gzip-compressed, with genes
× samples or samples × genes. It must contain every sample of the result.

## Privacy

No data is transferred. The page is static files with no server program behind it; the
browser reads the chosen files and computes everything locally. A Content-Security-Policy in
`public/index.html` only lets the page load its own files and connect to its own site, so it
can't send data elsewhere, and a test (`npm test`) checks that the policy stays that way. The
policy allows the inline theme script by its hash: when changing that script, run the tests,
which print the new hash.

## Development

No build step and no dependencies. Serve `public/` with any static server (ES modules don't
load from `file://`):

```bash
npm start
```

then open <http://localhost:8010>. Run the tests (Node 18 or newer):

```bash
npm test
```

Pushes to `main` are tested and published to GitHub Pages by `.github/workflows/pages.yml`.

| Path | What it is |
|---|---|
| `public/index.html` | The page: start screen, analysis view, explorer template |
| `public/js/app.js` | Opening files, rendering, exports of the fractions |
| `public/js/result.js` | Reads result files (`rectangle-result` format, version 1) with h5wasm |
| `public/js/bulk.js` | Reads bulk tables |
| `public/js/explore.js` | Explorer calculations: marker specificity, correlations, marker scores |
| `public/js/explorer.js`, `public/js/fraction-chart.js` | Charts (plain SVG) |
| `public/js/exports.js` | CSV and SVG/PNG exports |
| `public/js/theme.js` | Light/dark theme, file drop zones |
| `public/example/` | The example result and bulk table |
| `tests/` | Tests for the readers and the explorer calculations |

### Result file format

The explorer reads the HDF5 files written by `rectanglepy.write_result` (format
`rectangle-result`, version 1, documented in `rectanglepy/result_file.py`). The tests read an
example written by rectanglepy and compare the explorer's numbers with the Python implementation
(`tests/expected/`). When rectanglepy writes a new format version, add it to
`SUPPORTED_FORMAT_VERSIONS` in `public/js/result.js` and update the example and the expected values.

## Licence

BSD 3-Clause, see [LICENSE](LICENSE). Includes [h5wasm](https://github.com/usnistgov/h5wasm)
(NIST, see `public/js/vendor/h5wasm/LICENSE.txt`) and the IBM Plex fonts (SIL Open Font
License, see `public/fonts/`).
