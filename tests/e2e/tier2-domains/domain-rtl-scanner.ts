import ts from 'typescript';
import { readTextRel } from '../helpers/workspace-inspector.js';

export interface PhysicalTailwindViolation {
  file: string;
  line: number;
  className: string;
}

const STYLE_ATTR_NAME_REGEX = /^(?:class|className)$|class(?:Name|Names|es)?$/i;
const STYLE_PROP_NAME_REGEX = /^(?:class|className|cls)$|class(?:Name|Names|es)?$/i;
const STYLE_VAR_NAME_REGEX = /^(?:cls|tw)$|class(?:Name|Names|es)?$/i;
const STYLE_FN_NAME_REGEX = /class(?:Name|Names|es)?$/i;
const STYLE_HELPER_FN_REGEX = /^(?:cn|clsx|twMerge|cva|cx|classNames|classnames)$/;

/**
 * Matches physical directional Tailwind utility names once variant prefixes
 * (`md:`, `[&>svg]:`, `data-[state=open]:`, `max-md:`, `peer-hover:`, etc.)
 * and optional leading `!` important modifier have been stripped.
 */
const PHYSICAL_UTILITY_REGEX =
  /^(?:-?(?:ml|mr|pl|pr)-[^\s"'`;{}]+|text-(?:left|right)|border-(?:l|r)(?:-[^\s"'`;{}]+)?|rounded-(?:l|r|tl|tr|bl|br)(?:-[^\s"'`;{}]+)?|-?(?:left|right)-[^\s"'`;{}]+)$/;

export const FLOAT_MONETARY_MATH_REGEX =
  /(?:Number|parseFloat)\s*\((?:\([^()]*\)|[^()])*\)\s*[*/+-]|[*/+-]\s*(?:Number|parseFloat)\s*\(/;

function extractTailwindUtility(rawToken: string): string {
  let bracketDepth = 0;
  let lastColonAtDepth0 = -1;
  for (let i = 0; i < rawToken.length; i++) {
    const ch = rawToken.charAt(i);
    if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (ch === ':' && bracketDepth === 0) {
      lastColonAtDepth0 = i;
    }
  }
  const withoutVariant =
    lastColonAtDepth0 >= 0 ? rawToken.slice(lastColonAtDepth0 + 1) : rawToken;
  return withoutVariant.replace(/^!/, '');
}

export function isPhysicalTailwindToken(rawToken: string): boolean {
  const token = rawToken.trim();
  if (!token) {
    return false;
  }
  const utility = extractTailwindUtility(token);
  return PHYSICAL_UTILITY_REGEX.test(utility);
}

function getPropertyNameText(name: ts.PropertyName, sf: ts.SourceFile): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return name.getText(sf);
}

function getCalleeName(expr: ts.LeftHandSideExpression, sf: ts.SourceFile): string {
  if (ts.isIdentifier(expr)) {
    return expr.text;
  }
  if (ts.isPropertyAccessExpression(expr)) {
    return expr.name.text;
  }
  return expr.getText(sf);
}

function collectLiteralTokensInSubtree(
  sf: ts.SourceFile,
  root: ts.Node,
  allowPhysicalLines: Set<number>,
  file: string,
  out: PhysicalTailwindViolation[],
): void {
  function pushTextTokens(node: ts.Node, text: string): void {
    const startLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const subLines = text.split(/\r?\n/);
    for (let offset = 0; offset < subLines.length; offset++) {
      const lineNo = startLine + offset;
      if (allowPhysicalLines.has(lineNo)) {
        continue;
      }
      const lineStr = subLines[offset] ?? '';
      for (const token of lineStr.split(/\s+/)) {
        if (isPhysicalTailwindToken(token)) {
          out.push({ file, line: lineNo, className: token });
        }
      }
    }
  }

  function visit(node: ts.Node): void {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      pushTextTokens(node, node.text);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      pushTextTokens(node.head, node.head.text);
      for (const span of node.templateSpans) {
        visit(span.expression);
        pushTextTokens(span.literal, span.literal.text);
      }
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(root);
}

export function scanSourceForPhysicalTailwind(
  file: string,
  content: string,
): PhysicalTailwindViolation[] {
  const violations: PhysicalTailwindViolation[] = [];
  const rawLines = content.split(/\r?\n/);
  const allowPhysicalLines = new Set<number>();
  for (let idx = 0; idx < rawLines.length; idx++) {
    if ((rawLines[idx] ?? '').includes('rtl-allow-physical')) {
      allowPhysicalLines.add(idx + 1);
    }
  }

  if (file.endsWith('.css')) {
    const cleanCss = content.replace(/\/\*[\s\S]*?\*\//g, (match) =>
      match.replace(/[^\r\n]/g, ' '),
    );
    const applyRegex = /@apply\s+([\s\S]*?)(?:;|(?=\}))/g;
    let match: RegExpExecArray | null;
    while ((match = applyRegex.exec(cleanCss)) !== null) {
      const body = match[1] ?? '';
      const bodyStartIdx = match.index + match[0].indexOf(body);
      const baseLine = cleanCss.slice(0, bodyStartIdx).split(/\r?\n/).length;
      const bodyLines = body.split(/\r?\n/);
      for (let offset = 0; offset < bodyLines.length; offset++) {
        const lineNo = baseLine + offset;
        if (allowPhysicalLines.has(lineNo)) {
          continue;
        }
        for (const rawToken of (bodyLines[offset] ?? '').split(/\s+/)) {
          const token = rawToken.replace(/;+$/, '');
          if (isPhysicalTailwindToken(token)) {
            violations.push({ file, line: lineNo, className: token });
          }
        }
      }
    }
    return violations;
  }

  const scriptKind = file.endsWith('.tsx') || file.endsWith('.jsx')
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKind);

  function walk(node: ts.Node, inStyleFunction = false): void {
    if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sf);
      if (STYLE_ATTR_NAME_REGEX.test(attrName) && node.initializer) {
        collectLiteralTokensInSubtree(sf, node.initializer, allowPhysicalLines, file, violations);
        return;
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = getCalleeName(node.expression, sf);
      if (STYLE_HELPER_FN_REGEX.test(callee)) {
        for (const arg of node.arguments) {
          collectLiteralTokensInSubtree(sf, arg, allowPhysicalLines, file, violations);
        }
        return;
      }
    }

    if (ts.isPropertyAssignment(node)) {
      const propName = getPropertyNameText(node.name, sf);
      if (STYLE_PROP_NAME_REGEX.test(propName)) {
        collectLiteralTokensInSubtree(sf, node.initializer, allowPhysicalLines, file, violations);
        return;
      }
    }

    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (STYLE_VAR_NAME_REGEX.test(node.name.text)) {
        if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) {
          if (ts.isBlock(node.initializer.body)) {
            walk(node.initializer.body, true);
          } else {
            collectLiteralTokensInSubtree(
              sf,
              node.initializer.body,
              allowPhysicalLines,
              file,
              violations,
            );
          }
          return;
        }
        collectLiteralTokensInSubtree(sf, node.initializer, allowPhysicalLines, file, violations);
        return;
      }
    }

    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      const fnName = node.name ? getPropertyNameText(node.name, sf) : '';
      const isStyleFn = Boolean(fnName && STYLE_FN_NAME_REGEX.test(fnName));
      if (node.body) {
        walk(node.body, isStyleFn);
      }
      return;
    }

    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      walk(node.body, false);
      return;
    }

    if (inStyleFunction && ts.isReturnStatement(node) && node.expression) {
      collectLiteralTokensInSubtree(sf, node.expression, allowPhysicalLines, file, violations);
      return;
    }

    ts.forEachChild(node, (child) => walk(child, inStyleFunction));
  }

  walk(sf);
  return violations;
}

export function findPhysicalTailwindInFiles(relFiles: string[]): PhysicalTailwindViolation[] {
  const hits: PhysicalTailwindViolation[] = [];
  for (const file of relFiles) {
    hits.push(...scanSourceForPhysicalTailwind(file, readTextRel(file)));
  }
  return hits;
}

export function stripTsComments(file: string, content: string): string {
  const scriptKind = file.endsWith('.tsx') || file.endsWith('.jsx')
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKind);
  return ts.createPrinter({ removeComments: true }).printFile(sf);
}
