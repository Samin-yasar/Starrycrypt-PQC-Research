import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dashboardPath = path.join(ROOT, 'dashboard/index.html');
const dashboardAvailable = fs.existsSync(dashboardPath);
const dashboard = dashboardAvailable ? fs.readFileSync(dashboardPath, 'utf8') : '';

function extractFunction(name) {
    const source = dashboard.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n        \\}`))?.[0];
    assert.ok(source, `Dashboard should define ${name}`);
    return source;
}

class FakeElement {
    constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this._textContent = '';
        this.style = {};
        this.className = '';
    }

    append(...nodes) {
        this.children.push(...nodes);
    }

    appendChild(node) {
        this.children.push(node);
        return node;
    }

    replaceChildren(...nodes) {
        this.children = nodes;
        this._textContent = '';
    }

    set textContent(value) {
        this._textContent = String(value);
        this.children = [];
    }

    get textContent() {
        return this._textContent + this.children.map(child => child.textContent).join('');
    }

    set innerHTML(_value) {
        throw new Error('Untrusted dashboard data must not be assigned to innerHTML');
    }
}

test('dashboard renders stored metadata as text nodes', { skip: !dashboardAvailable }, () => {
    const updateTableSource = extractFunction('updateTable');
    assert.doesNotMatch(updateTableSource, /\.innerHTML/);

    const elements = new Map([
        ['implFilter', { value: '' }],
        ['resultsBody', new FakeElement('tbody')],
        ['rowCount', new FakeElement('div')],
    ]);
    const document = {
        createElement: tagName => new FakeElement(tagName),
        createTextNode: value => {
            const node = new FakeElement('#text');
            node.textContent = value;
            return node;
        },
        getElementById: id => elements.get(id),
    };
    const updateTable = vm.runInNewContext(`(${updateTableSource})`, {
        document,
        Date,
        Number,
        getFiltered: data => data,
    });
    const payload = '<img src=x onerror=alert(1)>';

    updateTable([{
        created_at: '2026-01-01T00:00:00Z',
        implementation: 'wasm',
        benchmark_mode: payload,
        browser_name: payload,
        browser_version: payload,
        os_name: payload,
        os_version: payload,
        device_model: payload,
        logical_cores: payload,
        ram_gib: 8,
        wasm_simd: true,
        timer_precision_ms: 0.1,
        baseline_mips: 100,
        total_handshake_mean: 1,
        total_handshake_ci_lo: 0.9,
        total_handshake_ci_hi: 1.1,
        mlkem_keygen_mean: 0.2,
        mlkem_encaps_mean: 0.3,
        mlkem_decaps_mean: 0.4,
    }]);

    const row = elements.get('resultsBody').children[0];
    assert.ok(row, 'Expected one rendered row');
    assert.equal(row.children.length, 16);
    assert.ok(row.textContent.includes(payload));
    assert.ok(elements.get('rowCount').textContent.includes('Displaying all 1 records'));
});

test('CSV export neutralizes formula-leading strings and retains CSV escaping', { skip: !dashboardAvailable }, () => {
    const escapeSource = extractFunction('escapeCsvCell');
    const escapeCsvCell = vm.runInNewContext(`(${escapeSource})`);

    assert.match(dashboard, /'submission_trust'/);
    assert.match(dashboard, /unverified_client_submission/);
    assert.equal(escapeCsvCell('=HYPERLINK("https://example.invalid","click")'), `"'=HYPERLINK(""https://example.invalid"",""click"")"`);
    assert.equal(escapeCsvCell('\t=1+1'), `"'\t=1+1"`);
    assert.equal(escapeCsvCell('-1.25'), '-1.25');
    assert.equal(escapeCsvCell(-1.25), '-1.25');
    assert.equal(escapeCsvCell('safe,"text"'), '"safe,""text"""');
});

test('dashboard labels public telemetry as unverified', { skip: !dashboardAvailable }, () => {
    assert.match(dashboard, /<strong>Unverified submissions:<\/strong>/);
    assert.match(dashboard, /Origin\/CORS checks do not authenticate submitters/);
});

test('benchmark runners disclose automatic telemetry upload before run', () => {
    for (const relPath of ['run/index.html', 'run/pure-js.html']) {
        const html = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
        const runButton = html.indexOf('id="runBtn"');
        const disclosure = html.indexOf('Automatic research upload:');
        const upload = html.indexOf('uploadBenchmarkV3(');

        assert.ok(runButton >= 0, `${relPath} should have a run button`);
        assert.ok(disclosure >= 0 && disclosure < runButton, `${relPath} should disclose upload before the run button`);
        assert.ok(upload > runButton, `${relPath} should keep the upload after the run control`);
        assert.match(html, /not independently\s+authenticated/);
        assert.doesNotMatch(html, /Non-Identifiability Guarantee|No IP addresses are logged/);
    }
});
