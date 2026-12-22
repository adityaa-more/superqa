// Playwright E2E Spec Linter (inspired by QASkills.sh / playwright-e2e best practices).
// Catches brittle selectors, hardcoded sleeps, leftover snapshot refs, missing assertions,
// and accidentally hardcoded secrets BEFORE a generated .spec.ts enters regression.

const RULES = [
  {
    id: 'hardcoded-secret',
    severity: 'error',
    re: /\b(?:password|passwd|mpin|otp|api[_-]?key|token)\s*[:=]\s*['"`](?!\$\{|getSecret)[^'"`]{4,}['"`]/i,
    message: 'Possible hardcoded secret literal. Use getSecret("NAME", origin) from _helpers/secrets.ts instead.',
  },
  {
    id: 'fill-password-literal',
    severity: 'error',
    re: /(?:password|mpin|pin|otp)[\s\S]{0,60}?\.fill\(\s*['"`][^'"`]{3,}['"`]\s*\)/i,
    message: 'Possible literal password/PIN passed to .fill(). Use getSecret(...) instead.',
  },
  {
    id: 'wait-for-timeout',
    severity: 'warn',
    re: /\.waitForTimeout\s*\(/,
    message: 'Avoid waitForTimeout(); use web-first assertions (expect(...).toBeVisible()) or waitForResponse/waitForURL.',
  },
  {
    id: 'xpath-selector',
    severity: 'warn',
    re: /(?:xpath=|locator\(\s*['"`]\/\/)/,
    message: 'Brittle XPath selector detected. Prefer getByRole, getByLabel, getByPlaceholder, or getByTestId.',
  },
  {
    id: 'deep-css-chain',
    severity: 'warn',
    re: /\.locator\(\s*['"`][^'"`]*>\s*[^'"`]*>\s*[^'"`]*nth-child/,
    message: 'Deep CSS nth-child chain detected. Prefer semantic locators (getByRole / getByLabel / getByTestId).',
  },
  {
    id: 'snapshot-ref-leak',
    severity: 'error',
    re: /\bref\s*=\s*[fe]\d{1,4}\b/,
    message: 'Ephemeral snapshot element ref (e.g. ref=e12) leaked into script. Replace with a stable accessible locator.',
  },
  {
    id: 'force-click',
    severity: 'warn',
    re: /\.click\(\s*\{[^}]*force\s*:\s*true/,
    message: 'force: true bypasses actionability checks and can mask real overlay/visibility bugs.',
  },
];

export function lintSpecCode(source, filePath = '') {
  const text = String(source || '');
  const lines = text.split('\n');
  const issues = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\/\//.test(line)) continue;
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        issues.push({
          rule: rule.id,
          severity: rule.severity,
          line: i + 1,
          message: rule.message,
          sample: line.trim().slice(0, 110),
        });
      }
    }
  }

  // Whole-file checks
  if (/\.spec\.(ts|js)$/.test(filePath) || /\btest\s*\(/.test(text)) {
    if (!/\bexpect\s*\(/.test(text)) {
      issues.push({
        rule: 'missing-assertion',
        severity: 'error',
        line: 0,
        message: 'Test contains zero expect(...) assertions — add explicit outcome verification.',
        sample: '',
      });
    }
    if (/getSecret|login/i.test(text) && !/storageState|authStatePath/i.test(text) && (text.match(/\btest\s*\(/g) || []).length >= 3) {
      issues.push({
        rule: 'suggest-storage-state',
        severity: 'info',
        line: 0,
        message: 'Multiple tests log in repeatedly. Consider reusing Playwright storageState via _helpers/auth.ts.',
        sample: '',
      });
    }
  }

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warn').length;
  const score = Math.max(0, 100 - errors * 25 - warnings * 10);

  return {
    ok: errors === 0,
    score,
    errors,
    warnings,
    issues,
  };
}
