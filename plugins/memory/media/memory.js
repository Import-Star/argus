(function () {
  window.argus.registerTab("memory", {
    mount(root, ctx) {
      this.root = root;
      this.ctx = ctx;
      this.data = { projects: [], files: [], problems: [] };
      this.view = ctx.getState() || { query: "", type: "" };
      this.render();
      ctx.post({ type: "ready" });
    },

    onMessage(message) {
      if (!message || message.type !== "memory") return;
      this.data = message;
      this.render();
    },

    matches(file) {
      const words = this.view.query.toLowerCase().split(/\s+/).filter(Boolean);
      const text = `${file.name} ${file.description} ${file.file}`.toLowerCase();
      return (!this.view.type || file.type === this.view.type) && words.every((word) => text.includes(word));
    },

    row(file) {
      const esc = this.ctx.esc;
      return `
        <div class="memory" data-row="${esc(file.file)}">
          <div class="memory-head">
            <span class="title">${esc(file.name)}</span>
            ${file.type ? `<span class="chip">${esc(file.type)}</span>` : ""}
            <span class="t muted" data-since="${esc(file.modified)}" title="Last changed">${esc(this.ctx.elapsed(file.modified))}</span>
            <span class="memory-actions">
              <button data-open="${esc(file.file)}">Edit</button>
              <button data-delete="${esc(file.file)}">Delete</button>
            </span>
          </div>
          ${file.description ? `<div class="memory-desc muted">${esc(file.description)}</div>` : ""}
        </div>`;
    },

    problem(problem) {
      const esc = this.ctx.esc;
      const fix =
        problem.kind === "missing-file"
          ? `<button class="link" data-unlink="${esc(problem.file)}">Remove from index</button>`
          : problem.kind === "too-long" || problem.kind === "not-indexed"
            ? `<button class="link" data-open="MEMORY.md">Edit MEMORY.md</button>`
            : "";
      return `<div class="sync-error">${esc(problem.text)} ${fix}</div>`;
    },

    render() {
      const esc = this.ctx.esc;
      const { projects = [], project, files = [], problems = [], projectsDir, hasIndex } = this.data;
      const options = projects.map((p) => `<option value="${esc(p.id)}"${p.id === project ? " selected" : ""}>${esc(p.label)} (${esc(p.count)})</option>`).join("");
      const types = [...new Set(files.map((file) => file.type).filter(Boolean))].sort();
      if (this.view.type && !types.includes(this.view.type)) this.view.type = "";
      const typeOptions = [`<option value="">All types</option>`, ...types.map((type) => `<option value="${esc(type)}"${type === this.view.type ? " selected" : ""}>${esc(type)}</option>`)].join("");
      const shown = files.filter((file) => this.matches(file));
      const body = !projects.length
        ? `<div class="empty-line">No Claude Code memory found in ${esc(projectsDir)}.</div>`
        : `${problems.map((problem) => this.problem(problem)).join("")}
           ${shown.map((file) => this.row(file)).join("") || `<div class="empty-line">No memories match.</div>`}`;
      this.root.innerHTML = `
        <div class="sessions-toolbar">
          <select id="memory-project" title="Project">${options}</select>
          <label class="search"><input id="memory-search" type="search" placeholder="Filter memories" value="${esc(this.view.query)}" /></label>
          <select id="memory-type">${typeOptions}</select>
          ${hasIndex ? `<button data-open="MEMORY.md">Edit MEMORY.md</button>` : ""}
          <button id="memory-refresh">Refresh</button>
        </div>
        <div class="statusline"><span><span class="n">${esc(shown.length)}</span> of ${esc(files.length)} memories</span>${problems.length ? `<span><span class="n">${esc(problems.length)}</span> index problems</span>` : ""}</div>
        <div class="memory-body">${body}</div>`;
      this.bind();
    },

    bind() {
      const root = this.root;
      const save = () => this.ctx.setState(this.view);
      root.querySelector("#memory-project")?.addEventListener("change", (event) => this.ctx.post({ type: "select", project: event.target.value }));
      root.querySelector("#memory-refresh")?.addEventListener("click", () => this.ctx.post({ type: "refresh" }));
      root.querySelector("#memory-type")?.addEventListener("change", (event) => {
        this.view.type = event.target.value;
        save();
        this.render();
      });
      const search = root.querySelector("#memory-search");
      search?.addEventListener("input", () => {
        this.view.query = search.value;
        save();
        this.render();
        const again = this.root.querySelector("#memory-search");
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      });
      for (const [attr, type] of [["data-open", "open"], ["data-delete", "delete"], ["data-unlink", "unlink"]]) {
        for (const button of root.querySelectorAll(`[${attr}]`)) {
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            this.ctx.post({ type, file: button.getAttribute(attr) });
          });
        }
      }
      for (const row of root.querySelectorAll("[data-row]")) {
        row.addEventListener("click", () => this.ctx.post({ type: "open", file: row.getAttribute("data-row") }));
      }
    }
  });
})();
