/* Reads a Rectangle result file in a module web worker (see result.js): the File is mounted
   with WORKERFS, so HDF5 reads only the parts it needs. The page terminates the worker when
   the model has arrived, which frees HDF5's memory.

   Message in:   {file, filename}
   Message out:  {type: "result", model} or {type: "error", message} */

// Loaded before the network APIs are removed below, so HDF5 is ready without them.
import "./vendor/h5wasm/hdf5_hl.js";
import { readResultFile, ResultError } from "./result.js";

// This worker never needs the network: remove the APIs, so it can't send data anywhere.
for (const api of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts"]) {
    try { self[api] = undefined; } catch (err) { /* read-only in some browsers */ }
}

self.onmessage = async (event) => {
    const { file, filename } = event.data;
    try {
        const model = await readResultFile(file, filename);
        const residuals = model.signature && model.signature.residuals;
        self.postMessage({ type: "result", model }, residuals ? [residuals.values.buffer] : []);
    } catch (err) {
        if (!(err instanceof ResultError)) console.error(err);
        self.postMessage({ type: "error", message: err instanceof ResultError ? err.message : "The file could not be read as a Rectangle result. It may be damaged or incomplete." });
    }
};
