#!/usr/bin/env bash
# Prepare public/ for publishing (run by .github/workflows/pages.yml before the upload):
#
# - puts the commit in the page footer, linked to it on GitHub;
# - adds ?v=<commit> to every CSS and JS address, in index.html and in the modules' imports.
#   GitHub Pages lets browsers reuse files for 10 minutes; with new addresses on each deploy, a
#   browser can't combine a new index.html with an old stylesheet or module.
#
# Usage: scripts/stamp_deploy.sh <directory> <full commit sha> <owner/repo>
set -euo pipefail

dir="$1"
sha="$2"
repo="$3"
short="${sha:0:7}"

# Footer
perl -pi -e "s|<span data-commit>dev</span>|<a href=\"https://github.com/${repo}/commit/${sha}\">${short}</a>|" "$dir/index.html"
grep -q "commit/${sha}" "$dir/index.html"

# Stylesheets and the entry module in index.html
perl -pi -e "s#((?:href|src)=\")((?:css|js)/[^\"?]+\.(?:css|js))\"#\$1\$2?v=${short}\"#g" "$dir/index.html"

# Relative imports between modules: from "./x.js", import "./x.js", import("./x.js"), new URL("./x.js", …)
# (hdf5_util.js is h5wasm's compiled code and imports nothing relative)
find "$dir/js" -name '*.js' ! -name 'hdf5_util.js' -print0 | xargs -0 perl -pi -e \
    "s#((?:\\bfrom|\\bimport\\(|\\bimport|\\bnew URL\\()\\s*)([\"'])(\\.{1,2}/[^\"'?]+\\.js)\\2#\$1\$2\$3?v=${short}\$2#g"

# Check that nothing was missed
if grep -nE '(href|src)="(css|js)/[^"?]+"' "$dir/index.html"; then
    echo "unstamped asset in index.html" >&2; exit 1
fi
if find "$dir/js" -name '*.js' ! -name 'hdf5_util.js' -print0 | xargs -0 grep -nE "(\\bfrom|\\bimport\\(|\\bimport|\\bnew URL\\()\\s*[\"']\\.{1,2}/[^\"'?]+\\.js[\"']"; then
    echo "unstamped import" >&2; exit 1
fi
echo "stamped ${short}"
