/* Stacked-bar chart of cell-type fractions per sample (ES module version of the web app's
   static/js/fraction-chart.js: drawFractionChart(figure, data) instead of reading the page).

   Markup:
     <figure>
       <div class="figure-plot"><svg viewBox="0 0 520 240" role="img">…</svg><div class="tooltip"></div></div>
       <ul class="legend"></ul>
     </figure>
   JSON: { "samples": [...], "cell_types": [...], "values": [[...per cell type], ... per sample] }

   Colours: --series-1…8 in base.css (validated for colour-blind separation and contrast).
   They follow column order, never rank. "Unknown" is hatched; cell types beyond the
   7th are folded into a neutral "Other". */
const NS = "http://www.w3.org/2000/svg";
const MAX_SERIES = 8;

export function drawFractionChart(fig, data) {
    draw(fig, data);
}

export function prepare(data) {
    const known = data.cell_types.map((name, i) => ({ name, i })).filter((t) => t.name !== "Unknown");
    const unknown = data.cell_types.indexOf("Unknown");
    const fold = known.length > MAX_SERIES;
    const shown = fold ? known.slice(0, MAX_SERIES - 1) : known;
    const folded = fold ? known.slice(MAX_SERIES - 1) : [];

    const types = shown.map((t, k) => ({ name: t.name, color: `var(--series-${k + 1})`, cols: [t.i] }));
    if (folded.length) types.push({ name: `Other (${folded.length})`, color: "var(--series-other)", cols: folded.map((t) => t.i) });
    if (unknown >= 0) types.push({ name: "Unknown", color: "url(#fc-hatch)", cols: [unknown], unknown: true });

    const rows = data.values.map((row) => types.map((t) => t.cols.reduce((s, c) => s + row[c], 0)));
    return { types, rows, samples: data.samples };
}

function draw(fig, data) {
    const { types, rows, samples } = prepare(data);
    const svg = fig.querySelector("svg");
    const tip = fig.querySelector(".tooltip");
    const plot = fig.querySelector(".figure-plot");
    const W = 520, H = 240, m = { top: 6, right: 0, bottom: 24, left: 34 };
    const iw = W - m.left - m.right, ih = H - m.top - m.bottom;
    const band = iw / samples.length;
    const barW = Math.max(1, Math.min(22, band * (band > 12 ? 0.42 : 0.7)));
    const GAP = band > 6 ? 2 : 0, R = band > 6 ? 3 : 0;
    const y = (v) => m.top + ih * (1 - v);
    const pct = (v) => Math.round(v * 100) + "%";

    const el = (name, attrs, parent) => {
        const n = document.createElementNS(NS, name);
        for (const k in attrs) {
            // CSS variables only resolve through style, not SVG presentation attributes
            if ((k === "fill" || k === "stroke") && String(attrs[k]).startsWith("var(")) n.style[k] = attrs[k];
            else n.setAttribute(k, attrs[k]);
        }
        if (parent) parent.appendChild(n);
        return n;
    };

    const defs = el("defs", {}, svg);
    const pat = el("pattern", { id: "fc-hatch", width: 4, height: 4, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, defs);
    el("rect", { width: 4, height: 4, fill: "var(--bg)" }, pat);
    el("line", { x1: 0, y1: 0, x2: 0, y2: 4, stroke: "var(--series-unknown)", "stroke-width": 2.5 }, pat);

    const axis = el("g", { class: "axis" }, svg);
    [0, 0.5, 1].forEach((v) => {
        el("line", { class: v === 0 ? "baseline" : "gridline", x1: m.left, x2: W - m.right, y1: y(v), y2: y(v) }, axis);
        el("text", { x: m.left - 8, y: y(v) + 3.5, "text-anchor": "end" }, axis).textContent = pct(v);
    });

    // Thin out sample labels so they never overlap (10px mono ≈ 6.2px per character).
    const LABEL_CHARS = 8;
    const longest = Math.min(LABEL_CHARS, Math.max(...samples.map((s) => s.length)));
    const labelEvery = Math.ceil(samples.length / Math.max(1, Math.floor(iw / (longest * 6.2 + 10))));
    const cols = el("g", {}, svg);
    rows.forEach((fr, i) => {
        const x = m.left + band * i + (band - barW) / 2;
        const col = el("g", { class: "col" }, cols);
        const last = fr.reduce((acc, v, t) => (v > 0 ? t : acc), -1);
        let acc = 0;
        fr.forEach((v, t) => {
            if (v <= 0) return;
            const y0 = y(acc), y1 = y(Math.min(1, acc + v));
            acc += v;
            const isTop = t === last;
            const h = Math.max(0, y0 - y1 - (isTop ? 0 : GAP));
            const top = y1 + (isTop ? 0 : GAP);
            const r = isTop ? Math.min(R, h, barW / 2) : 0;
            const seg = r
                ? el("path", { d: `M${x},${top + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + barW - r}Q${x + barW},${top} ${x + barW},${top + r}V${top + h}Z` }, col)
                : el("rect", { x, y: top, width: barW, height: h }, col);
            seg.setAttribute("class", "seg");
            seg.style.fill = types[t].color;
            const hit = el("rect", { x: m.left + band * i, y: top, width: band, height: Math.max(h, 4), fill: "transparent" }, col);
            hit.dataset.sample = i; hit.dataset.type = t;
        });
        if (i % labelEvery === 0) {
            el("text", { x: x + barW / 2, y: H - 8, "text-anchor": "middle" }, axis).textContent = truncate(samples[i], LABEL_CHARS);
        }
    });

    svg.addEventListener("pointermove", (e) => {
        const t = e.target.dataset;
        if (!t || t.type === undefined) return hide();
        const type = types[+t.type];
        svg.classList.add("is-hovering");
        cols.querySelectorAll(".col").forEach((c) => c.classList.toggle("is-active", c.contains(e.target)));
        tip.replaceChildren();
        const head = document.createElement("div");
        head.className = "tooltip-sample";
        head.textContent = samples[+t.sample];
        const row = document.createElement("div");
        row.className = "tooltip-row";
        row.append(swatch(type), document.createTextNode(type.name));
        const val = document.createElement("strong");
        val.textContent = (rows[+t.sample][+t.type] * 100).toFixed(1) + "%";
        row.append(val);
        tip.append(head, row);
        const box = plot.getBoundingClientRect();
        let left = e.clientX - box.left + 14;
        if (left + 170 > box.width) left = e.clientX - box.left - 180;
        tip.style.left = left + "px";
        tip.style.top = Math.max(0, e.clientY - box.top - 50) + "px";
        tip.classList.add("is-visible");
    });
    svg.addEventListener("pointerleave", hide);
    function hide() {
        svg.classList.remove("is-hovering");
        tip.classList.remove("is-visible");
    }

    const legend = fig.querySelector(".legend");
    if (legend) {
        legend.replaceChildren(...types.map((type) => {
            const li = document.createElement("li");
            li.append(swatch(type), document.createTextNode(type.name));
            return li;
        }));
    }
}

function swatch(type) {
    const s = document.createElement("span");
    s.className = "swatch" + (type.unknown ? " swatch-unknown" : "");
    if (!type.unknown) s.style.background = type.color;
    return s;
}

function truncate(text, n) {
    return text.length > n ? text.slice(0, n - 1) + "…" : text;
}
