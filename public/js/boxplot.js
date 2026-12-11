/* Fractions per cell type across samples: one row per cell type, a box (quartiles, median,
   whiskers to 1.5 × IQR) and every sample as a jittered dot in the cell type's colour.

   drawBoxplot(figure, data, colors): data = {samples, cell_types, values}, colors maps a cell
   type to a CSS colour (the same as in the fraction chart, so a cell type looks the same
   everywhere). The jitter is deterministic, so dots don't move when the figure is redrawn.

   With more than MANY_DOTS samples the dots would pile up (and slow the page), so each row
   shows the density of the samples instead: a mirrored histogram behind the box. */

const NS = "http://www.w3.org/2000/svg";
export const MANY_DOTS = 300;
const DESCRIPTION = {
    dots: "One row per cell type; each dot is a sample. The box spans the middle half of the samples and the line marks the median, so wide boxes mean the cell type varies a lot between samples.",
    density: "One row per cell type; the shaded shape shows how many samples have each fraction (taller = more samples). The box spans the middle half of the samples and the line marks the median, so wide boxes mean the cell type varies a lot between samples.",
};

export function drawBoxplot(figure, data, colors) {
    const plot = figure.querySelector(".figure-plot");
    const svg = plot.querySelector("svg");
    const tip = plot.querySelector(".tooltip");
    svg.replaceChildren();

    const types = data.cell_types;
    const density = data.samples.length > MANY_DOTS;
    const desc = figure.querySelector(".fig-desc");
    if (desc) desc.textContent = DESCRIPTION[density ? "density" : "dots"];
    svg.setAttribute("aria-label", `Estimated fraction of each cell type across samples: boxes with ${density ? "the density of" : "one dot per"} sample${density ? "s" : ""}`);
    const W = 520, labelW = 118, rowH = 26, top = 4, axisH = 30;
    const H = top + types.length * rowH + axisH;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const iw = W - labelW - 12;
    const max = Math.max(...data.values.flat().filter(Number.isFinite), 0.01);
    const scale = niceScale(0, max);
    const x = (v) => labelW + (v / scale.max) * iw;

    const axis = el("g", { class: "axis" }, svg);
    scale.ticks.forEach((v) => {
        el("line", { class: v === 0 ? "baseline" : "gridline", x1: x(v), x2: x(v), y1: top, y2: H - axisH + 4 }, axis);
        el("text", { x: x(v), y: H - axisH + 18, "text-anchor": "middle" }, axis).textContent = pct(v, scale.max);
    });
    el("text", { x: labelW + iw / 2, y: H - 2, "text-anchor": "middle", class: "axis-title" }, axis).textContent = "Estimated fraction";

    const marks = el("g", {}, svg);
    types.forEach((type, j) => {
        const values = data.values.map((row) => row[j]);
        const finite = values.filter(Number.isFinite).sort((a, b) => a - b);
        const cy = top + j * rowH + rowH / 2;
        const label = el("text", { x: labelW - 10, y: cy + 3.5, "text-anchor": "end" }, axis);
        label.textContent = truncate(type, 18);
        if (!finite.length) return;

        const q1 = quantile(finite, 0.25), med = quantile(finite, 0.5), q3 = quantile(finite, 0.75);
        const iqr = q3 - q1;
        const lo = finite.find((v) => v >= q1 - 1.5 * iqr), hi = [...finite].reverse().find((v) => v <= q3 + 1.5 * iqr);
        const boxH = 12;
        const color = colors.get(type) || "var(--series-other)";
        if (density) {
            // Mirrored histogram (40 bins across the axis), lightly smoothed, behind the box.
            const bins = 40, counts = new Float64Array(bins);
            finite.forEach((v) => { counts[Math.min(bins - 1, Math.floor((v / scale.max) * bins))] += 1; });
            const smooth = Array.from(counts, (c, b) => (counts[b - 1] || 0) * 0.25 + c * 0.5 + (counts[b + 1] || 0) * 0.25);
            const peak = Math.max(...smooth, 1e-9), half = rowH * 0.44;
            const pts = smooth.map((c, b) => [x(((b + 0.5) / bins) * scale.max), (c / peak) * half]);
            const d = `M${x(0)},${cy}` + pts.map(([px, h]) => `L${px},${cy - h}`).join("") + `L${x(scale.max)},${cy}` +
                [...pts].reverse().map(([px, h]) => `L${px},${cy + h}`).join("") + "Z";
            const shape = el("path", { d, fill: color, class: "density" }, marks);
            const hit = el("rect", { x: labelW, y: cy - rowH / 2, width: iw, height: rowH, fill: "transparent" }, marks);
            hit.addEventListener("pointermove", (e) => {
                shape.classList.add("is-active");
                showTip(plot, tip, e, type, [
                    ["median", (med * 100).toFixed(1) + "%"],
                    ["middle half", `${(q1 * 100).toFixed(1)}–${(q3 * 100).toFixed(1)}%`],
                    ["range", `${(finite[0] * 100).toFixed(1)}–${(finite[finite.length - 1] * 100).toFixed(1)}%`],
                ]);
            });
            hit.addEventListener("pointerleave", () => { shape.classList.remove("is-active"); tip.classList.remove("is-visible"); });
        }
        const g = el("g", { class: "box" }, marks);
        el("line", { x1: x(lo), x2: x(q1), y1: cy, y2: cy, class: "whisker" }, g);
        el("line", { x1: x(q3), x2: x(hi), y1: cy, y2: cy, class: "whisker" }, g);
        el("rect", { x: x(q1), y: cy - boxH / 2, width: Math.max(1, x(q3) - x(q1)), height: boxH, rx: 2, class: "box-body" }, g);
        el("line", { x1: x(med), x2: x(med), y1: cy - boxH / 2, y2: cy + boxH / 2, class: "median" }, g);

        if (density) return;
        values.forEach((v, i) => {
            if (!Number.isFinite(v)) return;
            const cyJ = cy + jitter(i, j) * (rowH * 0.32);
            const dot = el("circle", { cx: x(v), cy: cyJ, r: 3.2, fill: color, stroke: "var(--bg)", "stroke-width": 1.5, class: "dot" }, marks);
            const hit = el("circle", { cx: x(v), cy: cyJ, r: 8, fill: "transparent" }, marks);
            hit.addEventListener("pointermove", (e) => {
                dot.classList.add("is-active");
                showTip(plot, tip, e, data.samples[i], [[type, (v * 100).toFixed(1) + "%"], ["median of all samples", (med * 100).toFixed(1) + "%"]]);
            });
            hit.addEventListener("pointerleave", () => {
                dot.classList.remove("is-active");
                tip.classList.remove("is-visible");
            });
        });
    });
}

/** Linear interpolation between order statistics (numpy's default). */
export function quantile(sorted, q) {
    const p = (sorted.length - 1) * q;
    const i = Math.floor(p), f = p - i;
    return i + 1 < sorted.length ? sorted[i] + f * (sorted[i + 1] - sorted[i]) : sorted[i];
}

function jitter(i, j) {
    // Deterministic pseudo-random offset in [-1, 1] per sample and row.
    const s = Math.sin((i + 1) * 12.9898 + (j + 1) * 78.233) * 43758.5453;
    return (s - Math.floor(s)) * 2 - 1;
}

function el(name, attrs, parent) {
    const n = document.createElementNS(NS, name);
    for (const k in attrs) {
        if ((k === "fill" || k === "stroke") && String(attrs[k]).startsWith("var(")) n.style[k] = attrs[k];
        else n.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(n);
    return n;
}

function showTip(container, tip, event, title, rows) {
    tip.replaceChildren();
    const head = document.createElement("div");
    head.className = "tooltip-sample";
    head.textContent = title;
    tip.appendChild(head);
    rows.forEach(([label, value]) => {
        const row = document.createElement("div");
        row.className = "tooltip-row";
        row.appendChild(document.createTextNode(label));
        const strong = document.createElement("strong");
        strong.textContent = value;
        row.appendChild(strong);
        tip.appendChild(row);
    });
    const box = container.getBoundingClientRect();
    let left = event.clientX - box.left + 14;
    if (left + 210 > box.width) left = event.clientX - box.left - 220;
    tip.style.left = Math.max(0, left) + "px";
    tip.style.top = Math.max(0, event.clientY - box.top - 50) + "px";
    tip.classList.add("is-visible");
}

function niceScale(min, max, count = 5) {
    const raw = (max - min) / count;
    const power = 10 ** Math.floor(Math.log10(raw));
    const n = raw / power;
    const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * power;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = 0; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
    return { max: hi, ticks };
}

function pct(v, max) {
    return (v * 100).toFixed(max < 0.05 ? 1 : 0) + "%";
}

function truncate(s, n) {
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
