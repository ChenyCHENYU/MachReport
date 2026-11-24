import ts from "typescript";
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";

const digest = text => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Snapshot exported declarations and their reachable, package-owned type dependencies. */
export function snapshotPublicApi(program, entries, ownedDirectory) {
  const checker = program.getTypeChecker();
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  const declarations = new Map(), records = new Map(), pending = [], symbolCache = new Map();
  const exports = {}, dependencySignatures = {};
  const print = node => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile());
  const owned = node => {
    const path = relative(resolve(ownedDirectory), resolve(node.getSourceFile().fileName));
    return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
  };

  function declarationRoots(symbol) {
    if (!symbol) return [];
    if (symbolCache.has(symbol)) return symbolCache.get(symbol);
    const roots = [];
    symbolCache.set(symbol, roots);
    if (symbol.flags & ts.SymbolFlags.Alias) {
      roots.push(...declarationRoots(checker.getAliasedSymbol(symbol)));
      return roots;
    }
    for (const node of symbol.declarations ?? []) {
      if (!owned(node)) continue;
      if (ts.isSourceFile(node)) {
        for (const item of checker.getExportsOfModule(symbol)) roots.push(...declarationRoots(item));
        continue;
      }
      let root = node;
      while (root.parent && !ts.isSourceFile(root.parent)) root = root.parent;
      if (!ts.isImportDeclaration(root) && !ts.isImportEqualsDeclaration(root) && !ts.isExportDeclaration(root)) roots.push(root);
    }
    return roots;
  }

  function recordFor(node) {
    if (records.has(node)) return records.get(node);
    const text = print(node).trim();
    const name = node.name?.getText() ?? (ts.isVariableStatement(node) ? node.declarationList.declarations.map(item => item.name.getText()).join(",") : "declaration");
    const key = `${name}:${digest(text)}`;
    const record = { key, dependencies: new Set() };
    declarations.set(key, text);
    records.set(node, record);
    pending.push(node);
    return record;
  }

  function inspectDependencies() {
    for (let index = 0; index < pending.length; index += 1) {
      const declaration = pending[index], record = records.get(declaration);
      const visit = node => {
        // Import-type module queries (typeof import("./module")) have no identifier.
        const reference = ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node;
        if (ts.isIdentifier(reference) || ts.isStringLiteral(reference)) {
          for (const root of declarationRoots(checker.getSymbolAtLocation(reference))) record.dependencies.add(recordFor(root));
        }
        ts.forEachChild(node, visit);
      };
      visit(declaration);
    }
  }

  function dependencySignature(roots) {
    const visited = new Set(), stack = roots.map(recordFor);
    while (stack.length) {
      const record = stack.pop();
      if (visited.has(record)) continue;
      visited.add(record);
      for (const dependency of record.dependencies) stack.push(dependency);
    }
    return digest([...new Set([...visited].map(record => record.key))].sort().join("\n"));
  }

  const exportedRoots = [];
  for (const [entry, path] of entries) {
    const source = program.getSourceFile(path), module = source && checker.getSymbolAtLocation(source);
    if (!module) throw new Error(`Cannot inspect public module: ${path}`);
    exports[entry] = {};
    dependencySignatures[entry] = {};
    for (const symbol of checker.getExportsOfModule(module).sort((a, b) => a.name.localeCompare(b.name))) {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      const ownDeclarations = (target.declarations ?? []).filter(owned);
      if (!ownDeclarations.length) { exports[entry][symbol.name] = "external"; continue; }
      const text = ownDeclarations.map(print).join("\n").trim(), key = `${symbol.name}:${digest(text)}`;
      declarations.set(key, text);
      exports[entry][symbol.name] = key;
      const roots = declarationRoots(target);
      roots.forEach(recordFor);
      exportedRoots.push({ entry, name: symbol.name, roots });
    }
  }
  inspectDependencies();
  for (const { entry, name, roots } of exportedRoots) dependencySignatures[entry][name] = dependencySignature(roots);
  return { exports, dependencySignatures, declarations: Object.fromEntries([...declarations].sort(([a], [b]) => a.localeCompare(b))) };
}
