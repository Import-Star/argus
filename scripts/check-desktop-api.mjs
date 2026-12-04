// Fails when the extension (src/, chat/host/, plugins/*/src) uses a VS Code API that Argus Desktop's shim
// (desktop/shim/implemented.json) doesn't list as implemented or stubbed.
//   node scripts/check-desktop-api.mjs                 check this repo
//   node scripts/check-desktop-api.mjs --plugin <dir>  check an outside plugin's TypeScript sources
//   node scripts/check-desktop-api.mjs --list          print every symbol the sources use
// Uses the classic TypeScript compiler API ("ts-classic", an alias of TypeScript 5) because TypeScript 7's
// JavaScript API is still unstable.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("ts-classic");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const vscodeTypes = path.join(root, "node_modules", "@types", "vscode", "index.d.ts");

function sourceFiles(dir) {
  const out = [];
  if (!existsSync(dir)) {
    return out;
  }
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "out" || entry === "dist") {
      continue;
    }
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

// Names of the declarations around `node` inside `declare module "vscode"`, outermost first; undefined when the
// declaration isn't part of the vscode module.
function qualifiedName(declaration) {
  const names = [];
  let inVscode = false;
  for (let node = declaration; node; node = node.parent) {
    if (ts.isModuleDeclaration(node)) {
      if (ts.isStringLiteral(node.name) && node.name.text === "vscode") {
        inVscode = true;
        break;
      }
      names.unshift(node.name.text);
    } else if ((ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) {
      names.unshift(node.name.text);
    } else if (node === declaration) {
      const name = ts.getNameOfDeclaration(node);
      if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) {
        names.unshift(name.text);
      }
    }
  }
  return inVscode ? names.join(".") : undefined;
}

function inTypePosition(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) {
      return true;
    }
    if (ts.isExpressionWithTypeArguments(n)) {
      // `implements X` is type only; `extends X` of a class uses the value.
      const clause = n.parent;
      return ts.isHeritageClause(clause) && clause.token === ts.SyntaxKind.ImplementsKeyword;
    }
    if (ts.isStatement(n) || ts.isBlock(n) || ts.isArrowFunction(n) || ts.isFunctionLike(n)) {
      return false;
    }
  }
  return false;
}

export function usedSymbols(files) {
  const program = ts.createProgram(files, {
    noEmit: true,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts"],
    jsx: ts.JsxEmit.ReactJSX,
    skipLibCheck: true,
    types: ["node"],
    typeRoots: [path.join(root, "node_modules", "@types")],
    baseUrl: root,
    paths: { vscode: [vscodeTypes] },
    strict: true
  });
  const checker = program.getTypeChecker();
  const used = new Map();
  const add = (name, file) => {
    if (!used.has(name)) {
      used.set(name, file);
    }
  };
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) {
      continue;
    }
    const rel = path.relative(root, file).replace(/\\/g, "/");
    const visit = (node) => {
      if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !ts.isImportClause(node.parent) && !ts.isNamespaceImport(node.parent)) {
        let symbol = checker.getSymbolAtLocation(node);
        if (!symbol && ts.isShorthandPropertyAssignment(node.parent)) {
          symbol = checker.getShorthandAssignmentValueSymbol(node.parent);
        }
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
          symbol = checker.getAliasedSymbol(symbol);
        }
        const declaration = symbol?.declarations?.find((d) => d.getSourceFile().fileName.replace(/\\/g, "/").endsWith("@types/vscode/index.d.ts"));
        if (declaration) {
          const isMember = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
          const isDeclared = ts.isBindingElement(node.parent) || ts.isPropertyAssignment(node.parent) || isMember || ts.isPropertyAccessExpression(node.parent) || ts.isQualifiedName(node.parent);
          // A type used only as an annotation needs no runtime support. Members are always runtime.
          const name = qualifiedName(declaration);
          const parentKind = declaration.parent.kind;
          const topLevel = parentKind === ts.SyntaxKind.ModuleBlock && declaration.parent.parent.name?.text === "vscode";
          if (name && (!inTypePosition(node) || (!topLevel && isMember))) {
            if (name !== "vscode" && !(topLevel && !isDeclared && !ts.isIdentifier(node.parent) && false)) {
              add(name, rel);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return used;
}

// Everything @types/vscode declares at the top level, as the shim needs it: the namespaces with their functions,
// events and variables, the classes, and the enums with their values. Written to desktop/shim/vscodeApi.json.
export function declaredApi() {
  const program = ts.createProgram([vscodeTypes], { noEmit: true, skipLibCheck: true, types: [], lib: ["lib.es2022.d.ts"] });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(vscodeTypes);
  const moduleBlock = source.statements.find((s) => ts.isModuleDeclaration(s) && ts.isStringLiteral(s.name) && s.name.text === "vscode");
  const api = { namespaces: {}, classes: [], enums: {}, variables: [] };
  for (const statement of moduleBlock.body.statements) {
    if (ts.isModuleDeclaration(statement)) {
      const entry = { functions: [], events: [], variables: [] };
      for (const member of statement.body.statements) {
        if (ts.isFunctionDeclaration(member) && member.name) {
          if (!entry.functions.includes(member.name.text)) {
            entry.functions.push(member.name.text);
          }
        } else if (ts.isVariableStatement(member)) {
          for (const declaration of member.declarationList.declarations) {
            const name = declaration.name.text;
            const isEvent = declaration.type && /^Event</.test(declaration.type.getText());
            (isEvent ? entry.events : entry.variables).push(name);
          }
        }
      }
      api.namespaces[statement.name.text] = entry;
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      api.classes.push(statement.name.text);
    } else if (ts.isEnumDeclaration(statement)) {
      api.enums[statement.name.text] = Object.fromEntries(statement.members.map((m) => [m.name.getText(), checker.getConstantValue(m)]));
    } else if (ts.isVariableStatement(statement)) {
      api.variables.push(...statement.declarationList.declarations.map((d) => d.name.text));
    }
  }
  return api;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--write-api")) {
    const file = path.join(root, "desktop", "shim", "vscodeApi.json");
    writeFileSync(file, `${JSON.stringify(declaredApi(), null, 1)}
`);
    console.log(`check-desktop-api: wrote ${path.relative(root, file)}`);
    return;
  }
  const pluginIndex = args.indexOf("--plugin");
  let files;
  if (pluginIndex >= 0) {
    const dir = path.resolve(args[pluginIndex + 1] ?? "");
    const src = path.join(dir, "src");
    files = sourceFiles(existsSync(src) ? src : dir);
    if (files.length === 0) {
      console.error(`check-desktop-api: no TypeScript files in ${dir}`);
      process.exit(2);
    }
  } else {
    files = [path.join(root, "src"), path.join(root, "chat", "host")].flatMap(sourceFiles);
    const pluginsDir = path.join(root, "plugins");
    for (const entry of existsSync(pluginsDir) ? readdirSync(pluginsDir) : []) {
      files.push(...sourceFiles(path.join(pluginsDir, entry, "src")));
    }
  }
  const used = usedSymbols(files);
  if (args.includes("--list")) {
    for (const name of [...used.keys()].sort()) {
      console.log(name);
    }
    return;
  }
  const manifest = JSON.parse(readFileSync(path.join(root, "desktop", "shim", "implemented.json"), "utf8"));
  const known = new Set([...manifest.implemented, ...manifest.stubbed]);
  const missing = [...used.entries()].filter(([name]) => !known.has(name)).sort(([a], [b]) => a.localeCompare(b));
  if (missing.length > 0) {
    console.error(`check-desktop-api: ${missing.length} VS Code API member(s) used but missing from desktop/shim/implemented.json:`);
    for (const [name, file] of missing) {
      console.error(`  ${name}  (first used in ${file})`);
    }
    console.error("Add each to the Argus Desktop shim (desktop/shim/) and list it in implemented.json (or stubbed).");
    process.exit(1);
  }
  console.log(`check-desktop-api: ${used.size} VS Code API symbols used, all covered by the desktop shim.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
