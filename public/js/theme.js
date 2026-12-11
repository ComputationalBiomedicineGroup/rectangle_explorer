/* Theme toggle and file drop zones (from the web app's static/js/site.js).
   The initial theme is set by the inline script in index.html. Figures listen for "themechange". */

const html = document.documentElement;

function setTheme(theme, remember) {
    html.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === "light" ? "#fbfbfe" : "#0b0920";
    if (remember) {
        try { localStorage.setItem("theme", theme); } catch (e) { /* private mode */ }
    }
    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
        const label = theme === "light" ? "Switch to dark theme" : "Switch to light theme";
        btn.setAttribute("aria-label", label);
        btn.title = label;
    });
    document.dispatchEvent(new CustomEvent("themechange", { detail: { theme } }));
}

document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => setTheme(html.dataset.theme === "light" ? "dark" : "light", true));
});
if (window.matchMedia) {
    matchMedia("(prefers-color-scheme: light)").addEventListener("change", (e) => {
        let stored = null;
        try { stored = localStorage.getItem("theme"); } catch (err) { /* private mode */ }
        if (!stored) setTheme(e.matches ? "light" : "dark", false);
    });
}
setTheme(html.dataset.theme === "light" ? "light" : "dark", false);

/** File drop zones: show the chosen file name, highlight while dragging. */
export function initDropzones(scope = document) {
    scope.querySelectorAll(".dropzone").forEach((zone) => {
        const input = zone.querySelector("input[type=file]");
        const name = zone.querySelector(".dropzone-file");
        if (!input || !name) return;
        const update = () => {
            const file = input.files[0];
            name.textContent = file ? `${file.name} · ${(file.size / 1048576).toFixed(1)} MB` : "";
            zone.classList.toggle("has-file", !!file);
        };
        input.addEventListener("change", update);
        ["dragenter", "dragover"].forEach((ev) => zone.addEventListener(ev, () => zone.classList.add("is-dragging")));
        ["dragleave", "drop"].forEach((ev) => zone.addEventListener(ev, () => zone.classList.remove("is-dragging")));
        update();
    });
}
