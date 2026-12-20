/**
 * Danger.js PR Automation
 * ORDER.md §15: Danger.js - warn PR>500 lines, fail if new code without tests, fail if potential secrets
 */

import { danger, warn, fail, message } from 'danger';

// ============================================
// CONFIGURATION
// ============================================

const MAX_PR_LINES = 500;
const MAX_FILE_LINES = 300;
const MAX_FUNCTION_LINES = 50;
const MIN_COVERAGE = 80;

// ============================================
// HELPERS
// ============================================

function getChangedFiles(): string[] {
  return [...danger.git.modified_files, ...danger.git.created_files];
}

function getTypeScriptFiles(): string[] {
  return getChangedFiles().filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));
}

function getTestFiles(): string[] {
  return getChangedFiles().filter((f) => f.endsWith('.test.ts') || f.endsWith('.test.tsx'));
}

function getSourceFiles(): string[] {
  return getTypeScriptFiles().filter((f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'));
}

async function getFileContent(file: string): Promise<string> {
  try {
    return await danger.github.utils.fileContents(file);
  } catch {
    return '';
  }
}

// ============================================
// RULE 1: PR SIZE CHECK
// ============================================

const prLines = danger.github.pr.additions + danger.github.pr.deletions;
if (prLines > MAX_PR_LINES) {
  warn(`📏 PR is large (${prLines} lines changed). Consider splitting into smaller PRs. Max recommended: ${MAX_PR_LINES} lines.`);
}

// ============================================
// RULE 2: NEW CODE MUST HAVE TESTS
// ============================================

const sourceFiles = getSourceFiles();
const testFiles = getTestFiles();

if (sourceFiles.length > 0 && testFiles.length === 0) {
  // Check if any source file is truly new (created in this PR)
  const createdSourceFiles = danger.git.created_files.filter(
    (f) => (f.endsWith('.ts') || f.endsWith('.tsx')) && !f.endsWith('.test.ts') && !f.endsWith('.test.tsx')
  );

  if (createdSourceFiles.length > 0) {
    fail(
      `🧪 New source files created without tests: ${createdSourceFiles.join(', ')}. ` +
        `Per ORDER.md §14: Every public export must have tests. Add corresponding .test.ts files.`
    );
  } else {
    warn(
      `🧪 Modified source files but no test changes: ${sourceFiles.join(', ')}. ` +
        `Consider adding/updating tests for changed logic.`
    );
  }
}

// ============================================
// RULE 3: SECRET DETECTION
// ============================================

const secretPatterns = [
  { pattern: /(?:api[_-]?key|apikey|secret|password|token|credential)\s*[:=]\s*["'][^"']{8,}["']/gi, name: 'Potential secret' },
  { pattern: /(?:aws[_-]?access[_-]?key|aws[_-]?secret[_-]?key)\s*[:=]\s*["'][^"']{16,}["']/gi, name: 'AWS credentials' },
  { pattern: /(?:github[_-]?token|gh[_-]?token|ghp_)[a-zA-Z0-9]{36,}/gi, name: 'GitHub token' },
  { pattern: /(?:sk_live_|rk_live_|sk_test_|rk_test_)[a-zA-Z0-9]{24,}/gi, name: 'Stripe key' },
  { pattern: /(?:AKIA|A3T|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}/gi, name: 'AWS access key' },
  { pattern: /-----BEGIN (?:RSA|DSA|EC|OPENSSH) PRIVATE KEY-----/gi, name: 'Private key' },
  { pattern: /(?:mongodb|postgres|mysql):\/\/[^:]+:[^@]+@/gi, name: 'Database URL with credentials' },
  { pattern: /(?:jwt|bearer)\s+[a-zA-Z0-9\-_.]{20,}/gi, name: 'JWT/Bearer token' },
];

for (const file of getChangedFiles()) {
  const content = await getFileContent(file);
  if (!content) continue;

  for (const { pattern, name } of secretPatterns) {
    const matches = content.match(pattern);
    if (matches) {
      fail(`🔒 ${name} detected in ${file}. Remove secrets from code. Use Secret Manager/KMS.`);
    }
  }
}

// ============================================
// RULE 4: FILE SIZE CHECK
// ============================================

for (const file of getChangedFiles()) {
  const content = await getFileContent(file);
  if (!content) continue;

  const lines = content.split('\n').length;
  if (lines > MAX_FILE_LINES) {
    warn(`📄 ${file} is ${lines} lines (max recommended: ${MAX_FILE_LINES}). Consider splitting.`);
  }
}

// ============================================
// RULE 5: FUNCTION SIZE CHECK (TypeScript)
// ============================================

for (const file of getTypeScriptFiles()) {
  const content = await getFileContent(file);
  if (!content) continue;

  // Simple heuristic: find function declarations and count lines
  const functionRegex = /(?:export\s+)?(?:async\s+)?function\s+\w+\s*\([^)]*\)\s*{/g;
  let match;
  while ((match = functionRegex.exec(content)) !== null) {
    const startIdx = match.index;
    const startLine = content.substring(0, startIdx).split('\n').length;
    // Find matching brace (simplified)
    let braceCount = 0;
    let endIdx = startIdx;
    for (let i = startIdx; i < content.length; i++) {
      if (content[i] === '{') braceCount++;
      if (content[i] === '}') braceCount--;
      if (braceCount === 0) {
        endIdx = i;
        break;
      }
    }
    const endLine = content.substring(0, endIdx).split('\n').length;
    const funcLines = endLine - startLine + 1;

    if (funcLines > MAX_FUNCTION_LINES) {
      const funcName = match[0].match(/function\s+(\w+)/)?.[1] ?? 'anonymous';
      warn(`📏 Function "${funcName}" in ${file} is ${funcLines} lines (max: ${MAX_FUNCTION_LINES}). Consider extracting.`);
    }
  }
}

// ============================================
// RULE 6: CONSOLE.LOG IN PRODUCTION CODE
// ============================================

for (const file of getSourceFiles()) {
  const content = await getFileContent(file);
  if (!content) continue;

  const consoleLogs = content.match(/console\.(log|info|warn|error)\(/g);
  if (consoleLogs && consoleLogs.length > 0) {
    warn(`📝 ${consoleLogs.length} console.log statements in ${file}. Use structured logger (src/observability/logger.ts).`);
  }
}

// ============================================
// RULE 7: TODO/FIXME TRACKING
// ============================================

let todoCount = 0;
let fixmeCount = 0;

for (const file of getChangedFiles()) {
  const content = await getFileContent(file);
  if (!content) continue;

  const todos = (content.match(/\/\/ TODO/gi) ?? []).length;
  const fixmes = (content.match(/\/\/ FIXME/gi) ?? []).length;
  todoCount += todos;
  fixmeCount += fixmes;
}

if (todoCount > 0 || fixmeCount > 0) {
  message(`📋 Technical debt in this PR: ${todoCount} TODOs, ${fixmeCount} FIXMEs. Per ORDER.md §16: Track in TODO.md.`);
}

// ============================================
// RULE 8: COVERAGE CHECK (if available)
// ============================================

// This would need coverage report from CI artifacts
// danger.github.api.repos.getCombinedStatusForRef({...}) could fetch checks

// ============================================
// RULE 9: CHANGELOG ENTRY FOR USER-FACING CHANGES
// ============================================

const hasChangelog = danger.git.modified_files.includes('CHANGELOG.md') ||
                     danger.git.created_files.includes('CHANGELOG.md');

const userFacingChanges = sourceFiles.some(
  (f) => f.includes('/api/') || f.includes('/components/') || f.includes('/pages/')
);

if (userFacingChanges && !hasChangelog && !danger.github.pr.title.includes('[skip changelog]')) {
  warn('📝 User-facing changes detected but no CHANGELOG.md update. Consider adding entry.');
}

// ============================================
// RULE 10: NO COMMIT TO MAIN DIRECTLY
// ============================================

if (danger.github.pr.base.ref === 'main' && danger.github.pr.head.ref !== 'main') {
  message('✅ PR targets main branch. Ensure all CI checks pass before merge.');
}

// ============================================
// SUMMARY
// ============================================

message('🤖 Danger.js checks completed. See above for warnings/failures.');