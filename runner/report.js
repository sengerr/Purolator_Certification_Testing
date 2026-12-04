#!/usr/bin/env node
// =============================================================================
// report.js — turns one run's results into report.html
//
// run-tests.js calls buildReport() at the end of every run. You can also
// rebuild the report for any earlier run folder on its own:
//
//   node report.js results\dev-2026-12-03-14-05
//
// The report is a single HTML file with no outside links, so it opens offline
// in any browser and prints cleanly (Ctrl+P → Save as PDF).
// It shows the same PINs and confirmation numbers as results.csv — treat it
// like results.csv and keep it out of public places.
// =============================================================================

'use strict';

const fs = require('fs');
const path = require('path');

// ---- Small helpers -------------------------------------------------------------

// Escape text for HTML so response messages can never break the page.
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Read the CSV that run-tests.js writes (BOM, quoted fields, CRLF) back into rows.
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }   // escaped quote
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.length > 1 || r[0]);
  return (body || []).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

// Count outcomes in a list of result rows.
function tally(rows) {
  const t = { Pass: 0, Fail: 0, Skipped: 0, 'Dry run': 0, total: rows.length };
  for (const r of rows) t[r['Your outcome']] = (t[r['Your outcome']] || 0) + 1;
  return t;
}

// Coloured label for an outcome; colour is never the only signal (text is always shown).
function badge(outcome) {
  const cls = { Pass: 'pass', Fail: 'fail', Skipped: 'skip', 'Dry run': 'dry' }[outcome] || 'skip';
  return `<span class="badge ${cls}">${esc(outcome)}</span>`;
}

// ---- The report ------------------------------------------------------------------

/**
 * Build report.html in outDir.
 * @param {object}   o
 * @param {string}   o.outDir   run folder (results.csv / summary.json live here)
 * @param {object[]} o.results  result rows, same columns as results.csv
 * @param {object}   o.summary  the object written to summary.json
 * @param {object[]} [o.cleanup] rows written to cleanup.csv (Production)
 * @param {object}   [o.hosts]  { soapBase, restBase } for the header
 * @returns {string} path of the report
 */
function buildReport({ outDir, results, summary, cleanup = [], hosts = {} }) {
  const all = tally(results);
  const sent = all.Pass + all.Fail;
  const passRate = sent ? Math.round((all.Pass / sent) * 100) : 0;

  // Rows that need a person to look at them, most urgent first.
  const differs = results.filter(r => String(r['Matches expected']).startsWith('No'));
  const fails = results.filter(r => r['Your outcome'] === 'Fail' && !differs.includes(r));
  const notVoided = cleanup.filter(c => c.result !== 'Voided');
  const openShip = Array.isArray(summary.stillOpenShipments) ? summary.stillOpenShipments : [];
  const openPick = summary.stillOpenPickups || [];

  // Totals per protocol and section, in checklist order.
  const groups = new Map();
  for (const r of results) {
    const key = `${r.Protocol} · ${r.Section}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  // One table row per test (used in "Needs attention" and in the full list).
  const testRow = r => `<tr>
      <td class="id">${esc(r.ID)}</td><td>${esc(r.Item)}</td><td>${badge(r['Your outcome'])}</td>
      <td>${esc(r.HTTP)}</td><td>${esc(r['Error code'])}</td>
      <td class="msg">${esc(r['Error message'])}${r.Notes ? `<div class="note">${esc(r.Notes)}</div>` : ''}</td>
      <td>${esc(r['Matches expected'])}</td><td>${esc(r['Your date and time stamp'])}</td></tr>`;
  const testHead = `<tr><th>ID</th><th>Item</th><th>Outcome</th><th>HTTP</th><th>Code</th><th>Message / notes</th><th>Matches checklist</th><th>Time stamp</th></tr>`;

  // ---- Status line at the top: one sentence a busy reader can act on ----
  let headline;
  if (summary.dryRun) headline = 'Dry run — nothing was sent. Requests are in the requests\\ folder.';
  else if (summary.interrupted) headline = 'This run was stopped before it finished. Results below are partial.';
  else if (!differs.length && !all.Fail && !notVoided.length && !openShip.length && !openPick.length) headline = 'Everything matched the checklist.';
  else headline = `${differs.length} result(s) differ from the checklist and ${all.Fail} test(s) failed. See “Needs attention”.`;

  const attention = [
    notVoided.length || openShip.length || openPick.length ? `<h3>Still open — void these by hand</h3>
      <p>Shipments: ${esc(openShip.join(', ') || 'none')} · Pickups: ${esc(openPick.join(', ') || 'none')}</p>` : '',
    differs.length ? `<h3>Different from the checklist (${differs.length})</h3>
      <table>${testHead}${differs.map(testRow).join('')}</table>` : '',
    fails.length ? `<h3>Other failures (${fails.length})</h3>
      <p class="hint">These failed, but the checklist already expects them not to work.</p>
      <table>${testHead}${fails.map(testRow).join('')}</table>` : '',
  ].join('');

  const sectionRows = [...groups].map(([name, rows]) => {
    const t = tally(rows);
    return `<tr><td>${esc(name)}</td><td>${t.total}</td><td>${t.Pass}</td><td>${t.Fail}</td><td>${t.Skipped}</td>${summary.dryRun ? `<td>${t['Dry run']}</td>` : ''}</tr>`;
  }).join('');

  const fullList = [...groups].map(([name, rows]) => `<details>
      <summary>${esc(name)} <span class="count">${rows.length}</span></summary>
      <table>${testHead}${rows.map(testRow).join('')}</table></details>`).join('');

  const cleanupTable = cleanup.length ? `<h2>Cleanup (voids sent at the end)</h2><table>
      <tr><th>Protocol</th><th>Kind</th><th>PIN / confirmation</th><th>Result</th><th>HTTP</th><th>Code</th><th>Message</th></tr>
      ${cleanup.map(c => `<tr><td>${esc(c.protocol)}</td><td>${esc(c.kind)}</td><td>${esc(c.id)}</td>
        <td><span class="badge ${c.result === 'Voided' ? 'pass' : 'fail'}">${esc(c.result)}</span></td>
        <td>${esc(c.http)}</td><td>${esc(c.code)}</td><td class="msg">${esc(c.message)}</td></tr>`).join('')}</table>` : '';

  const finished = summary.finished ? new Date(summary.finished).toLocaleString('en-CA', { hour12: false }) : '';

  const html = `<!DOCTYPE html>
<html lang="en-CA"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Purolator certification run — ${esc(summary.environment)} — ${esc(finished)}</title>
<style>
  /* Plain, high-contrast, print-friendly. System fonts only (works offline). */
  :root { --ink:#1a1a1a; --muted:#5a5a5a; --line:#d9d9d9; --pass:#1b6e2e; --fail:#a4161a; --skip:#5a5a5a; --dry:#1f4e9c; }
  body { font: 15px/1.5 "Segoe UI", system-ui, sans-serif; color: var(--ink); margin: 2rem auto; max-width: 1200px; padding: 0 1rem; }
  h1 { font-size: 1.5rem; margin: 0 0 .25rem; } h2 { margin-top: 2rem; border-bottom: 2px solid var(--line); }
  .meta { color: var(--muted); margin: 0 0 1rem; }
  .headline { font-size: 1.1rem; font-weight: 600; padding: .75rem 1rem; border-left: 4px solid var(--ink); background: #f5f5f5; }
  .tiles { display: flex; flex-wrap: wrap; gap: .75rem; margin: 1rem 0; }
  .tile { border: 1px solid var(--line); border-radius: 6px; padding: .5rem 1rem; min-width: 7rem; }
  .tile b { display: block; font-size: 1.6rem; }
  table { border-collapse: collapse; width: 100%; margin: .5rem 0 1rem; font-size: 14px; }
  th, td { border: 1px solid var(--line); padding: .3rem .5rem; text-align: left; vertical-align: top; }
  th { background: #f0f0f0; }
  td.id { white-space: nowrap; font-family: Consolas, monospace; }
  td.msg { max-width: 28rem; overflow-wrap: anywhere; }
  .note { color: var(--muted); font-size: 13px; }
  .badge { display: inline-block; padding: 0 .45rem; border-radius: 4px; color: #fff; font-weight: 600; font-size: 13px; }
  .badge.pass { background: var(--pass); } .badge.fail { background: var(--fail); }
  .badge.skip { background: var(--skip); } .badge.dry { background: var(--dry); }
  details { margin: .25rem 0; } summary { cursor: pointer; font-weight: 600; padding: .25rem 0; }
  .count { color: var(--muted); font-weight: 400; } .hint { color: var(--muted); }
  footer { margin-top: 2rem; color: var(--muted); font-size: 13px; }
</style>
<script>
  // Printing: open every section so the PDF holds the full list.
  window.addEventListener('beforeprint', () => document.querySelectorAll('details').forEach(d => { d.open = true; }));
</script></head><body>
<h1>Purolator certification run — ${esc(summary.environment)}</h1>
<p class="meta">Finished ${esc(finished)}${hosts.soapBase ? ` · SOAP ${esc(hosts.soapBase)} · REST ${esc(hosts.restBase)}` : ''}</p>
<p class="headline">${esc(headline)}</p>

<div class="tiles">
  <div class="tile"><b>${all.total}</b>Tests</div>
  <div class="tile"><b>${all.Pass}</b>Pass</div>
  <div class="tile"><b>${all.Fail}</b>Fail</div>
  <div class="tile"><b>${all.Skipped}</b>Skipped</div>
  ${summary.dryRun ? `<div class="tile"><b>${all['Dry run']}</b>Dry run</div>` : `<div class="tile"><b>${passRate}%</b>Pass rate (of sent)</div>`}
  <div class="tile"><b>${differs.length}</b>Differ from checklist</div>
</div>

${attention ? `<h2>Needs attention</h2>${attention}` : ''}

<h2>By section</h2>
<table><tr><th>Protocol · section</th><th>Tests</th><th>Pass</th><th>Fail</th><th>Skipped</th>${summary.dryRun ? '<th>Dry run</th>' : ''}</tr>${sectionRows}</table>

<h2>Every test</h2>
<p class="hint">Click a section to open it. Raw responses are in the responses\\ folder beside this report.</p>
${fullList}
${cleanupTable}
<footer>Generated by runner/report.js from results.csv. Contains PINs and confirmation numbers — keep it with your other run results, not in the repository.</footer>
</body></html>`;

  const file = path.join(outDir, 'report.html');
  fs.writeFileSync(file, html);
  return file;
}

module.exports = { buildReport, parseCsv };

// ---- Stand-alone: rebuild the report for an existing run folder ------------------
if (require.main === module) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(path.join(dir, 'results.csv'))) {
    console.error('Usage: node report.js <run folder containing results.csv>');
    process.exit(1);
  }
  const results = parseCsv(fs.readFileSync(path.join(dir, 'results.csv'), 'utf8'));
  const summaryFile = path.join(dir, 'summary.json');
  const summary = fs.existsSync(summaryFile) ? JSON.parse(fs.readFileSync(summaryFile, 'utf8')) : { environment: '' };
  const cleanupFile = path.join(dir, 'cleanup.csv');
  const cleanup = fs.existsSync(cleanupFile) ? parseCsv(fs.readFileSync(cleanupFile, 'utf8')) : [];
  console.log(`Report written to ${buildReport({ outDir: path.resolve(dir), results, summary, cleanup, hosts: summary.hosts })}`);
}
