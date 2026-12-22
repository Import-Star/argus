import Module from "node:module";

// Makes require("vscode") return the shim, for everything loaded afterwards: the extension, the chat bundle
// (esbuild leaves its require("vscode") in place) and, through PluginHost's own hook that chains on top of this
// one, plugins. Must run before anything else is required. Returns a function that removes it again.
export function installVscodeHook(vscode: unknown): () => void {
  const loader = Module as unknown as { _load(request: string, parent: unknown, isMain: boolean): unknown };
  const original = loader._load;
  let active = true;
  const hook = function (this: unknown, request: string, parent: unknown, isMain: boolean): unknown {
    if (active && request === "vscode") {
      return vscode;
    }
    return original.call(this, request, parent, isMain);
  };
  loader._load = hook;
  return () => {
    active = false;
    // PluginHost may have chained its own hook on top of ours: then ours stays in the chain, switched off.
    if (loader._load === hook) {
      loader._load = original;
    }
  };
}
