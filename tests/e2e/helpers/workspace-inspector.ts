import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './env.js';

const DEFAULT_IGNORE_DIRS = new Set([
  'node_modules',
  '.next',
  'dist',
  '.git',
  'coverage',
  '.turbo',
]);

export function existsRel(relPath: string): boolean {
  return fs.existsSync(path.join(REPO_ROOT, relPath));
}

export function readTextRel(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

export function readJsonRel<T = unknown>(relPath: string): T {
  return JSON.parse(readTextRel(relPath)) as T;
}

const DOT_ENV_FILE_REGEX = /^\.env(?:\..+)?$/;

export function listFilesRel(
  relDir: string,
  opts: {
    extensions?: string[];
    ignoreDirs?: string[];
    fileMatcher?: (fileName: string) => boolean;
  } = {},
): string[] {
  const startDir = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(startDir)) {
    return [];
  }
  const ignoreDirs = new Set([...DEFAULT_IGNORE_DIRS, ...(opts.ignoreDirs ?? [])]);
  const hasFilter = Boolean((opts.extensions && opts.extensions.length > 0) || opts.fileMatcher);
  const results: string[] = [];

  function walk(currentAbs: string): void {
    const entries = fs.readdirSync(currentAbs, { withFileTypes: true });
    for (const entry of entries) {
      const abs = path.join(currentAbs, entry.name);
      const rel = path.relative(REPO_ROOT, abs).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        if (ignoreDirs.has(entry.name) || rel === 'tests/e2e' || rel.startsWith('tests/e2e/')) {
          continue;
        }
        walk(abs);
      } else if (entry.isFile()) {
        if (hasFilter) {
          const extMatch =
            opts.extensions && opts.extensions.length > 0
              ? opts.extensions.some((ext) => entry.name.endsWith(ext))
              : false;
          const customMatch = opts.fileMatcher ? opts.fileMatcher(entry.name) : false;
          if (!extMatch && !customMatch) {
            continue;
          }
        }
        results.push(rel);
      }
    }
  }

  walk(startDir);
  return results.sort();
}

export interface PrivacyViolation {
  file: string;
  line: number;
  match: string;
  rule: string;
}

const PRIVACY_PATTERNS: Array<{ rule: string; regex: RegExp }> = [
  { rule: 'Banned next/font/google', regex: /next\/font\/google/i },
  { rule: 'Banned Google Fonts CDN', regex: /fonts\.(googleapis|gstatic)\.com/i },
  { rule: 'Banned Google APIs/SDK', regex: /(?:^|[^\w])([a-z0-9-]+\.)?googleapis\.com/i },
  { rule: 'Banned Google Tag Manager', regex: /googletagmanager\.com/i },
  { rule: 'Banned Google Analytics', regex: /google-analytics\.com|\bgtag\s*\(/i },
  { rule: 'Banned @next/third-parties/google', regex: /@next\/third-parties\/google/i },
  { rule: 'Banned Firebase SDK', regex: /['"]firebase(?:\/|['"])/i },
  { rule: 'Banned PostHog/Mixpanel/Segment/Vercel Analytics', regex: /posthog|mixpanel|segment\.io|@vercel\/analytics/i },
];

export function findPrivacyAndGoogleViolations(): PrivacyViolation[] {
  const codeExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css', '.html'];
  const envMatcher = (name: string): boolean => DOT_ENV_FILE_REGEX.test(name);

  const candidateFiles = new Set<string>([
    ...listFilesRel('apps', { extensions: codeExtensions, fileMatcher: envMatcher }),
    ...listFilesRel('packages', { extensions: codeExtensions, fileMatcher: envMatcher }),
  ]);

  for (const rootFile of ['package.json', 'turbo.json', 'pnpm-workspace.yaml', 'docker-compose.yml']) {
    if (existsRel(rootFile)) {
      candidateFiles.add(rootFile);
    }
  }

  if (fs.existsSync(REPO_ROOT)) {
    for (const entry of fs.readdirSync(REPO_ROOT, { withFileTypes: true })) {
      if (entry.isFile() && DOT_ENV_FILE_REGEX.test(entry.name)) {
        candidateFiles.add(entry.name);
      }
    }
  }

  const violations: PrivacyViolation[] = [];
  for (const relFile of [...candidateFiles].sort()) {
    const content = readTextRel(relFile);
    const lines = content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx] ?? '';
      for (const { rule, regex } of PRIVACY_PATTERNS) {
        const match = lineText.match(regex);
        if (match) {
          violations.push({
            file: relFile,
            line: idx + 1,
            match: match[0],
            rule,
          });
        }
      }
    }
  }
  return violations;
}

export interface TelemetryCheckResult {
  envExampleOk: boolean;
  turboOrPkgOk: boolean;
  nextConfigOk: boolean | null;
  details: string[];
}

export function checkTelemetryDisabled(): TelemetryCheckResult {
  const details: string[] = [];
  let envExampleOk = false;
  let turboOrPkgOk = false;
  let nextConfigOk: boolean | null = null;

  if (existsRel('.env.example')) {
    const envExample = readTextRel('.env.example');
    envExampleOk = /NEXT_TELEMETRY_DISABLED\s*=\s*["']?1["']?/.test(envExample);
    if (!envExampleOk) {
      details.push('.env.example missing NEXT_TELEMETRY_DISABLED=1');
    }
  } else {
    details.push('.env.example does not exist');
  }

  const turboText = existsRel('turbo.json') ? readTextRel('turbo.json') : '';
  const pkgText = existsRel('package.json') ? readTextRel('package.json') : '';
  turboOrPkgOk =
    /NEXT_TELEMETRY_DISABLED/.test(turboText) || /NEXT_TELEMETRY_DISABLED/.test(pkgText);
  if (!turboOrPkgOk) {
    details.push('Neither turbo.json nor root package.json configures NEXT_TELEMETRY_DISABLED');
  }

  const webConfigs = ['apps/web/next.config.ts', 'apps/web/next.config.mjs', 'apps/web/next.config.js'];
  const existingWebConfig = webConfigs.find((p) => existsRel(p));
  if (existingWebConfig) {
    const nextCfg = readTextRel(existingWebConfig);
    nextConfigOk =
      /NEXT_TELEMETRY_DISABLED/.test(nextCfg) || /telemetry\s*:\s*false/.test(nextCfg);
    if (!nextConfigOk) {
      details.push(`${existingWebConfig} does not mention NEXT_TELEMETRY_DISABLED or telemetry: false`);
    }
  }

  return { envExampleOk, turboOrPkgOk, nextConfigOk, details };
}

export interface NumericColumnViolation {
  file: string;
  column: string;
  kind: 'money' | 'qty_or_rate' | 'float_banned';
  found: string;
  expected: string;
}

export interface DrizzleSchemaInspectionResult {
  schemaFilesFound: string[];
  missingSchemaFiles: string[];
  tableNames: string[];
  numericColumnsChecked: number;
  violations: NumericColumnViolation[];
}

export const EXPECTED_SCHEMA_FILES = [
  'org.schema.ts',
  'iam.schema.ts',
  'platform.schema.ts',
  'master-data.schema.ts',
  'inventory.schema.ts',
  'commercial.schema.ts',
  'accounting.schema.ts',
] as const;

const QTY_RATE_WORDS = new Set([
  'qty',
  'quantity',
  'factor',
  'rate',
  'percentage',
  'percent',
  'conversion',
]);

function splitColumnWords(colName: string): string[] {
  return colName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function classifyNumericColumn(colName: string): 'money' | 'qty_or_rate' {
  const words = splitColumnWords(colName);
  if (words.some((word) => QTY_RATE_WORDS.has(word))) {
    return 'qty_or_rate';
  }
  return 'money';
}

const REGEX_PREV_CHARS = new Set([
  '',
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '&',
  '|',
  '?',
  '~',
  '^',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
]);

const REGEX_PREV_WORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'in',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'else',
  'do',
]);

function canStartRegex(lastNonWsChar: string, lastWord: string, prevDotWord: boolean): boolean {
  if (REGEX_PREV_CHARS.has(lastNonWsChar)) {
    return true;
  }
  if (!prevDotWord && REGEX_PREV_WORDS.has(lastWord)) {
    return true;
  }
  return false;
}

function stripComments(source: string): string {
  const out: string[] = [];
  let mode: 'code' | 'single' | 'double' | 'template' | 'regex' | 'lineComment' | 'blockComment' = 'code';
  const templateExprStack: number[] = [];
  let lastNonWsChar = '';
  let currentWord = '';
  let lastWord = '';
  let prevDotWord = false;
  let currentWordAfterDot = false;
  let escaped = false;
  let regexInCharClass = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);

    if (mode === 'lineComment') {
      if (ch === '\n') {
        out.push('\n');
        mode = 'code';
      } else if (ch === '\r') {
        out.push('\r');
      }
      continue;
    }

    if (mode === 'blockComment') {
      if (ch === '*' && next === '/') {
        out.push('  ');
        i += 1;
        mode = 'code';
      } else if (ch === '\n' || ch === '\r') {
        out.push(ch);
      } else {
        out.push(' ');
      }
      continue;
    }

    if (mode === 'single' || mode === 'double') {
      out.push(ch);
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if ((mode === 'single' && ch === "'") || (mode === 'double' && ch === '"') || ch === '\n') {
        lastNonWsChar = mode === 'single' ? "'" : '"';
        lastWord = '';
        mode = 'code';
      }
      continue;
    }

    if (mode === 'regex') {
      out.push(ch);
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '[') {
        regexInCharClass = true;
        continue;
      }
      if (ch === ']' && regexInCharClass) {
        regexInCharClass = false;
        continue;
      }
      if ((ch === '/' && !regexInCharClass) || ch === '\n') {
        lastNonWsChar = '/';
        lastWord = '';
        mode = 'code';
      }
      continue;
    }

    if (mode === 'template') {
      out.push(ch);
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '$' && next === '{') {
        out.push('{');
        i += 1;
        templateExprStack.push(1);
        lastNonWsChar = '{';
        lastWord = '';
        currentWord = '';
        mode = 'code';
        continue;
      }
      if (ch === '`') {
        lastNonWsChar = '`';
        lastWord = '';
        mode = 'code';
      }
      continue;
    }

    // mode === 'code'
    if (ch === '/' && next === '/') {
      mode = 'lineComment';
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      out.push('  ');
      mode = 'blockComment';
      i += 1;
      continue;
    }

    if (ch === "'") {
      out.push(ch);
      mode = 'single';
      escaped = false;
      currentWord = '';
      continue;
    }
    if (ch === '"') {
      out.push(ch);
      mode = 'double';
      escaped = false;
      currentWord = '';
      continue;
    }
    if (ch === '`') {
      out.push(ch);
      mode = 'template';
      escaped = false;
      currentWord = '';
      continue;
    }
    if (ch === '/' && source.charAt(i - 1) !== '<' && canStartRegex(lastNonWsChar, lastWord, prevDotWord)) {
      out.push(ch);
      mode = 'regex';
      escaped = false;
      regexInCharClass = false;
      currentWord = '';
      continue;
    }

    out.push(ch);

    if (templateExprStack.length > 0) {
      if (ch === '{') {
        const top = templateExprStack[templateExprStack.length - 1];
        if (top !== undefined) {
          templateExprStack[templateExprStack.length - 1] = top + 1;
        }
      } else if (ch === '}') {
        const top = templateExprStack[templateExprStack.length - 1];
        if (top !== undefined) {
          if (top <= 1) {
            templateExprStack.pop();
            mode = 'template';
            escaped = false;
            currentWord = '';
            continue;
          }
          templateExprStack[templateExprStack.length - 1] = top - 1;
        }
      }
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      if (currentWord === '') {
        currentWordAfterDot = lastNonWsChar === '.';
      }
      currentWord += ch;
      lastNonWsChar = ch;
    } else {
      if (currentWord !== '') {
        lastWord = currentWord;
        prevDotWord = currentWordAfterDot;
        currentWord = '';
      }
      if (!/\s/.test(ch)) {
        lastNonWsChar = ch;
        lastWord = '';
        prevDotWord = false;
      }
    }
  }

  return out.join('');
}

export function inspectDrizzleNumericPrecision(): DrizzleSchemaInspectionResult {
  const schemaBase = 'packages/database/src/schema';
  const schemaFilesFound: string[] = [];
  const missingSchemaFiles: string[] = [];
  const tableNames: string[] = [];
  const violations: NumericColumnViolation[] = [];
  let numericColumnsChecked = 0;

  for (const fileName of EXPECTED_SCHEMA_FILES) {
    const rel = `${schemaBase}/${fileName}`;
    if (!existsRel(rel)) {
      missingSchemaFiles.push(fileName);
      continue;
    }
    schemaFilesFound.push(fileName);
    const source = stripComments(readTextRel(rel));

    const tableRegex = /pgTable\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
    let tableMatch: RegExpExecArray | null;
    while ((tableMatch = tableRegex.exec(source)) !== null) {
      if (tableMatch[1]) {
        tableNames.push(tableMatch[1]);
      }
    }

    const floatRegex = /\b(real|doublePrecision|float)\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
    let floatMatch: RegExpExecArray | null;
    while ((floatMatch = floatRegex.exec(source)) !== null) {
      violations.push({
        file: rel,
        column: floatMatch[2] ?? 'unknown',
        kind: 'float_banned',
        found: floatMatch[1] ?? 'float',
        expected: 'numeric(..., { precision: 19, scale: 4 | 6 })',
      });
    }

    const numericRegex =
      /\b(?:numeric|decimal)\s*\(\s*['"]([a-zA-Z0-9_]+)['"]\s*(?:,\s*(?:\{([^}]*)\})?)?\s*\)/gs;
    let numMatch: RegExpExecArray | null;
    while ((numMatch = numericRegex.exec(source)) !== null) {
      numericColumnsChecked += 1;
      const colName = numMatch[1] ?? '';
      const optsBody = numMatch[2];
      const kind = classifyNumericColumn(colName);
      const expectedScale = kind === 'qty_or_rate' ? 6 : 4;

      if (optsBody === undefined) {
        violations.push({
          file: rel,
          column: colName,
          kind,
          found: 'unbounded (missing precision/scale)',
          expected: `precision=19, scale=${expectedScale}`,
        });
        continue;
      }

      const precisionMatch = optsBody.match(/precision\s*:\s*(\d+)/);
      const scaleMatch = optsBody.match(/scale\s*:\s*(\d+)/);
      if (!precisionMatch && !scaleMatch) {
        violations.push({
          file: rel,
          column: colName,
          kind,
          found: 'unbounded (missing precision/scale)',
          expected: `precision=19, scale=${expectedScale}`,
        });
        continue;
      }

      const precision = precisionMatch ? Number(precisionMatch[1]) : NaN;
      const scale = scaleMatch ? Number(scaleMatch[1]) : NaN;

      if (precision !== 19 || scale !== expectedScale) {
        violations.push({
          file: rel,
          column: colName,
          kind,
          found: `precision=${precision}, scale=${scale}`,
          expected: `precision=19, scale=${expectedScale}`,
        });
      }
    }
  }

  return {
    schemaFilesFound,
    missingSchemaFiles,
    tableNames,
    numericColumnsChecked,
    violations,
  };
}

export interface RtlInspectionResult {
  scannedFiles: number;
  physicalViolations: Array<{ file: string; line: number; className: string }>;
  logicalHits: number;
  localeLayoutChecks: {
    layoutFound: boolean;
    hasLtrEn: boolean;
    hasRtlAr: boolean;
  };
}

const PHYSICAL_TAILWIND_REGEX =
  /(?:^|[\s"'`;])((?:(?:sm|md|lg|xl|2xl|hover|focus|active|disabled|dark|rtl|ltr|group-hover|first|last|print|focus-within|focus-visible):)*?!?(?:-?(?:ml|mr|pl|pr)-[a-z0-9\[\]./-]+|(?:text-left|text-right|border-l|border-r|rounded-l|rounded-r)(?:-[a-z0-9\[\]./-]+)?))(?=$|[\s"'`;])/g;

const LOGICAL_TAILWIND_REGEX =
  /\b(?:ms|me|ps|pe|text-start|text-end|border-s|border-e|rounded-s|rounded-e|start|end)-[a-z0-9\[\]./]+|\b(?:text-start|text-end)\b/g;

function extractTsStyleStringChunks(source: string): Array<{ line: number; text: string }> {
  const chunks: Array<{ line: number; text: string }> = [];
  let mode: 'code' | 'single' | 'double' | 'template' | 'regex' | 'lineComment' | 'blockComment' = 'code';
  const templateExprStack: number[] = [];
  let line = 1;
  let lastNonWsChar = '';
  let currentWord = '';
  let lastWord = '';
  let prevDotWord = false;
  let currentWordAfterDot = false;
  let escaped = false;
  let regexInCharClass = false;
  let doubleAllowMultiline = false;

  let inImportStmt = false;
  let importParenDepth = 0;
  let importBraceDepth = 0;
  let importSawFromString = false;

  let buf = '';
  let bufStartLine = 1;
  let pendingLineChunks: Array<{ line: number; text: string }> = [];

  const flushTemplateBuf = () => {
    if (buf.length > 0) {
      chunks.push({ line: bufStartLine, text: buf });
      buf = '';
    }
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);

    if (mode === 'lineComment') {
      if (ch === '\n') {
        line += 1;
        if (inImportStmt && importParenDepth === 0 && importBraceDepth === 0 && importSawFromString) {
          inImportStmt = false;
        }
        mode = 'code';
      }
      continue;
    }

    if (mode === 'blockComment') {
      if (ch === '\n') {
        line += 1;
      }
      if (ch === '*' && next === '/') {
        i += 1;
        mode = 'code';
      }
      continue;
    }

    if (mode === 'single') {
      if (escaped) {
        buf += ch;
        if (ch === '\n') {
          line += 1;
        }
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        buf += ch;
        escaped = true;
        continue;
      }
      if (ch === '\n') {
        // Unclosed single quote (e.g., apostrophe in JSX text): discard and reset
        buf = '';
        line += 1;
        mode = 'code';
        continue;
      }
      if (ch === "'") {
        if (!inImportStmt && buf.length > 0) {
          chunks.push({ line: bufStartLine, text: buf });
        }
        if (inImportStmt) {
          importSawFromString = true;
        }
        buf = '';
        lastNonWsChar = "'";
        lastWord = '';
        mode = 'code';
        continue;
      }
      buf += ch;
      continue;
    }

    if (mode === 'double') {
      if (escaped) {
        buf += ch;
        if (ch === '\n') {
          line += 1;
        }
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        buf += ch;
        escaped = true;
        continue;
      }
      if (ch === '\n') {
        if (!doubleAllowMultiline) {
          buf = '';
          pendingLineChunks = [];
          line += 1;
          mode = 'code';
          continue;
        }
        if (!inImportStmt && buf.length > 0) {
          pendingLineChunks.push({ line, text: buf });
        }
        buf = '';
        line += 1;
        bufStartLine = line;
        continue;
      }
      if (ch === '"') {
        if (!inImportStmt) {
          for (const item of pendingLineChunks) {
            chunks.push(item);
          }
          if (buf.length > 0) {
            chunks.push({ line: bufStartLine, text: buf });
          }
        }
        if (inImportStmt) {
          importSawFromString = true;
        }
        buf = '';
        pendingLineChunks = [];
        lastNonWsChar = '"';
        lastWord = '';
        mode = 'code';
        continue;
      }
      buf += ch;
      continue;
    }

    if (mode === 'regex') {
      if (escaped) {
        if (ch === '\n') {
          line += 1;
        }
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '[') {
        regexInCharClass = true;
        continue;
      }
      if (ch === ']' && regexInCharClass) {
        regexInCharClass = false;
        continue;
      }
      if (ch === '\n') {
        line += 1;
        lastNonWsChar = '/';
        lastWord = '';
        mode = 'code';
        continue;
      }
      if (ch === '/' && !regexInCharClass) {
        lastNonWsChar = '/';
        lastWord = '';
        mode = 'code';
      }
      continue;
    }

    if (mode === 'template') {
      if (escaped) {
        buf += ch;
        if (ch === '\n') {
          line += 1;
        }
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        buf += ch;
        escaped = true;
        continue;
      }
      if (ch === '\n') {
        flushTemplateBuf();
        line += 1;
        bufStartLine = line;
        continue;
      }
      if (ch === '$' && next === '{') {
        flushTemplateBuf();
        i += 1;
        templateExprStack.push(1);
        lastNonWsChar = '{';
        lastWord = '';
        currentWord = '';
        mode = 'code';
        continue;
      }
      if (ch === '`') {
        flushTemplateBuf();
        lastNonWsChar = '`';
        lastWord = '';
        mode = 'code';
        continue;
      }
      buf += ch;
      continue;
    }

    // mode === 'code'
    if (ch === '/' && next === '/') {
      if (currentWord !== '') {
        if (currentWord === 'import' && !currentWordAfterDot) {
          inImportStmt = true;
          importParenDepth = 0;
          importBraceDepth = 0;
          importSawFromString = false;
        }
        lastWord = currentWord;
        prevDotWord = currentWordAfterDot;
        currentWord = '';
      }
      mode = 'lineComment';
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      if (currentWord !== '') {
        if (currentWord === 'import' && !currentWordAfterDot) {
          inImportStmt = true;
          importParenDepth = 0;
          importBraceDepth = 0;
          importSawFromString = false;
        }
        lastWord = currentWord;
        prevDotWord = currentWordAfterDot;
        currentWord = '';
      }
      mode = 'blockComment';
      i += 1;
      continue;
    }

    if (ch === "'") {
      if (currentWord === 'import' && !currentWordAfterDot) {
        inImportStmt = true;
        importParenDepth = 0;
        importBraceDepth = 0;
        importSawFromString = false;
      }
      currentWord = '';
      buf = '';
      bufStartLine = line;
      escaped = false;
      mode = 'single';
      continue;
    }
    if (ch === '"') {
      if (currentWord === 'import' && !currentWordAfterDot) {
        inImportStmt = true;
        importParenDepth = 0;
        importBraceDepth = 0;
        importSawFromString = false;
      }
      currentWord = '';
      buf = '';
      pendingLineChunks = [];
      bufStartLine = line;
      doubleAllowMultiline = lastNonWsChar === '=';
      escaped = false;
      mode = 'double';
      continue;
    }
    if (ch === '`') {
      currentWord = '';
      buf = '';
      bufStartLine = line;
      escaped = false;
      mode = 'template';
      continue;
    }
    if (ch === '/' && source.charAt(i - 1) !== '<' && canStartRegex(lastNonWsChar, lastWord, prevDotWord)) {
      currentWord = '';
      escaped = false;
      regexInCharClass = false;
      mode = 'regex';
      continue;
    }

    if (ch === '\n') {
      if (currentWord !== '') {
        lastWord = currentWord;
        prevDotWord = currentWordAfterDot;
        currentWord = '';
      }
      line += 1;
      if (inImportStmt && importParenDepth === 0 && importBraceDepth === 0 && importSawFromString) {
        inImportStmt = false;
      }
      continue;
    }

    if (templateExprStack.length > 0) {
      if (ch === '{') {
        const top = templateExprStack[templateExprStack.length - 1];
        if (top !== undefined) {
          templateExprStack[templateExprStack.length - 1] = top + 1;
        }
      } else if (ch === '}') {
        const top = templateExprStack[templateExprStack.length - 1];
        if (top !== undefined) {
          if (top <= 1) {
            templateExprStack.pop();
            buf = '';
            bufStartLine = line;
            mode = 'template';
            escaped = false;
            currentWord = '';
            continue;
          }
          templateExprStack[templateExprStack.length - 1] = top - 1;
        }
      }
    }

    if (inImportStmt) {
      if (ch === '(') {
        importParenDepth += 1;
      } else if (ch === ')' && importParenDepth > 0) {
        importParenDepth -= 1;
        if (importParenDepth === 0 && importBraceDepth === 0 && importSawFromString) {
          inImportStmt = false;
        }
      } else if (ch === '{') {
        importBraceDepth += 1;
      } else if (ch === '}' && importBraceDepth > 0) {
        importBraceDepth -= 1;
      } else if (ch === ';' && importParenDepth === 0 && importBraceDepth === 0) {
        inImportStmt = false;
      }
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      if (currentWord === '') {
        currentWordAfterDot = lastNonWsChar === '.';
      }
      currentWord += ch;
      lastNonWsChar = ch;
    } else {
      if (currentWord !== '') {
        if (
          currentWord === 'import' &&
          !currentWordAfterDot &&
          (lastNonWsChar === '' ||
            lastWord === '' ||
            ch === ' ' ||
            ch === '\t' ||
            ch === '{' ||
            ch === '*' ||
            ch === '(')
        ) {
          inImportStmt = true;
          importParenDepth = ch === '(' ? 1 : 0;
          importBraceDepth = ch === '{' ? 1 : 0;
          importSawFromString = false;
        }
        lastWord = currentWord;
        prevDotWord = currentWordAfterDot;
        currentWord = '';
      }
      if (!/\s/.test(ch)) {
        lastNonWsChar = ch;
        lastWord = '';
        prevDotWord = false;
      }
    }
  }

  return chunks;
}

export function inspectRtlLogicalTailwind(): RtlInspectionResult {
  const files = listFilesRel('apps/web/src', { extensions: ['.ts', '.tsx', '.css'] });
  const physicalViolations: Array<{ file: string; line: number; className: string }> = [];
  let logicalHits = 0;

  for (const relFile of files) {
    const content = readTextRel(relFile);
    const rawLines = content.split(/\r?\n/);
    const allowPhysicalLines = new Set<number>();
    for (let idx = 0; idx < rawLines.length; idx++) {
      if ((rawLines[idx] ?? '').includes('rtl-allow-physical')) {
        allowPhysicalLines.add(idx + 1);
      }
    }

    if (relFile.endsWith('.css')) {
      const cleanLines = stripComments(content).split(/\r?\n/);
      for (let idx = 0; idx < cleanLines.length; idx++) {
        const lineNo = idx + 1;
        const cleanLine = cleanLines[idx] ?? '';
        if (allowPhysicalLines.has(lineNo)) {
          continue;
        }
        const logicalMatches = cleanLine.match(LOGICAL_TAILWIND_REGEX);
        if (logicalMatches) {
          logicalHits += logicalMatches.length;
        }
        PHYSICAL_TAILWIND_REGEX.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = PHYSICAL_TAILWIND_REGEX.exec(cleanLine)) !== null) {
          if (m[1]) {
            physicalViolations.push({
              file: relFile,
              line: lineNo,
              className: m[1],
            });
          }
        }
      }
      continue;
    }

    const chunks = extractTsStyleStringChunks(content);
    for (const chunk of chunks) {
      if (allowPhysicalLines.has(chunk.line)) {
        continue;
      }
      const logicalMatches = chunk.text.match(LOGICAL_TAILWIND_REGEX);
      if (logicalMatches) {
        logicalHits += logicalMatches.length;
      }
      PHYSICAL_TAILWIND_REGEX.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = PHYSICAL_TAILWIND_REGEX.exec(chunk.text)) !== null) {
        if (m[1]) {
          physicalViolations.push({
            file: relFile,
            line: chunk.line,
            className: m[1],
          });
        }
      }
    }
  }

  const layoutCandidates = [
    'apps/web/src/app/[locale]/layout.tsx',
    'apps/web/src/app/layout.tsx',
  ].filter((p) => existsRel(p));

  let hasLtrEn = false;
  let hasRtlAr = false;
  for (const layoutPath of layoutCandidates) {
    const txt = readTextRel(layoutPath);
    if (/dir\s*=\s*[{"'`].*ltr/i.test(txt) || /['"]ltr['"]/.test(txt)) {
      hasLtrEn = true;
    }
    if (/dir\s*=\s*[{"'`].*rtl/i.test(txt) || /['"]rtl['"]/.test(txt)) {
      hasRtlAr = true;
    }
  }

  return {
    scannedFiles: files.length,
    physicalViolations,
    logicalHits,
    localeLayoutChecks: {
      layoutFound: layoutCandidates.length > 0,
      hasLtrEn,
      hasRtlAr,
    },
  };
}

export interface BoundaryViolation {
  file: string;
  specifier: string;
  rule: string;
}

export interface ArchitectureBoundaryResult {
  coreViolations: BoundaryViolation[];
  domainViolations: BoundaryViolation[];
  sharedDbViolations: BoundaryViolation[];
  webViolations: BoundaryViolation[];
}

function extractImportSpecifiers(source: string): string[] {
  const cleanSource = stripComments(source);
  const specifiers: string[] = [];
  const esRegex = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const reqRegex = /(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = esRegex.exec(cleanSource)) !== null) {
    if (m[1]) {
      specifiers.push(m[1]);
    }
  }
  while ((m = reqRegex.exec(cleanSource)) !== null) {
    if (m[1]) {
      specifiers.push(m[1]);
    }
  }
  return specifiers;
}

export function inspectArchitectureBoundaries(): ArchitectureBoundaryResult {
  const coreViolations: BoundaryViolation[] = [];
  const domainViolations: BoundaryViolation[] = [];
  const sharedDbViolations: BoundaryViolation[] = [];
  const webViolations: BoundaryViolation[] = [];

  for (const file of listFilesRel('apps/api/src/modules/core', { extensions: ['.ts', '.js'] })) {
    for (const spec of extractImportSpecifiers(readTextRel(file))) {
      if (/(?:^|\/)modules\/(?:domains|verticals)\b|\.\.\/(?:domains|verticals)\b/.test(spec)) {
        coreViolations.push({
          file,
          specifier: spec,
          rule: 'modules/core/* must NEVER import modules/domains/* or modules/verticals/*',
        });
      }
    }
  }

  for (const file of listFilesRel('apps/api/src/modules/domains', { extensions: ['.ts', '.js'] })) {
    for (const spec of extractImportSpecifiers(readTextRel(file))) {
      if (/(?:^|\/)modules\/verticals\b|\.\.\/verticals\b/.test(spec)) {
        domainViolations.push({
          file,
          specifier: spec,
          rule: 'modules/domains/* must NEVER import modules/verticals/*',
        });
      }
    }
  }

  for (const pkgDir of ['packages/shared', 'packages/database']) {
    for (const file of listFilesRel(pkgDir, { extensions: ['.ts', '.tsx', '.js'] })) {
      for (const spec of extractImportSpecifiers(readTextRel(file))) {
        if (/@erp\/(?:api|web)\b|apps\/(?:api|web)\b/.test(spec)) {
          sharedDbViolations.push({
            file,
            specifier: spec,
            rule: `${pkgDir} must NEVER import apps/api or apps/web`,
          });
        }
      }
    }
  }

  for (const file of listFilesRel('apps/web', { extensions: ['.ts', '.tsx', '.js'] })) {
    for (const spec of extractImportSpecifiers(readTextRel(file))) {
      if (/@erp\/database\b|@erp\/api\b|apps\/api\b|packages\/database\b/.test(spec)) {
        webViolations.push({
          file,
          specifier: spec,
          rule: 'apps/web must NEVER import @erp/database or apps/api',
        });
      }
    }
  }

  return {
    coreViolations,
    domainViolations,
    sharedDbViolations,
    webViolations,
  };
}
