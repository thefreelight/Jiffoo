import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const slash = value => value.split(path.sep).join('/');
const rootRelative = (root, file) => slash(path.relative(root, file));
const inside = (file, directory) => file.startsWith(directory + '/');
const literal = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));

function importBindings(clause) {
  if (!clause) return [{ name: '(side effect)', type: false }];
  const bindings = [];
  if (clause.name) bindings.push({ name: 'default', local: clause.name.text, type: clause.isTypeOnly });
  if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
    bindings.push({ name: '*', local: clause.namedBindings.name.text, type: clause.isTypeOnly });
  }
  if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
    for (const binding of clause.namedBindings.elements) {
      bindings.push({ name: (binding.propertyName ?? binding.name).text, local: binding.name.text, type: clause.isTypeOnly || binding.isTypeOnly });
    }
    // export/import {} still loads the module unless explicitly marked type-only.
    if (!bindings.length) bindings.push({ name: '{}', type: clause.isTypeOnly });
  }
  return bindings;
}

function exportBindings(node) {
  if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) return [{ name: '*', type: node.isTypeOnly }];
  const elements = node.exportClause.elements;
  return elements.length
    ? elements.map(binding => ({ name: (binding.propertyName ?? binding.name).text, type: node.isTypeOnly || binding.isTypeOnly }))
    : [{ name: '{}', type: node.isTypeOnly }];
}

function referencedBinding(expr) {
  if (!expr) return undefined;
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isNonNullExpression(expr)) return referencedBinding(expr.expression);
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) return referencedBinding(expr.expression);
  return ts.isIdentifier(expr) ? expr.text : undefined;
}

function namedProperty(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && literal(node.argumentExpression)) return node.argumentExpression.text;
}

export function findBoundaryViolations(api, policy) {
  const configPath = path.join(api, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error('Cannot read API TypeScript configuration');
  const { fileNames, options, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, api);
  if (errors.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(errors, {
    getCurrentDirectory: () => api, getNewLine: () => '\n', getCanonicalFileName: x => x,
  }));
  const modules = Object.entries(policy.modules);
  const ownedBy = file => modules.find(([, definition]) => inside(file, definition.root))?.[0];
  for (const [name, definition] of modules) {
    if (modules.some(([other, entry]) => other !== name && (entry.root === definition.root || inside(definition.root, entry.root)))) {
      throw new Error('Overlapping pilot ownership: ' + name);
    }
    if (!definition.runtime.every(target => target !== name && Object.hasOwn(policy.modules, target))) {
      throw new Error('Unknown or self-referential runtime dependency in ' + name);
    }
    for (const entry of [definition.public, definition.contract, ...Object.keys(definition.composition)]) {
      if (!entry || !ts.sys.fileExists(path.join(api, definition.root, entry))) throw new Error('Missing pilot entry in ' + name + ': ' + entry);
    }
  }
  const violations = [];
  const runtimeEdges = new Map();
  const cache = ts.createModuleResolutionCache(api, file => ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase(), options);
  for (const absolute of fileNames) {
    const file = rootRelative(api, absolute);
    if (!file.startsWith('src/') || absolute.endsWith('.d.ts')) continue;
    const from = ownedBy(file);
    const contract = from && file === policy.modules[from].root + '/' + policy.modules[from].contract;
    const source = ts.createSourceFile(absolute, readFileSync(absolute, 'utf8'), ts.ScriptTarget.Latest, true);
    const imported = new Map();
    function record(rule, node, target, specifier, binding, kind) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push({ rule, file, target, specifier, binding, kind, line: line + 1, column: character + 1 });
    }
    function edge(node, spec, bindings, exported = false) {
      const specifier = spec.text;
      let resolved = ts.resolveModuleName(specifier, absolute, options, ts.sys, cache).resolvedModule?.resolvedFileName;
      if (resolved) resolved = realpathSync(resolved);
      const target = resolved ? rootRelative(api, resolved) : '';
      const to = ownedBy(target);
      const cross = from !== to;
      const guessed = specifier.startsWith('@/') ? 'src/' + specifier.slice(2)
        : specifier.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)) : '';
      for (const binding of bindings) {
        const kind = binding.type ? 'type' : 'runtime';
        if (!binding.type && target.startsWith('src/')) {
          const edges = runtimeEdges.get(file) ?? new Map();
          const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
          edges.set(target, { specifier, binding: binding.name, line: line + 1, column: character + 1 });
          runtimeEdges.set(file, edges);
        }
        if (binding.local && (from || to)) imported.set(binding.local, { target, specifier, binding: binding.name, kind, cross });
        const fail = rule => record(rule, node, target || guessed, specifier, binding.name, kind);
        if (!resolved && guessed && (from || ownedBy(guessed))) fail('unresolved-pilot-edge');
        for (const boundary of policy.importBoundaries ?? []) {
          if (inside(file, boundary.consumer) && inside(target || guessed, boundary.owner)) {
            const allowedConsumers = boundary.entryConsumers?.[target];
            if (!boundary.entries.includes(target) || allowedConsumers && !allowedConsumers.includes(file)) {
              fail('unapproved-domain-entry');
            }
          }
        }
        if (contract && !binding.type) fail('contract-runtime');
        if (resolved && cross && (from || to) && exported && !binding.type) fail('implementation-reexport');
        if (!to || !cross) continue;
        const definition = policy.modules[to];
        const entry = target.slice(definition.root.length + 1);
        if (entry === definition.contract) {
          if (!binding.type && !contract) fail('contract-runtime');
        } else if (entry !== definition.public && !(definition.composition[entry] ?? []).includes(file)) {
          fail('private-entry');
        }
        if (from && !binding.type && !policy.modules[from].runtime.includes(to)) fail('runtime-direction');
      }
    }
    function visit(node) {
      if (ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression))) {
        const model = namedProperty(node.expression.expression);
        for (const boundary of policy.importBoundaries ?? []) {
          if (inside(file, boundary.consumer) && boundary.delegates?.includes(model)) {
            record('foreign-domain-delegate', node, boundary.owner, '', model, 'runtime');
          }
        }
      }
      if (ts.isImportDeclaration(node) && literal(node.moduleSpecifier)) {
        edge(node, node.moduleSpecifier, importBindings(node.importClause));
      } else if (ts.isExportDeclaration(node) && literal(node.moduleSpecifier)) {
        edge(node, node.moduleSpecifier, exportBindings(node), true);
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && literal(node.argument.literal)) {
        edge(node, node.argument.literal, [{ name: node.qualifier?.getText(source) ?? '*', type: true }]);
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && literal(node.moduleReference.expression)) {
        edge(node, node.moduleReference.expression, [{ name: '*', local: node.name.text, type: node.isTypeOnly }]);
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || ts.isIdentifier(node.expression) && node.expression.text === 'require'
        || ts.isPropertyAccessExpression(node.expression) && node.expression.getText(source) === 'module.require')) {
        const parent = node.parent;
        const declaration = ts.isVariableDeclaration(parent) && parent.initializer === node ? parent.name : undefined;
        const bindings = declaration && ts.isObjectBindingPattern(declaration) ? declaration.elements.flatMap(element =>
          ts.isIdentifier(element.name) ? [{ name: (element.propertyName ?? element.name).getText(source), local: element.name.text, type: false }] : [])
          : [{ name: '*', local: declaration && ts.isIdentifier(declaration) ? declaration.text : undefined, type: false }];
        if (literal(node.arguments[0])) edge(node, node.arguments[0], bindings, ts.isExportAssignment(parent));
        else if (from || Object.hasOwn(policy.runtimeIsolation ?? {}, file)
          || (policy.importBoundaries ?? []).some(boundary => inside(file, boundary.consumer) && (boundary.entryConsumers || boundary.entries.length === 0))) {
          record('undeclared-dynamic-target', node, '', node.arguments[0]?.getText(source) ?? '', '*', 'runtime');
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    // Also catch re-exports through an imported binding or a simple module-level alias.
    const exports = [];
    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && !statement.isTypeOnly
        && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const member of statement.exportClause.elements) {
          if (!member.isTypeOnly) exports.push([member, (member.propertyName ?? member.name).text]);
        }
      } else if (ts.isExportAssignment(statement)) {
        exports.push([statement, referencedBinding(statement.expression)]);
      } else if (ts.isVariableStatement(statement)) {
        const exported = statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const original = imported.get(referencedBinding(declaration.initializer));
          if (original) imported.set(declaration.name.text, original);
          if (exported) exports.push([declaration, declaration.name.text]);
        }
      } else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)
        && statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const { left, right } = statement.expression;
        if (/^(?:module\.exports|exports)(?:$|\.|\[)/.test(left.getText(source))) {
          if (ts.isObjectLiteralExpression(right)) {
            for (const member of right.properties) {
              if (ts.isShorthandPropertyAssignment(member)) exports.push([member, member.name.text]);
              if (ts.isPropertyAssignment(member)) exports.push([member, referencedBinding(member.initializer)]);
              if (ts.isSpreadAssignment(member)) exports.push([member, referencedBinding(member.expression)]);
            }
          } else exports.push([statement, referencedBinding(right)]);
        }
      }
    }
    for (const [node, name] of exports) {
      const edge = imported.get(name);
      if (edge?.cross && edge.kind === 'runtime') {
        record('implementation-reexport', node, edge.target, edge.specifier, edge.binding, edge.kind);
      }
    }
    if (contract) {
      for (const node of source.statements) {
        if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node)
          || ts.isExportDeclaration(node) && !!node.moduleSpecifier
          || ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) continue;
        if (ts.isExportDeclaration(node) && exportBindings(node).every(binding => binding.type)) continue;
        record('contract-runtime', node, file, '', node.name?.getText(source) ?? '*', 'runtime');
      }
    }
  }
  for (const [root, forbidden] of Object.entries(policy.runtimeIsolation ?? {})) {
    if (!ts.sys.fileExists(path.join(api, root)) || !forbidden.every(file => file.endsWith('/')
      ? ts.sys.directoryExists(path.join(api, file)) : ts.sys.fileExists(path.join(api, file)))) {
      throw new Error('Missing runtime isolation endpoint: ' + root);
    }
    const visited = new Set([root]);
    const queue = [{ file: root, dependencyPath: [root] }];
    for (const item of queue) {
      for (const [target, edge] of runtimeEdges.get(item.file) ?? []) {
        if (visited.has(target)) continue;
        visited.add(target);
        const dependencyPath = [...item.dependencyPath, target];
        if (forbidden.some(file => file.endsWith('/') ? target.startsWith(file) : file === target)) {
          violations.push({ ...edge, rule: 'forbidden-runtime-path', file: item.file, target, kind: 'runtime', dependencyPath });
        } else queue.push({ file: target, dependencyPath });
      }
    }
  }
  return violations;
}

export function boundaryKey({ rule, file, target, specifier, binding, kind }) {
  return JSON.stringify([rule, file, target, specifier, binding, kind]);
}

export function compareBoundaryBaseline(violations, baseline) {
  const remaining = new Map();
  for (const item of baseline.exceptions) {
    const key = boundaryKey(item);
    if (remaining.has(key) || !item.owner?.trim() || !item.reason?.trim() || !item.closeWhen?.trim()
      || !Number.isSafeInteger(item.count) || item.count < 1) throw new Error('Invalid boundary exception: ' + key);
    remaining.set(key, { ...item });
  }
  const unexpected = [];
  for (const item of violations) {
    const current = remaining.get(boundaryKey(item));
    if (current && current.count > 0) current.count--;
    else unexpected.push(item);
  }
  return { unexpected, stale: [...remaining.values()].filter(item => item.count > 0) };
}

export function checkPilotBoundaries(api, policy, baseline) {
  const violations = findBoundaryViolations(api, policy);
  const { unexpected, stale } = compareBoundaryBaseline(violations, baseline);
  if (unexpected.length || stale.length) {
    throw new Error(JSON.stringify({ unexpected, stale }, null, 2));
  }
  return violations.length;
}
