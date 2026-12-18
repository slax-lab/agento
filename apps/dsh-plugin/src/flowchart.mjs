export function flowSource(language, code, streaming) {
  if (streaming || !code?.trim() || code.length > 24000 || !['mermaid', 'flowchart', 'graph'].includes(language)) return;
  const body = code.trim().replace(/^(?:%%[^\n]*\n\s*)+/, '');
  // Keep diagram-specific configuration, links and callbacks out of the renderer.
  if (/%%\{|(?:^|[;\n])\s*click\s/i.test(code) || /^---/.test(body)) return;
  if (/^(?:graph|flowchart)\b/i.test(body)) return body;
  if (language !== 'mermaid') return 'flowchart ' + (/^(TD|TB|LR|RL|BT)\b/.test(body) ? '' : 'TD\n') + body;
}

export function flowDocument(engine, source, dark) {
  const data = JSON.stringify(source).replaceAll('<', '\\u003c');
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<body><script>${engine}
</script><script>
mermaid.initialize({startOnLoad:false, securityLevel:'strict', maxEdges:350,
  theme:'${dark ? 'dark' : 'default'}', htmlLabels:false, flowchart:{htmlLabels:false,useMaxWidth:false}});
mermaid.render('diagram',${data}).then(({svg})=>parent.postMessage({svg},'*'),
  ()=>parent.postMessage({svg:null},'*'));
</script>`;
}

let engine;
async function loadEngine() {
  const r = await fetch('/api/agent-connect/flowchart', {method:'POST', signal:AbortSignal.timeout(15000)});
  if (!r.ok) throw Error('Renderer unavailable');
  return r.text();
}

// Serialize layout, discard the script context, and only display the result as a static image.
let queue = Promise.resolve();
export function renderFlow(source, dark, signal) {
  const job = queue.then(async () => {
    signal.throwIfAborted();
    engine ??= loadEngine().catch(error => { engine = undefined; throw error; });
    const script = await engine;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.sandbox = 'allow-scripts';
      frame.tabIndex = -1;
      frame.setAttribute('aria-hidden','true');
      frame.style.cssText = 'position:fixed;left:-5000px;top:0;width:1200px;height:800px;visibility:hidden;border:none';
      const finish = svg => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        window.removeEventListener('message', receive);
        frame.remove();
        if (typeof svg === 'string' && svg.startsWith('<svg')) resolve(svg);
        else reject(Error('Invalid flowchart'));
      };
      const cancel = () => finish(null);
      const receive = event => {
        if (event.source === frame.contentWindow && Object.hasOwn(event.data ?? {}, 'svg')) finish(event.data.svg);
      };
      frame.srcdoc = flowDocument(script, source, dark);
      const timer = setTimeout(cancel, 10000);
      window.addEventListener('message', receive);
      signal.addEventListener('abort', cancel);
      document.body.append(frame);
    });
  });
  queue = job.catch(() => {});
  return job;
}
