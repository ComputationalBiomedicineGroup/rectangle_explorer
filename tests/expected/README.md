# Expected explorer values

`finotello_hao.json` holds the explorer views for the example in `public/example/`, computed
by the Python implementation (`analyses/explore.py` in the rectangle_django repository): every
cell type, the unknown-content genes and the genes CD8A, CD8B, GZMM, LCN2, MS4A1, CD14 and one
that doesn't exist. `tests/run.mjs` checks that the browser code gives the same values.

If the result format or the example changes, write the example again with
`rectanglepy.write_result` and regenerate this file from the same files.
