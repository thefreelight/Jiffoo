// Proposal only: the sample policy never scans or restricts production modules.
import assert from 'node:assert/strict';
import path from 'node:path/posix';
import test from 'node:test';
import ts from 'typescript';

const policy = {
  checkout: { public: ['index', 'contracts'], values: ['catalog'], types: ['catalog'] },
  catalog: { public: ['index', 'contracts'], values: [], types: ['checkout'] },
};

function check(sourcePath, code) {
  const source = ts.createSourceFile(sourcePath, code, ts.ScriptTarget.Latest, true);
  const from = sourcePath.split('/')[1];
  const findings = [];
  const edge = (specifier, typeOnly, reexport = false) => {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return;
    const name = specifier.text;
    const target = name.startsWith('.') ? path.normalize(path.join(path.dirname(sourcePath), name))
      : name.startsWith('@/') ? 'src/' + name.slice(2) : name;
    const [, to, ...entry] = target.replace(/\.[cm]?tsx?$/, '').split('/');
    if (!Object.hasOwn(policy, to) || from === to) return;
    if (!policy[to].public.includes((entry.join('/') || 'index'))) findings.push('private-entry');
    else if (reexport) findings.push('foreign-reexport');
    else if (!(typeOnly ? policy[from].types : policy[from].values).includes(to)) findings.push('dependency-direction');
  };
  const visit = node => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly = clause?.isTypeOnly || !!(!clause?.name && bindings && ts.isNamedImports(bindings)
        && bindings.elements.length && bindings.elements.every(element => element.isTypeOnly));
      edge(node.moduleSpecifier, typeOnly);
    } else if (ts.isExportDeclaration(node)) {
      edge(node.moduleSpecifier, node.isTypeOnly, true);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      edge(node.argument.literal, true);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      if (!node.arguments[0] || !ts.isStringLiteral(node.arguments[0])) findings.push('unreviewed-dynamic-target');
      else edge(node.arguments[0], false);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

test('fitness prototype accepts a directed import through the declared public entry', () => {
  assert.deepEqual(check('src/checkout/use.ts', "import { price } from '@/catalog/index';"), []);
  assert.deepEqual(check('src/catalog/use.ts', "import type { Basket } from '@/checkout/contracts';"), []);
  assert.deepEqual(check('src/catalog/use.ts', "type Basket = import('@/checkout/contracts').Basket; type Quote = typeof import('@/checkout/index').quote;"), []);
});

test('fitness prototype rejects deep imports via alias, relative path and deferred loading', () => {
  const prefix = 'src/checkout/use.ts';
  assert.deepEqual(check(prefix, "import { x } from '@/catalog/internal/x';"), ['private-entry']);
  assert.deepEqual(check(prefix, "import type { X } from '../catalog/internal/x';"), ['private-entry']);
  assert.deepEqual(check(prefix, "const x = import('@/catalog/internal/x');"), ['private-entry']);
  assert.deepEqual(check(prefix, "const x = require('../catalog/internal/x');"), ['private-entry']);
});

test('fitness prototype rejects a forbidden reverse value dependency and re-export laundering', () => {
  assert.deepEqual(check('src/catalog/use.ts', "import { type Basket, quote } from '@/checkout/index';"), ['dependency-direction']);
  assert.deepEqual(check('src/checkout/index.ts', "export * from '@/catalog/index';"), ['foreign-reexport']);
  assert.deepEqual(check('src/catalog/use.ts', "const x = import(target);"), ['unreviewed-dynamic-target']);
});
