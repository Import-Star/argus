(function () {
  window.argus.registerTab("projects", {
    mount(root, ctx) {
      this.root = root;
      this.ctx = ctx;
      this.state = { projects: [] };
      this.view = ctx.getState() || {};
      this.render();
      ctx.post({ type: "ready" });
    },

    onMessage(message) {
      if (!message || message.type !== "projects") return;
      this.state = message;
      this.render();
    },

    // "1 waiting on you · 2 working": the groups with threads in them, leaving out the resolved ones.
    summary(project) {
      const counts = project.counts.filter((group) => group.id !== "resolved" && group.count > 0);
      return counts.length ? counts.map((group) => `${group.count} ${group.label.toLowerCase()}`).join(" · ") : "no threads yet";
    },

    row(project) {
      const { esc } = this.ctx;
      const state = [project.paused && "paused", project.archived && "archived"].filter(Boolean).join(" · ");
      const waiting = project.counts.some((group) => group.id === "waiting" && group.count > 0);
      return `
        <article class="row pj-row${waiting ? " col-needs-you" : ""}" data-open="${esc(project.id)}" tabindex="0" role="button" aria-label="Open ${esc(project.name)}">
          <div class="l1"><span class="title">${esc(project.name)}</span>${state ? `<span class="t mono">${esc(state)}</span>` : ""}</div>
          ${project.goal ? `<div class="pj-goal">${esc(project.goal)}</div>` : ""}
          <div class="l2 mono"><span class="where">${esc(this.summary(project))}</span></div>
        </article>`;
    },

    render() {
      const all = this.state.projects;
      const shown = all.filter((project) => !project.archived || this.view.showArchived);
      const archived = all.length - all.filter((project) => !project.archived).length;
      this.root.innerHTML = `
        <div class="sessions-toolbar">
          <span class="title">Projects</span>
          <button class="primary" id="pj-new">New project</button>
          ${archived ? `<label class="toggle"><input type="checkbox" id="pj-show-archived"${this.view.showArchived ? " checked" : ""}> Show archived (${archived})</label>` : ""}
        </div>
        <div class="pj-body">
          ${all.length ? "" : `<div class="empty-line">No projects yet. A project gives every chat you start in it the same goal, instructions, notes and folders.</div>`}
          <div class="pj-rows">${shown.map((project) => this.row(project)).join("")}</div>
          ${all.length ? `<p class="muted">A project opens as its conversation. Its threads and settings are in the pane beside the chat.</p>` : ""}
        </div>`;
      this.root.querySelector("#pj-new")?.addEventListener("click", () => this.ctx.post({ type: "newProject" }));
      this.root.querySelector("#pj-show-archived")?.addEventListener("change", (event) => {
        this.view.showArchived = event.target.checked;
        this.ctx.setState(this.view);
        this.render();
      });
      for (const row of this.root.querySelectorAll("[data-open]")) {
        const open = () => this.ctx.post({ type: "openConversation", id: row.getAttribute("data-open") });
        row.addEventListener("click", open);
        row.addEventListener("keydown", (event) => event.key === "Enter" && open());
      }
    }
  });
})();
