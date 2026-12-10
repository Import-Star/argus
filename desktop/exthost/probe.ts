// Test aid: with ARGUS_DESKTOP_EVENT_PROBE=1 the extension host logs the editor, document and terminal events it sees, one
// "probe: ..." line each, so test/desktop/editor.mjs can check what an extension (a plugin) would be told.
import path from "node:path";

export function installEventProbe(vscode: Record<string, any>, log: (line: string) => void): Array<{ dispose(): void }> {
  const name = (document: { uri: { fsPath: string; path: string } } | undefined) => (document ? path.basename(document.uri.fsPath || document.uri.path) : "none");
  return [
    vscode.workspace.onDidOpenTextDocument((document: any) => log(`probe: open ${name(document)} ${document.languageId}`)),
    vscode.workspace.onDidCloseTextDocument((document: any) => log(`probe: close ${name(document)}`)),
    vscode.workspace.onDidSaveTextDocument((document: any) => log(`probe: save ${name(document)} dirty=${document.isDirty}`)),
    vscode.workspace.onDidChangeTextDocument((event: any) =>
      log(`probe: change ${name(event.document)} v${event.document.version} ${JSON.stringify(event.contentChanges.map((change: any) => [change.rangeOffset, change.rangeLength, change.text]))}`)
    ),
    vscode.window.onDidChangeActiveTextEditor((editor: any) => log(`probe: active ${name(editor?.document)}`)),
    vscode.window.onDidChangeTextEditorSelection((event: any) => log(`probe: selection ${name(event.textEditor.document)} ${event.selections.map((s: any) => `${s.anchor.line}:${s.anchor.character}-${s.active.line}:${s.active.character}`).join(",")}`)),
    vscode.window.onDidChangeTextEditorVisibleRanges((event: any) => log(`probe: visible ${name(event.textEditor.document)} ${event.visibleRanges.map((r: any) => `${r.start.line}-${r.end.line}`).join(",")}`)),
    vscode.window.onDidOpenTerminal((terminal: any) => log(`probe: terminal open ${terminal.name}`)),
    vscode.window.onDidCloseTerminal((terminal: any) => log(`probe: terminal close ${terminal.name} exit=${JSON.stringify(terminal.exitStatus)}`)),
    vscode.window.onDidChangeActiveTerminal((terminal: any) => log(`probe: terminal active ${terminal?.name ?? "none"}`)),
    vscode.window.onDidChangeTerminalState((terminal: any) => log(`probe: terminal state ${terminal.name} interacted=${terminal.state.isInteractedWith}`))
  ];
}
