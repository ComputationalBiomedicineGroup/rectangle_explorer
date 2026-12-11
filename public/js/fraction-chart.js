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
   7th are folded into a neutral "Other".

   Many samples (more than MANY, e.g. TCGA): the bars would be thinner than a pixel, so the
   figure shows [data-fraction-tools]: an overview of all samples (canvas, one pixel column
   per sample or the mean of the samples that share it), a window of WINDOW samples drawn as
   bars below it (moved with a slider or by dragging the overview), an order (as in the file,
   grouped by main cell type, or by any cell type) and a search by sample name. */
const NS = "http://www.w3.org/2000/svg";
const MAX_SERIES = 8;
export const MANY = 120;
export const WINDOW = 100;

export function drawFractionChart(fig, data) {
    const tools = fig.querySelector("[data-fraction-tools]");
    if (!tools || data.samples.length <= MANY) {
        if (tools) tools.hidden = true;
        draw(fig, data);
        return;
    }
    tools.hidden = false;
    manySamples(fig, data, tools);
}

// Many samples ---------------------------------------------------------------------------

let current = null;  // the figure's state, so a theme change can redraw the overview
document.addEventListener("themechange", () => current && current.redraw());

function manySamples(fig, data, tools) {
    const { types, rows, samples } = prepare(data);
    const n = samples.length;
    const orderSelect = tools.querySelector("[data-fraction-order]");
    const findForm = tools.querySelector("[data-fraction-find]");
    const findInput = findForm.querySelector("input");
    const list = tools.querySelector("datalist");
    const note = tools.querySelector("[data-fraction-note]");
    const canvas = tools.querySelector("[data-fraction-overview]");
    const slider = tools.querySelector("[data-fraction-window]");
    const windowLabel = tools.querySelector("[data-fraction-window-label]");
    const state = { order: null, start: 0, found: null };

    // Orders: as in the file, grouped by each sample's main cell type, or by one cell type.
    const orders = [
        { value: "file", label: "As in the file", sort: () => samples.map((_, i) => i) },
        { value: "main", label: "Grouped by main cell type", sort: byMainType },
        ...types.map((t, k) => ({ value: `type-${k}`, label: `${t.name}, highest first`, sort: () => byType(k) })),
    ];
    orderSelect.replaceChildren(...orders.map((o) => new Option(o.label, o.value)));
    orderSelect.value = "file";
    orderSelect.onchange = () => {
        const keep = state.found;
        setOrder(orderSelect.value);
        if (keep !== null) showSample(keep);
        else render();
    };

    function byType(k) {
        return samples.map((_, i) => i).sort((a, b) => rows[b][k] - rows[a][k] || a - b);
    }

    function byMainType() {
        // Main = the largest known cell type (not Unknown); groups in legend order, largest share first.
        const known = types.map((t, k) => k).filter((k) => !types[k].unknown);
        const main = rows.map((r) => known.reduce((best, k) => (r[k] > r[best] ? k : best), known[0]));
        return samples.map((_, i) => i).sort((a, b) => main[a] - main[b] || rows[b][main[b]] - rows[a][main[a]] || a - b);
    }

    function setOrder(value) {
        state.order = (orders.find((o) => o.value === value) || orders[0]).sort();
        state.position = new Int32Array(n);
        state.order.forEach((i, p) => { state.position[i] = p; });
    }

    // Window: slider and overview
    slider.max = String(n - WINDOW);
    slider.oninput = () => { state.start = +slider.value; render(); };
    const fromPointer = (e) => {
        const box = canvas.getBoundingClientRect();
        const p = Math.floor(((e.clientX - box.left) / box.width) * n);
        state.start = clamp(p - WINDOW / 2);
        render();
    };
    canvas.onpointerdown = (e) => { canvas.setPointerCapture(e.pointerId); fromPointer(e); };
    canvas.onpointermove = (e) => { if (e.buttons) fromPointer(e); };

    // Find a sample
    const lower = samples.map((s) => s.toLowerCase());
    findInput.oninput = () => {
        const q = findInput.value.trim().toLowerCase();
        list.replaceChildren();
        if (!q) return;
        const starts = [], contains = [];
        for (let i = 0; i < n && starts.length < 30; i++) {
            if (lower[i].startsWith(q)) starts.push(i);
            else if (contains.length < 30 && lower[i].includes(q)) contains.push(i);
        }
        list.replaceChildren(...[...starts, ...contains].slice(0, 30).map((i) => new Option(samples[i])));
    };
    findForm.onsubmit = (e) => {
        e.preventDefault();
        const q = findInput.value.trim().toLowerCase();
        if (!q) return;
        let i = lower.indexOf(q);
        if (i < 0) {
            const matches = [];
            for (let k = 0; k < n && matches.length < 2; k++) if (lower[k].includes(q)) matches.push(k);
            if (matches.length === 1) i = matches[0];
            else {
                state.found = null;
                note.textContent = matches.length ? `Several samples contain “${findInput.value.trim()}”; pick one from the list.` : `No sample is called “${findInput.value.trim()}”.`;
                render();
                return;
            }
        }
        showSample(i);
    };
    findInput.addEventListener("change", () => {
        if (lower.includes(findInput.value.trim().toLowerCase())) findForm.requestSubmit();
    });

    function showSample(i) {
        state.found = i;
        state.start = clamp(state.position[i] - Math.floor(WINDOW / 2));
        const parts = types.map((t, k) => [t.name, rows[i][k]]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 4);
        note.textContent = `${samples[i]}: ${parts.map(([name, v]) => `${name} ${(v * 100).toFixed(1)}%`).join(" · ")}` +
            ` (no. ${(state.position[i] + 1).toLocaleString("en")} of ${n.toLocaleString("en")} in this order)`;
        render();
    }

    function clamp(start) {
        return Math.max(0, Math.min(n - WINDOW, start));
    }

    function render() {
        slider.value = String(state.start);
        const end = state.start + WINDOW;
        windowLabel.textContent = `Samples ${(state.start + 1).toLocaleString("en")}–${end.toLocaleString("en")} of ${n.toLocaleString("en")} (drag on the overview or move the slider)`;
        const shown = state.order.slice(state.start, end);
        const found = state.found === null ? -1 : shown.indexOf(state.found);
        draw(fig, { samples: shown.map((i) => data.samples[i]), cell_types: data.cell_types, values: shown.map((i) => data.values[i]) }, { found });
        overview(canvas, types, rows, state);
    }

    current = { redraw: () => fig.isConnected && overview(canvas, types, rows, state) };
    note.textContent = "";
    findInput.value = "";
    setOrder("file");
    render();
}

/** All samples in the chosen order: one pixel column each, or the mean of those sharing it. */
function overview(canvas, types, rows, state) {
    const css = getComputedStyle(canvas);
    const width = Math.max(100, Math.round(canvas.parentElement.getBoundingClientRect().width));
    const height = 56;
    const dpr = Math.max(2, window.devicePixelRatio || 1);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.height = height + "px";
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    const colors = types.map((t) => resolve(css, t.unknown ? "var(--series-unknown)" : t.color));
    const n = state.order.length;
    const cols = Math.min(width, n);
    const colW = width / cols;
    const sums = new Float64Array(types.length);
    for (let c = 0; c < cols; c++) {
        const from = Math.floor((c / cols) * n), to = Math.max(from + 1, Math.floor(((c + 1) / cols) * n));
        sums.fill(0);
        for (let p = from; p < to; p++) {
            const r = rows[state.order[p]];
            for (let k = 0; k < r.length; k++) sums[k] += r[k];
        }
        let y = height;
        for (let k = 0; k < sums.length; k++) {
            const h = (sums[k] / (to - from)) * height;
            if (h <= 0) continue;
            ctx.fillStyle = colors[k];
            ctx.fillRect(c * colW, y - h, colW + 0.5, h);
            y -= h;
        }
    }
    // The window shown below, and the sample found
    const x0 = (state.start / n) * width, x1 = ((state.start + WINDOW) / n) * width;
    ctx.fillStyle = resolve(css, "var(--bg)");
    ctx.globalAlpha = 0.55;
    ctx.fillRect(0, 0, x0, height);
    ctx.fillRect(x1, 0, width - x1, height);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = resolve(css, "var(--ink)");
    ctx.lineWidth = 2;
    ctx.strokeRect(x0 + 1, 1, Math.max(2, x1 - x0 - 2), height - 2);
    if (state.found !== null) {
        const fx = ((state.position[state.found] + 0.5) / n) * width;
        ctx.fillStyle = resolve(css, "var(--ink)");
        ctx.fillRect(fx - 1, 0, 2, height);
    }
}

function resolve(css, color) {
    const m = /^var\((--[\w-]+)\)$/.exec(color);
    return m ? css.getPropertyValue(m[1]).trim() || "#888" : color;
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

function draw(fig, data, { found = -1 } = {}) {
    const { types, rows, samples } = prepare(data);
    const svg = fig.querySelector("svg");
    svg.replaceChildren();
    svg.classList.toggle("has-found", found >= 0);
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
        const col = el("g", { class: i === found ? "col is-found" : "col" }, cols);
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
        if (i === found) {
            // A small marker above the sample that was searched for
            el("path", { d: `M${x + barW / 2 - 5},${m.top - 6}h10l-5,6z`, fill: "var(--ink)" }, axis);
        }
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
