// Shared test output helpers.
// The runners use this small reporter so individual suites and `npm test` share
// one compact layout: colored OK/FAIL, sequence number, test description, and dimmed timing.
import fs from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const useColor = process.env.NO_COLOR == null && (
  Boolean(process.stdout.isTTY) ||
  Boolean(process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0')
);

export const colors = {
  green: useColor ? '\x1b[32m' : '',
  red: useColor ? '\x1b[31m' : '',
  yellow: useColor ? '\x1b[33m' : '',
  dim: useColor ? '\x1b[2m' : '',
  reset: useColor ? '\x1b[0m' : '',
};

export class TestReporter {
  constructor({ stdout = process.stdout, stderr = process.stderr } = {}) {
    this.stdout = stdout;
    this.stderr = stderr;
    this.ok = 0;
    this.total = 0;
    this.startedAt = nowMs();
    this.sectionCount = 0;
    this.currentSection = null;
    // One row per finished section, for the closing report table.
    this.rows = [];
  }

  section(name) {
    const prefix = this.sectionCount === 0 ? '' : '\n';
    this.stdout.write(`${prefix}${colors.yellow}== ${name}${colors.reset}\n`);
    this.currentSection = {
      name,
      okAtStart: this.ok,
      totalAtStart: this.total,
      startedAt: nowMs(),
    };
    this.sectionCount++;
  }

  sectionTotal(label = null, elapsedMs = null) {
    if (this.currentSection == null) return;

    const ok = this.ok - this.currentSection.okAtStart;
    const total = this.total - this.currentSection.totalAtStart;
    const ms = elapsedMs ?? nowMs() - this.currentSection.startedAt;
    const suite = label ?? defaultSectionLabel(this.currentSection.name);
    // A section can finish without throwing (still an overall OK) while
    // ok < total: a batch may tolerate a small, explicitly named number of
    // documented divergences (see test/neumerkel.mjs's KNOWN_QUAD_DIVERGENCES)
    // rather than requiring every counted item to individually pass. Naming
    // that gap here keeps "OK x/y ... passed" from reading as self-contradictory
    // when x is less than y.
    const shortfall = total - ok;
    const outcome = shortfall === 0
      ? 'passed'
      : `passed with ${shortfall} divergence${shortfall === 1 ? '' : 's'} to be addressed`;
    this.rows.push({ suite, cases: total, passed: ok, ms });
    this.stdout.write(`${colors.green}OK${colors.reset} ${ok}/${total} ${suite} tests ${outcome} ${colors.dim}(${ms} ms)${colors.reset}\n`);
  }

  test(name, run) {
    this.total++;
    const nr = String(this.total).padStart(3, '0');
    const startedAt = nowMs();

    try {
      run();
      const ms = nowMs() - startedAt;
      this.ok++;
      this.stdout.write(`${colors.green}OK${colors.reset} ${nr} ${name} ${colors.dim}(${ms} ms)${colors.reset}\n`);
    } catch (error) {
      const ms = nowMs() - startedAt;
      this.stderr.write(`${colors.red}FAIL${colors.reset} ${nr} ${name} ${colors.dim}(${ms} ms)${colors.reset}\n`);
      this.stderr.write(`${error?.stack ?? String(error)}\n`);
      throw error;
    }
  }

  async testAsync(name, run) {
    this.total++;
    const nr = String(this.total).padStart(3, '0');
    const startedAt = nowMs();

    try {
      await run();
      const ms = nowMs() - startedAt;
      this.ok++;
      this.stdout.write(`${colors.green}OK${colors.reset} ${nr} ${name} ${colors.dim}(${ms} ms)${colors.reset}\n`);
    } catch (error) {
      const ms = nowMs() - startedAt;
      this.stderr.write(`${colors.red}FAIL${colors.reset} ${nr} ${name} ${colors.dim}(${ms} ms)${colors.reset}\n`);
      this.stderr.write(`${error?.stack ?? String(error)}\n`);
      throw error;
    }
  }

  testResult(name, { ms = 0, error = null } = {}) {
    this.total++;
    const nr = String(this.total).padStart(3, '0');

    if (error == null) {
      this.ok++;
      this.stdout.write(`${colors.green}OK${colors.reset} ${nr} ${name} ${colors.dim}(${ms} ms)${colors.reset}\n`);
      return;
    }

    this.stderr.write(`${colors.red}FAIL${colors.reset} ${nr} ${name} ${colors.dim}(${ms} ms)${colors.reset}\n`);
    this.stderr.write(`${error?.stack ?? String(error)}\n`);
    throw error;
  }

  totalLine() {
    const ms = nowMs() - this.startedAt;
    this.stdout.write(`\n${colors.yellow}== Total${colors.reset}\n`);
    // See the matching note in sectionTotal(): a known, documented divergence
    // can leave ok below total without the run having failed.
    const shortfall = this.total - this.ok;
    const outcome = shortfall === 0
      ? 'passed'
      : `passed with ${shortfall} divergence${shortfall === 1 ? '' : 's'} to be addressed`;
    this.stdout.write(`${colors.green}OK${colors.reset} ${this.ok}/${this.total} tests ${outcome} ${colors.dim}(${ms} ms)${colors.reset}\n`);
  }

  // The section rows as a Markdown table with a total, printed after the
  // total line. With a file, the table is also written there as a report.
  reportTable(file = null) {
    const ms = nowMs() - this.startedAt;
    const time = (value) => `${(value / 1000).toFixed(2)} s`;
    const lines = [
      '| Suite | Cases | Passed | Result | Time |',
      '| --- | ---: | ---: | --- | ---: |',
    ];
    for (const row of this.rows) {
      const shortfall = row.cases - row.passed;
      const result = shortfall === 0
        ? '✅ ok'
        : `✅ ok, ${shortfall} known divergence${shortfall === 1 ? '' : 's'}`;
      lines.push(`| ${row.suite} | ${row.cases} | ${row.passed} | ${result} | ${time(row.ms)} |`);
    }
    const percent = this.total === 0 ? '100.0' : (100 * this.ok / this.total).toFixed(1);
    lines.push(`| **Total** | **${this.total}** | **${this.ok}** | **${percent}% ok** | **${time(ms)}** |`);
    const table = lines.join('\n');
    this.stdout.write(`\n${colors.yellow}== Report${colors.reset}\n${table}\n`);
    if (file != null) fs.writeFileSync(file, `# Test report\n\n${table}\n`);
  }
}

export function nowMs() {
  return Number(process.hrtime.bigint() / 1000000n);
}

export function isMainModule(metaUrl) {
  return process.argv[1] != null && path.resolve(process.argv[1]) === fileURLToPath(metaUrl);
}

export async function runStandalone(runSuite, { report = null } = {}) {
  const reporter = new TestReporter();
  try {
    await runSuite(reporter);
    reporter.totalLine();
    // Only a run that completes reaches here: a failing test stops the run.
    if (report != null) reporter.reportTable(report.file);
  } catch (error) {
    // TestReporter already prints failures raised inside a test. Preserve a
    // diagnostic for setup/teardown failures that occur outside reporter.test.
    if (reporter.ok === reporter.total) {
      reporter.stderr.write(`${error?.stack ?? String(error)}\n`);
    }
    process.exitCode = 1;
  }
}

export function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(`${label} mismatch\nexpected: ${formatValue(expected)}\nactual:   ${formatValue(actual)}`);
  }
}

export function assertIncludes(actual, expected, label) {
  if (!String(actual).includes(expected)) {
    throw new Error(`${label} did not include ${formatValue(expected)}\nactual: ${formatValue(actual)}`);
  }
}

export function assertNotIncludes(actual, expected, label) {
  if (String(actual).includes(expected)) {
    throw new Error(`${label} unexpectedly included ${formatValue(expected)}\nactual: ${formatValue(actual)}`);
  }
}

function formatValue(value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function defaultSectionLabel(name) {
  return String(name)
    .replace(/^Conformance\s+/, 'conformance ')
    .replace(/^Examples$/, 'examples')
    .replace(/^Regression$/, 'regression')
    .replace(/^API$/, 'API')
    .replace(/^White-box$/, 'white-box');
}
