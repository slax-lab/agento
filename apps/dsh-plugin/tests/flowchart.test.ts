import assert from 'node:assert/strict';
import test from 'node:test';
import {flowDocument, flowSource} from '../src/flowchart.mjs';

test('accept Mermaid flowcharts, legacy graphs and direction-only fences', () => {
  assert.equal(flowSource('mermaid', '%% comment\nflowchart TD\nA[飞书] --> B'), 'flowchart TD\nA[飞书] --> B');
  assert.equal(flowSource('mermaid', 'graph LR; A-->B'), 'graph LR; A-->B');
  assert.equal(flowSource('flowchart', 'LR\nA-->B'), 'flowchart LR\nA-->B');
  assert.equal(flowSource('flowchart', 'A-->B'), 'flowchart TD\nA-->B');
});
test('leave unfinished, unrelated, oversized or interactive fences to DSH', () => {
  assert.equal(flowSource('mermaid','graph TD',true),undefined);
  for (const text of ['sequenceDiagram\nA->>B:hi','graph TD\nclick A "url"', '%%{init: {}}%%\ngraph TD', 'graph LR' + 'x'.repeat(25000)])
    assert.equal(flowSource('mermaid',text),undefined);
});
test('diagram labels cannot inject script tags into the sandbox document', () => {
  const html = flowDocument('', 'flowchart LR\nA["</script><script>alert(1)</script>"]', true);
  assert.equal(html.match(/<script>/g)?.length, 2);
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes("securityLevel:'strict'"));
});
