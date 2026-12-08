(function () {
  window.argus.registerTab("projects", {
    mount(root, ctx) {
      this.root = root;
      this.ctx = ctx;
      this.state = { projects: [] };
      this.view = ctx.getState() || {};
      this.draft = {};
      this.render();
      ctx.post({ type: "ready" });
    },

    onMessage(message) {
      if (message && message.type === "select") {
        this.view.selected = message.id;
        this.view.settingsOpen = true;
        this.draft = {};
        this.save();
        this.render();
        return;
      }
      if (!message || message.type !== "projects") return;
      this.state = message;
      this.render();
    },

    save() {
      this.ctx.setState(this.view);
    },

    thread(thread) {
      const { esc } = this.ctx;
      const id = esc(thread.sessionId);
      const state = thread.reason || (thread.column === "working" ? "working…" : "");
      const prs = thread.prs.map((pr) => `<button class="chip pr-${esc(pr.state.toLowerCase())}" data-url="${esc(pr.url)}" title="${esc(pr.url)}">${esc(pr.key)}${pr.isDraft ? " · draft" : ""}</button>`).join("");
      const action = thread.column === "archived"
        ? `<button data-unarchive="${id}">unarchive</button>`
        : `<button data-archive="${id}">resolve</button>`;
      return `
        <article class="row col-${esc(thread.column)}" data-open="${id}">
          <div class="l1"><span class="title">${esc(thread.title)}</span><span class="t mono">${esc(this.ctx.elapsed(thread.since))}</span></div>
          <div class="l2 mono"><span class="where">${state ? `<span class="state">${esc(state)}</span> · ` : ""}${esc(thread.where)}</span><div class="actions"><button data-open="${id}">open ↵</button>${action}</div></div>
          ${thread.lastMessage ? `<div class="last">${esc(thread.lastMessage.replace(/\*\*|__|`|^#+\s*/g, ""))}</div>` : ""}
          ${prs ? `<div class="chips mono">${prs}</div>` : ""}
        </article>`;
    },

    field(label, name, value, hint) {
      const { esc } = this.ctx;
      return `<label class="pj-field"><span class="muted">${esc(label)}</span><input type="text" data-field="${name}" value="${esc(name in this.draft ? this.draft[name] : value || "")}" placeholder="${esc(hint || "")}"></label>`;
    },

    select(label, name, value, options) {
      const { esc } = this.ctx;
      const current = name in this.draft ? this.draft[name] : value || "";
      const items = [{ value: "", label: "Your default" }, ...options].map((option) => `<option value="${esc(option.value)}"${option.value === current ? " selected" : ""}>${esc(option.label)}</option>`).join("");
      return `<label class="pj-field"><span class="muted">${esc(label)}</span><select data-field="${name}">${items}</select></label>`;
    },

    settings(project) {
      const { esc } = this.ctx;
      const folders = project.folders.map((folder) => `<li><span class="mono">${esc(folder)}</span><button class="link" data-remove-folder="${esc(folder)}">remove</button></li>`).join("");
      return `
        <details class="pj-settings"${this.view.settingsOpen ? " open" : ""}>
          <summary>Settings</summary>
          ${this.field("Name", "name", project.name)}
          ${this.field("Goal", "goal", project.goal, "What the project is for")}
          ${this.field("Project conversation model", "conversationModel", project.conversationModel, "Your default")}
          ${this.field("Thread model", "threadModel", project.threadModel, "Your default")}
          ${this.select("Thread effort", "threadEffort", project.threadEffort, (this.state.efforts || []).map((value) => ({ value, label: value })))}
          ${this.select("Thread permission mode", "threadPermissionMode", project.threadPermissionMode, this.state.modes || [])}
          <p class="muted">Your default lets threads edit files and run commands without asking, unless Claude Code's settings say otherwise. Threads run in the background, so one that needs approval waits under Waiting on you.</p>
          <label class="toggle"><input type="checkbox" id="pj-worktrees"${project.worktrees ? " checked" : ""}> Worktree per thread</label>
          <div class="pj-field"><span class="muted">Folders</span><ul class="pj-folders">${folders || `<li class="muted">None: chats start in your workspace folder.</li>`}</ul><div><button id="pj-add-folder">Add folder</button></div></div>
          <div><button class="primary" id="pj-save">Save</button></div>
        </details>`;
    },

    detail(project) {
      const { esc } = this.ctx;
      const groups = project.groups.map((group) => `
        <section class="pj-group">
          <h2>${esc(group.label)} <span class="muted">${group.threads.length}</span></h2>
          <div class="pj-rows">${group.threads.map((thread) => this.thread(thread)).join("")}</div>
        </section>`).join("");
      const conversation = `<button class="primary" id="pj-conversation">Open project conversation</button>`;
      return `
        <div class="pj-head">
          <span class="pj-name">${esc(project.name)}</span>${project.paused ? `<span class="muted"> · Paused</span>` : ""}${project.archived ? `<span class="muted"> · archived</span>` : ""}
          <span class="pj-actions">
            ${conversation}
            <button id="pj-chat">New chat</button>
            <button id="pj-instructions">Edit instructions</button>
            <button id="pj-notes">Open notes</button>
            <button id="pj-pause">${project.paused ? "Resume" : "Pause"}</button>
            <button id="pj-archive">${project.archived ? "Unarchive" : "Archive"}</button>
            <button id="pj-delete">Delete</button>
          </span>
        </div>
        ${project.goal ? `<p class="muted">${esc(project.goal)}</p>` : ""}
        ${groups || `<div class="empty-line">No threads yet.</div>`}
        ${this.settings(project)}`;
    },

    render() {
      const { esc } = this.ctx;
      const focused = document.activeElement;
      const focusedField = this.root.contains(focused) && focused.getAttribute ? focused.getAttribute("data-field") : null;
      const caret = focusedField && focused.setSelectionRange ? [focused.selectionStart, focused.selectionEnd] : null;
      const all = this.state.projects;
      const shown = all.filter((project) => !project.archived || this.view.showArchived || project.id === this.view.selected);
      const project = all.find((candidate) => candidate.id === this.view.selected) || shown[0];
      const archived = all.filter((candidate) => candidate.archived).length;
      const pills = shown.map((candidate) => `<button class="pj-pill${candidate === project ? " active" : ""}" data-select="${esc(candidate.id)}">${esc(candidate.name)}</button>`).join("");
      this.root.innerHTML = `
        <div class="sessions-toolbar">
          <span class="title">Projects</span>
          <button class="primary" id="pj-new">New project</button>
          ${archived ? `<label class="toggle"><input type="checkbox" id="pj-show-archived"${this.view.showArchived ? " checked" : ""}> Show archived (${archived})</label>` : ""}
        </div>
        <div class="pj-body">
          ${all.length ? `<div class="pj-pills">${pills}</div>` : `<div class="empty-line">No projects yet. A project gives every chat you start in it the same goal, instructions, notes and folders.</div>`}
          ${project ? this.detail(project) : ""}
        </div>`;
      this.bind(project);
      if (focusedField) {
        const input = this.root.querySelector(`[data-field="${focusedField}"]`);
        input?.focus();
        if (caret) input?.setSelectionRange(caret[0], caret[1]);
      }
    },

    bind(project) {
      const on = (selector, handler) => this.root.querySelector(selector)?.addEventListener("click", handler);
      const post = (message) => this.ctx.post(message);
      on("#pj-new", () => post({ type: "newProject" }));
      this.root.querySelector("#pj-show-archived")?.addEventListener("change", (event) => {
        this.view.showArchived = event.target.checked;
        this.save();
        this.render();
      });
      for (const button of this.root.querySelectorAll("[data-select]")) {
        button.addEventListener("click", () => {
          this.view.selected = button.getAttribute("data-select");
          this.draft = {};
          this.save();
          this.render();
          post({ type: "openConversation", id: this.view.selected });
        });
      }
      if (!project) return;
      const id = project.id;
      on("#pj-conversation", () => post({ type: "openConversation", id }));
      on("#pj-chat", () => post({ type: "newChat", id }));
      on("#pj-instructions", () => post({ type: "editInstructions", id }));
      on("#pj-notes", () => post({ type: "openNotes", id }));
      on("#pj-pause", () => post({ type: "setPaused", id, paused: !project.paused }));
      on("#pj-delete", () => post({ type: "deleteProject", id }));
      on("#pj-archive", () => post({ type: "archiveProject", id, archived: !project.archived }));
      this.root.querySelector("#pj-worktrees")?.addEventListener("change", (event) => post({ type: "setWorktrees", id, on: event.target.checked }));
      on("#pj-add-folder", () => post({ type: "addFolder", id }));
      on("#pj-save", () => {
        const fields = {};
        for (const input of this.root.querySelectorAll("[data-field]")) fields[input.getAttribute("data-field")] = input.value;
        this.draft = {};
        post({ type: "saveProject", id, fields });
      });
      for (const input of this.root.querySelectorAll("[data-field]")) {
        input.addEventListener("input", () => (this.draft[input.getAttribute("data-field")] = input.value));
      }
      this.root.querySelector(".pj-settings")?.addEventListener("toggle", (event) => {
        this.view.settingsOpen = event.target.open;
        this.save();
      });
      for (const button of this.root.querySelectorAll("[data-remove-folder]")) {
        button.addEventListener("click", () => post({ type: "removeFolder", id, folder: button.getAttribute("data-remove-folder") }));
      }
      for (const row of this.root.querySelectorAll("article[data-open]")) {
        row.addEventListener("click", () => this.ctx.openSession(row.getAttribute("data-open")));
      }
      for (const button of this.root.querySelectorAll("button[data-open]")) {
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          this.ctx.openSession(button.getAttribute("data-open"));
        });
      }
      for (const [attribute, type] of [["data-archive", "archiveThread"], ["data-unarchive", "unarchiveThread"]]) {
        for (const button of this.root.querySelectorAll(`[${attribute}]`)) {
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            post({ type, sessionId: button.getAttribute(attribute) });
          });
        }
      }
      for (const button of this.root.querySelectorAll("button[data-url]")) {
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          this.ctx.openExternal(button.getAttribute("data-url"));
        });
      }
    }
  });
})();
