/* Page side of the single-cell reader (see sc-worker.js): one worker per opened file. */

export class SingleCell {
    constructor() {
        this.worker = new Worker(new URL("./sc-worker.js", import.meta.url), { type: "module" });
        this.pending = new Map();
        this.nextId = 1;
        this.onProgress = () => {};
        this.worker.onmessage = (event) => {
            const msg = event.data;
            if (msg.type === "progress") return this.onProgress(msg.message, msg.fraction);
            const p = this.pending.get(msg.id);
            if (!p) return;
            this.pending.delete(msg.id);
            if (msg.type === "error") p.reject(new Error(msg.message));
            else p.resolve(msg);
        };
        this.worker.onerror = (event) => {
            event.preventDefault();
            const error = new Error("The single-cell reader could not be started in this browser.");
            this.pending.forEach((p) => p.reject(error));
            this.pending.clear();
        };
    }

    request(message) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.worker.postMessage({ ...message, id });
        });
    }

    /** Open an .h5ad File/Blob. options: {cellTypeColumn, cellTypes, matrix, genes}. */
    async open(file, options) {
        const info = await this.request({ type: "open", file, ...options });
        this.info = info;
        this.geneIndex = new Map(info.genes.map((g, i) => [g, i]));
        this.cache = new Map(Object.entries(info.tracked || {}));
        return info;
    }

    /** Every cell's value for one gene: {cells: Int32Array, values: Float32Array} (zeros left out), or null. */
    async gene(name) {
        if (this.cache.has(name)) return this.cache.get(name);
        if (!this.geneIndex.has(name)) return null;
        const msg = await this.request({ type: "gene", gene: name });
        const result = msg.cells ? { cells: msg.cells, values: msg.values } : null;
        this.cache.set(name, result);
        return result;
    }

    /** Per reference cell type: mean expression and share of expressing cells for a gene. */
    stats(name) {
        const g = this.geneIndex.get(name);
        if (g === undefined || !this.info.mean) return null;
        const n = this.info.genes.length;
        return this.info.categories.map((type, c) => ({ type, mean: this.info.mean[c * n + g], fraction: this.info.fraction[c * n + g] }));
    }

    close() {
        this.worker.terminate();
    }
}
