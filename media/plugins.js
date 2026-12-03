(function () {
  window.argus.registerTab("plugins", {
    mount(root, ctx) {
      this.root = root;
      this.ctx = ctx;
      this.state = { marketplace: [], installed: [] };
      this.render();
      ctx.post({ type: "ready" });
    },

    onMessage(message) {
      if (!message || message.type !== "plugins") return;
      this.state = message;
      this.render();
    },

    card(entry, local) {
      const esc = this.ctx.esc;
      const busy = this.state.busy;
      const disabled = busy ? " disabled" : "";
      const buttons = [];
      let status = "";
      if (!local) {
        buttons.push(`<button class="primary" data-install="${esc(entry.id)}"${disabled}>${busy === entry.id ? "Installing…" : "Install"}</button>`);
      } else if (!local.managed) {
        status = `Installed from your own folder (${esc(local.root)}), so Argus won't change it.`;
      } else {
        if (local.updateTo) {
          buttons.push(`<button class="primary" data-install="${esc(local.id)}"${disabled}>${busy === local.id ? "Updating…" : `Update to ${esc(local.updateTo)}`}</button>`);
        }
        buttons.push(`<button data-uninstall="${esc(local.id)}"${disabled}>Uninstall</button>`);
      }
      if (local && !local.loaded) status = `${status} Not loaded: see the Argus Plugins output channel.`.trim();
      const name = (local && local.name) || entry.name;
      const version = local ? local.version : entry.version;
      return `
        <div class="plugin${local ? " installed" : ""}">
          <div class="plugin-head">
            <span class="title">${esc(name)}</span>
            <span class="mono muted">${esc(version ? `v${version}` : "")}</span>
            ${entry && entry.homepage ? `<button class="link" data-url="${esc(entry.homepage)}">Source</button>` : ""}
            <span class="plugin-actions">${buttons.join("")}</span>
          </div>
          ${entry && entry.description ? `<div class="plugin-desc muted">${esc(entry.description)}</div>` : ""}
          ${status ? `<div class="plugin-note muted">${status}</div>` : ""}
        </div>`;
    },

    render() {
      const { marketplace = [], installed = [], marketplaceError, loading } = this.state;
      const ids = new Set(marketplace.map((entry) => entry.id));
      const available = marketplace.map((entry) => this.card(entry, installed.find((plugin) => plugin.id === entry.id))).join("");
      const others = installed.filter((plugin) => !ids.has(plugin.id)).map((plugin) => this.card(undefined, plugin)).join("");
      const marketLine = marketplaceError
        ? `<div class="sync-error">Couldn't load the marketplace: ${this.ctx.esc(marketplaceError)}</div>`
        : loading && !marketplace.length
          ? `<div class="empty-line"><span class="glyph spin"></span> Loading the marketplace…</div>`
          : marketplace.length ? "" : `<div class="empty-line">The marketplace lists no plugins.</div>`;
      this.root.innerHTML = `
        <div class="sessions-toolbar">
          <span class="title">Plugins</span>
          <button id="plugins-refresh">Check for updates</button>
          <button id="plugins-reload">Reload plugins</button>
          <button id="plugins-folder">Open plugins folder</button>
        </div>
        <div class="plugins-body">
          <p class="muted">A plugin runs with the same access to this machine that Argus has. Install only plugins you trust.</p>
          <section><h2>Marketplace</h2>${marketLine}${available}</section>
          ${others ? `<section><h2>Other installed plugins</h2>${others}</section>` : ""}
        </div>`;
      this.bind();
    },

    bind() {
      const on = (selector, handler) => this.root.querySelector(selector)?.addEventListener("click", handler);
      on("#plugins-refresh", () => this.ctx.post({ type: "refresh" }));
      on("#plugins-reload", () => this.ctx.post({ type: "reload" }));
      on("#plugins-folder", () => this.ctx.post({ type: "openFolder" }));
      for (const button of this.root.querySelectorAll("[data-install]")) {
        button.addEventListener("click", () => this.ctx.post({ type: "install", id: button.getAttribute("data-install") }));
      }
      for (const button of this.root.querySelectorAll("[data-uninstall]")) {
        button.addEventListener("click", () => this.ctx.post({ type: "uninstall", id: button.getAttribute("data-uninstall") }));
      }
      for (const button of this.root.querySelectorAll("[data-url]")) {
        button.addEventListener("click", () => this.ctx.openExternal(button.getAttribute("data-url")));
      }
    }
  });
})();
