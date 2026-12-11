# Changelog

The version is in `package.json` and the page footer (`public/index.html`); a test checks they
match and that this file has an entry for it. The deployed page also shows the commit.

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
