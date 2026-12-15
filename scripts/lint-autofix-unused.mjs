#!/usr/bin/env node
/**
 * lint-autofix-unused: xoa/rename unused vars theo bao cao eslint no-unused-vars.
 *
 * An toan bang cac guard:
 *  1. Moi edit phai khop chinh xac ten identifier trong message eslint (tai offset do)
 *  2. Import chi xoa specifier duoc eslint bao; neu rong moi xoa ca statement
 *  3. Param duoc rename -> _name (giu arity, khong pha interface)
 *  4. Local var/decl chi xoa khi initializer "pure" (khong side-effect)
 *  5. Backup @@BACKUP_DIR@@ truoc khi ghi
 *
 * Chay: node scripts/lint-autofix-unused.mjs [--apply]
 *      (khong co --apply = dry-run)
 */
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const BACKUP = '/tmp/lintbackup-unused';
const APPLY = process.argv.includes('--apply');
const RULE = '@typescript-eslint/no-unused-vars';

function lintReport() {
  const res = spawnSync('npx', ['eslint', '.', '-f', 'json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (!res.stdout) {
    console.error('eslint failed:', res.stderr?.slice(0, 2000));
    process.exit(1);
  }
  return JSON.parse(res.stdout);
}

function lineStartsOf(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

/** Initializer khong co side-effect -> an toan xoa ca declaration. */
function isPureExpr(expr) {
  if (!expr) return true;
  switch (expr.kind) {
    case ts.SyntaxKind.ArrowFunction:
    case ts.SyntaxKind.FunctionExpression:
    case ts.SyntaxKind.ClassExpression:
    case ts.SyntaxKind.ObjectLiteralExpression:
    case ts.SyntaxKind.ArrayLiteralExpression:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.BigIntLiteral:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.Identifier:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.AsExpression:
    case ts.SyntaxKind.TypeAssertionExpression:
    case ts.SyntaxKind.NonNullExpression:
    case ts.SyntaxKind.ParenthesizedExpression:
      return true;
    case ts.SyntaxKind.TemplateExpression:
      return expr.templateSpans.every((s) => isPureExpr(s.expression));
    case ts.SyntaxKind.BinaryExpression:
      return isPureExpr(expr.left) && isPureExpr(expr.right);
    default:
      return false;
  }
}

function scriptKindFor(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs'))
    return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function removeStatement(node, edits, text, starts) {
  const s = node.getStart();
  const e = node.getEnd();
  const lineIdx = starts.findLastIndex((x) => x <= s);
  const lineStart = starts[lineIdx] ?? 0;
  const before = text.slice(lineStart, s).trim();
  let stmtEnd = e;
  while (stmtEnd < text.length && text[stmtEnd] === ';') stmtEnd++;
  if (before.length === 0) {
    let end = stmtEnd;
    if (text[end] === '\r') end++;
    if (text[end] === '\n') end++;
    edits.push({ start: lineStart, end, text: '' });
  } else {
    edits.push({ start: s, end: stmtEnd, text: '' });
  }
}

/** Thay `const x = <expr>;` bang `<expr>;` (giu nguyen side-effect). */
function replaceStatementWithExpression(stmt, initializer, edits, src, starts) {
  const s = stmt.getStart();
  const e = stmt.getEnd();
  const lineIdx = starts.findLastIndex((x) => x <= s);
  const lineStart = starts[lineIdx] ?? 0;
  const before = src.slice(lineStart, s).trim();
  const indent = src.slice(lineStart, s).match(/^\s*/)[0];
  let stmtEnd = e;
  while (stmtEnd < src.length && src[stmtEnd] === ';') stmtEnd++;
  const exprText = src.slice(initializer.getStart(), initializer.getEnd());
  const replacement = exprText + (stmtEnd > e ? ';' : '') + '\n';
  if (before.length === 0) {
    let end = stmtEnd;
    if (src[end] === '\r') end++;
    if (src[end] === '\n') end++;
    edits.push({ start: lineStart, end, text: indent + replacement });
  } else {
    edits.push({ start: s, end: stmtEnd, text: exprText + (stmtEnd > e ? ';' : '') });
  }
}

function removeFromList(node, list, edits) {
  const i = list.indexOf(node);
  if (i < 0) return;
  if (i > 0) edits.push({ start: list[i - 1].getEnd(), end: node.getEnd(), text: '' });
  else if (list.length > 1) edits.push({ start: node.getStart(), end: list[i + 1].getStart(), text: '' });
  else edits.push({ start: node.getStart(), end: node.getEnd(), text: '' });
}

const report = lintReport();
const summary = { changed: 0, manual: [], categories: {}, edits: 0 };

for (const fileResult of report) {
  const filePath = path.relative(ROOT, fileResult.filePath);
  const msgs = fileResult.messages.filter((m) => m.ruleId === RULE);
  if (msgs.length === 0) continue;
  const fullPath = fileResult.filePath;
  if (!fs.existsSync(fullPath)) continue;

  const text = fs.readFileSync(fullPath, 'utf8');
  const starts = lineStartsOf(text);
  const sf = ts.createSourceFile(fullPath, text, ts.ScriptTarget.ES2022, true, scriptKindFor(filePath));
  const edits = [];
  const bump = (k) => (summary.categories[k] = (summary.categories[k] || 0) + 1);
  const manual = (m, why) => summary.manual.push(`${filePath}:${m.line}:${m.column} ${why}`);

  const allIdents = new Set();
  const nodesAt = new Map();
  const walk = (node) => {
    if (ts.isIdentifier(node)) {
      allIdents.add(node.text);
      nodesAt.set(node.getStart(sf), node);
    }
    ts.forEachChild(node, walk);
  };
  walk(sf);

  const importGroups = new Map();
  const patternGroups = new Map();
  const getGroup = (map, key) => {
    if (!map.has(key)) map.set(key, []);
    return map.get(key);
  };

  for (const m of msgs) {
    // GUARD 1: ten identifier trong message phai khop text tai offset
    const nameMatch = m.message.match(/^'([^']+)'/);
    const expectName = nameMatch ? nameMatch[1] : null;
    const off = Math.min(starts[m.line - 1] + (m.column - 1), text.length);
    const node = nodesAt.get(off);
    if (!node || (expectName && node.text !== expectName)) {
      manual(m, `offset mismatch (expect '${expectName}', got '${node?.text}')`);
      continue;
    }
    const p = node.parent;

    if (ts.isImportSpecifier(p)) {
      getGroup(importGroups, p.parent.parent.parent).push({ kind: 'spec', node: p });
      bump('import-spec');
    } else if (ts.isImportClause(p) && p.name === node) {
      getGroup(importGroups, p.parent).push({ kind: 'default', node });
      bump('import-default');
    } else if (ts.isNamespaceImport(p)) {
      getGroup(importGroups, p.parent.parent).push({ kind: 'namespace', node });
      bump('import-namespace');
    } else if (p.kind === ts.SyntaxKind.Parameter && p.name === node) {
      let nn = '_' + node.text;
      while (allIdents.has(nn)) nn += '_';
      edits.push({ start: node.getStart(sf), end: node.getEnd(), text: nn });
      bump('param');
    } else if (ts.isTypeParameterDeclaration(p) && p.name === node) {
      // Generic type param khong dung -> doi ten thanh _name (giu arity)
      let nn = '_' + node.text;
      while (allIdents.has(nn)) nn += '_';
      edits.push({ start: node.getStart(sf), end: node.getEnd(), text: nn });
      bump('type-param');
    } else if (ts.isBindingElement(p)) {
      const pattern = enclosingPattern(node);
      if (pattern) getGroup(patternGroups, pattern).push(p);
      else manual(m, 'binding element khong thuoc pattern');
      bump('binding');
    } else if (ts.isVariableDeclaration(p) && p.name === node) {
      const stmt = p.parent.parent;
      if (p.parent.declarations.length !== 1 || !stmt || !ts.isVariableStatement(stmt)) {
        // nhieu declarator: chi xoa phan tu nay
        removeFromList(p, p.parent.declarations, edits);
        bump('var-decl');
        continue;
      }
      if (!p.initializer) {
        // khong co initializer -> xoa statement
        removeStatement(stmt, edits, text, starts);
        bump('var-decl');
        continue;
      }
      if (isPureExpr(p.initializer)) {
        removeStatement(stmt, edits, text, starts);
        bump('var-decl');
        continue;
      }
      // Initializer co the co side-effect (call/await/new): GIU LẠI expression,
      // bo binding. VD: const r = await f(); -> await f();
      const initText = text.slice(p.initializer.getStart(sf), p.initializer.getEnd());
      if (p.initializer.kind === ts.SyntaxKind.AwaitExpression) {
        replaceStatementWithExpression(stmt, p.initializer, edits, text, starts);
        bump('var-await');
      } else if (
        p.initializer.kind === ts.SyntaxKind.CallExpression ||
        p.initializer.kind === ts.SyntaxKind.NewExpression
      ) {
        replaceStatementWithExpression(stmt, p.initializer, edits, text, starts);
        bump('var-call');
      } else {
        manual(m, `var '${node.text}' initializer phuc tap: ${initText.slice(0, 60)}`);
        bump('var-impure');
      }
    } else if (
      (ts.isFunctionDeclaration(p) ||
        ts.isClassDeclaration(p) ||
        ts.isEnumDeclaration(p) ||
        ts.isModuleDeclaration(p) ||
        ts.isTypeAliasDeclaration(p) ||
        ts.isInterfaceDeclaration(p)) &&
      p.name === node
    ) {
      const mods = ts.canHaveModifiers(p) ? ts.getModifiers(p) : undefined;
      if (mods?.some((x) => x.kind === ts.SyntaxKind.ExportKeyword)) {
        manual(m, 'exported decl - khong xoa');
        continue;
      }
      removeStatement(p, edits, text, starts);
      bump('decl');
    } else {
      manual(m, `chua phan loai duoc: '${node.text}'`);
    }
  }

  for (const [decl, specs] of importGroups) {
    const named =
      decl.importClause?.namedBindings && ts.isNamedImports(decl.importClause.namedBindings)
        ? decl.importClause.namedBindings
        : null;
    const unusedSpecs = specs.filter((s) => s.kind === 'spec').map((s) => s.node);
    const removedSpecs = new Set(unusedSpecs);
    if (named && unusedSpecs.length > 0) {
      const elements = [...named.elements];
      const idxs = unusedSpecs.map((s) => elements.indexOf(s)).filter((i) => i >= 0);
      for (const i of idxs) removeFromList(elements[i], elements, edits);
    }
    // Dem bao nhieu binding con lai sau khi xoa
    const namedRemaining = named ? named.elements.filter((e) => !removedSpecs.has(e)).length : 0;
    const defaultUnused = specs.some((s) => s.kind === 'default' && decl.importClause?.name === s.node);
    const namespaceUnused = specs.some((s) => s.kind === 'namespace');
    const namedBindingsIsNamespace = decl.importClause?.namedBindings && ts.isNamespaceImport(decl.importClause.namedBindings);
    const defaultRemaining = decl.importClause?.name && !defaultUnused ? 1 : 0;
    const namespaceRemaining = namedBindingsIsNamespace && !namespaceUnused ? 1 : 0;
    if (namedRemaining + defaultRemaining + namespaceRemaining === 0) {
      // khong con binding nao -> xoa ca import statement (tranh de lai "import  from 'x'")
      removeStatement(decl, edits, text, starts);
      continue;
    }
    for (const s of specs.filter((x) => x.kind !== 'spec')) {
      let end = s.node.getEnd();
      const next = skipTrivia(text, end);
      if (text[next] === ',') end = next + 1;
      if (named && !decl.importClause?.name) {
        edits.push({ start: s.node.getStart(), end: skipTrivia(text, end), text: '' });
      } else {
        edits.push({ start: s.node.getStart(), end, text: '' });
      }
    }
  }

  for (const [pattern, elements] of patternGroups) {
    const all = [...pattern.elements];
    if (elements.length === all.length) {
      if (pattern.parent.kind === ts.SyntaxKind.Parameter) {
        edits.push({ start: pattern.getStart(), end: pattern.getEnd(), text: '_unused' });
      } else if (ts.isVariableDeclaration(pattern.parent) && pattern.parent.name === pattern) {
        const decl = pattern.parent;
        // for-of/for-in: pattern rỗng -> _unused (khong duoc xoa binding)
        const declList = decl.parent;
        if (
          declList &&
          ts.isVariableDeclarationList(declList) &&
          declList.parent &&
          (ts.isForOfStatement(declList.parent) || ts.isForInStatement(declList.parent))
        ) {
          edits.push({ start: pattern.getStart(), end: pattern.getEnd(), text: '_unused' });
          continue;
        }
        const stmt = decl.parent.parent;
        const single = decl.parent.declarations.length === 1 && stmt && ts.isVariableStatement(stmt);
        if (decl.initializer && !isPureExpr(decl.initializer) && single) {
          // pattern rỗng + initializer có side-effect: giữ lại expression
          replaceStatementWithExpression(stmt, decl.initializer, edits, text, starts);
        } else if (single) {
          removeStatement(stmt, edits, text, starts);
        } else {
          removeFromList(decl, decl.parent.declarations, edits);
        }
      } else if (ts.isBindingElement(pattern.parent) && pattern.parent.name === pattern) {
        edits.push({ start: pattern.getStart(), end: pattern.getEnd(), text: '_unused' });
      } else {
        summary.manual.push(`${filePath}:${m_line(pattern)} pattern rong - khong dinh duoc parent`);
      }
    } else {
      for (const el of elements) removeFromList(el, all, edits);
    }
  }

  if (edits.length === 0) continue;
  edits.sort((a, b) => b.start - a.start);
  const final = [];
  let lastStart = Infinity;
  for (const e of edits) {
    if (e.end > lastStart) continue; // bo edit chong cheo
    final.push(e);
    lastStart = e.start;
  }
  let out = text;
  for (const e of final) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  if (out !== text) {
    summary.edits += final.length;
    if (APPLY) {
      const backupPath = path.join(BACKUP, filePath);
      fs.mkdirSync(path.dirname(backupPath), { recursive: true });
      fs.copyFileSync(fullPath, backupPath);
      fs.writeFileSync(fullPath, out);
    }
    summary.changed++;
  }
}

function skipTrivia(text, pos) {
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) pos++;
  return pos;
}

function enclosingPattern(node) {
  let cur = node.parent;
  while (cur) {
    if (ts.isBindingPattern(cur)) return cur;
    if (ts.isBindingElement(cur)) {
      cur = cur.parent; // nested destructuring: len them mot cap
      continue;
    }
    return null;
  }
  return null;
}

function m_line(node) {
  const sf = node.getSourceFile();
  return sf ? sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 : '?';
}

console.log(
  JSON.stringify(
    { apply: APPLY, changed: summary.changed, edits: summary.edits, categories: summary.categories, manual: summary.manual.length },
    null,
    1,
  ),
);
console.log('--- manual (25) ---');
summary.manual.slice(0, 25).forEach((x) => console.log(x));