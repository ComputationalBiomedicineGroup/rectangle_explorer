# Changelog

The version is in `package.json` and the page footer (`public/index.html`); a test checks they
match and that this file has an entry for it. The deployed page also shows the commit.

## 0.6.0 – 2026-12-11

- Large cohorts (e.g. TCGA, thousands of samples):
  - Bar chart: above 120 samples, an overview strip of all samples and a window of 100 as bars
    (drag on the strip or use the slider); order as in the file, grouped by main cell type or
    by any cell type; find a sample by name, which centres and marks it.
  - Box plot: each cell type's distribution instead of a dot per sample above 300 samples.
  - Scatter plots: small dots and the tooltip for the nearest sample above 600 samples.
  - Unknown share: sorted from highest to lowest, without sample labels.
  - Bulk tables are read as a stream (also .gz), never as a whole. Above 30 million values only
    the marker and unknown-content genes are kept; other genes are read from the file again
    when looked up. A 10,000-sample, 334 MB table opens in about 10 seconds with 65 MB of memory
    (3,000 samples took 917 MB before; 10,000 failed).
  - Result files are read in a web worker that reads only the parts it needs. Large per-sample
    leftovers are kept for the marker and unknown-content genes instead of being dropped.
- Signature overview below the fraction charts: the most specific marker genes of every cell
  type side by side, in the pseudo-bulk reference or as a single-cell dot plot; 3–20 genes per
  cell type; click a gene to explore it.
- `npm start` serves the page with `Cache-Control: no-cache`, so a browser never mixes new and
  old cached modules locally (which stopped the page, e.g. “Try the example”, from working).
- Figure downloads are named after the file currently open (they kept the first file's name
  after opening other files).

## 0.5.0 – 2026-12-11

- Unknown content tab with figures instead of only a table:
  - its share per sample, with a note when only a few samples have any;
  - a heatmap of the genes linked to it across the reference's cell types, on one log CPM
    scale, to see whether a reference cell type makes them or whether cells are missing from
    the reference (in the example: neutrophil genes such as LTF, CAMP and PGLYRP1, which no
    PBMC reference cell type expresses);
  - with the single-cell file, a dot plot of those genes across its cell types.
- Per gene, its leftover in every sample (bulk minus reconstructed, from rectanglepy's
  `unkn_bulk_err`) against the unknown content, shown when comparing with “Unknown”. It works
  without a bulk table.
- The unknown-content table and CSV add each gene's mean leftover and its highest reference
  cell type.

## 0.4.1 – 2026-12-11

- Smaller title band (smaller heading, less padding), so the files and figures start higher.

## 0.4.0 – 2026-12-11

- Looks like finotellolab.org: indigo header bar, a title band with the lab's DNA image, a
  white page, the lab's display font for headings and buttons, rounded cards and a grey footer.
  The font and image are loaded from the lab site, so they appear only on finotellolab.org;
  elsewhere the page falls back to IBM Plex Sans and a plain indigo band.
- Easier to read: larger text, darker greys (every text at least 4.5:1 contrast, also in the
  dark theme), sans-serif instead of small monospace for labels, table headers and axes.
- Light theme by default, like the lab site; the dark theme stays available with the toggle.

## 0.3.0 – 2026-12-11

- Calmer page: every plot has a title saying what it answers and a short line on how to read
  it, with more space between plots.
- One UMAP with a “Colour by” switch (cell type or gene) instead of two near-identical ones;
  choosing a gene switches it to the gene.
- The marker heatmap shows the top 20 genes (all on request); the marker table is behind
  “Show the marker genes as a table”.

## 0.2.2 – 2026-12-11

- After a deploy, browsers load the new stylesheets and scripts at once instead of mixing
  cached old files with the new page (each deploy adds the commit to their addresses).

## 0.2.1 – 2026-12-11

- The two fraction charts side by side, files and parameters in a row below them, so the
  page has no large empty area on wide screens.

## 0.2.0 – 2026-12-11

- Fractions per cell type as a box plot with every sample as a dot; the table is still there.
- Optional single-cell reference (AnnData `.h5ad`): a UMAP and a dot plot of the marker genes
  for each cell type, and a UMAP coloured by expression for each gene. Large files are read
  from disk a part at a time.
- The example includes 2,834 cells of the Hao et al. 2021 reference.
- Version number in the footer.

## 0.1.0 – 2026-12-11

- First version: opens a Rectangle result and, optionally, the bulk table in the browser;
  fractions, the signature explorer, CSV/SVG/PNG exports, light and dark theme.
- No data is transferred: static page with a Content-Security-Policy.
