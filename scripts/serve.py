"""Local server for development: serves public/ on http://localhost:8010.

Like `python3 -m http.server`, but tells browsers to check for a newer copy of every file on
each load (Cache-Control: no-cache; unchanged files still come back as a quick 304). Locally
the CSS and JS addresses carry no ?v=<commit> (scripts/stamp_deploy.sh adds it only when
publishing), so without this a browser can combine a new module with an old cached one, and
the page stops working until a hard reload.

Usage: python3 scripts/serve.py [port]
"""

import functools
import http.server
import pathlib
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8010
    root = pathlib.Path(__file__).resolve().parent.parent / "public"
    handler = functools.partial(NoCacheHandler, directory=str(root))
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"Serving {root} on http://localhost:{port}")
        server.serve_forever()


if __name__ == "__main__":
    main()
