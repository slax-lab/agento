import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineView } from '../src/session-mirror.mjs';
import { goalText } from '../src/session-endpoints.mjs';
import { turnFiles, mutation } from '../src/git.mjs';
test('native timeline nests child tasks, retains jobs and replays reports by provider time', () => {
  const start = 1800000000000;
  const c = {
    turns: [
      {
        turn_id: '1',
        started_at: start,
        status: 'running',
        items: [
          { type: 'user_message', text: 'private' },
          { type: 'reasoning', text: 'not public' },
          { type: 'tool_call', agent_refs: [{ agent_id: 'c', role: 'review', status: 'running' }] },
          { type: 'assistant_message', text: 'first', created_at: start + 1000 },
          { type: 'assistant_message', text: 'second', created_at: start + 310000 },
        ],
      },
    ],
    tasks: [{ task_id: 'j', command: 'check', status: 'running' }],
    childPlans: { c: { entries: [{ step: 'review', status: 'in_progress' }] } },
  };
  const view = timelineView(c, 'name', start + 311000, true, 300000);
  assert.equal(view.trees.length, 1);
  const [agent, job, child] = view.trees[0].tasks;
  assert.equal(child.parent, agent.id);
  assert.equal(job.title, 'check');
  assert.equal(view.activeTreeId, view.trees[0].id);
  assert.deepEqual(
    view.reports.map((r) => r.summary.progress),
    [['first']],
  );
  assert.equal(view.reports[0].toolCount, 1);
  c.turns[0].status = 'ended';
  assert.deepEqual(
    timelineView(c, 'name', start + 312000, true, 300000).reports.map((r) => r.summary.progress),
    [['first'], ['second']],
  );
  assert.equal(timelineView({}, 'name').reports.length, 0);
});
test('only successful structured mutations create diffs and a provider patch wins', () => {
  const edit = {
    type: 'tool_call',
    status: 'ended',
    outcome: 'completed',
    name: 'StrReplaceFile',
    input: { path: 'a', edit: { old_string: 'a', new_string: 'b' } },
  };
  const turn = {
    items: [
      edit,
      { ...edit, outcome: 'failed' },
      { type: 'file_change', outcome: 'declined', changes: [{ path: 'b' }] },
    ],
  };
  const files = turnFiles(turn, undefined);
  assert.equal(files.length, 1);
  assert.equal(files[0].additions, 1);
  assert.equal(files[0].deletions, 1);
  assert.equal(mutation(edit)?.args.file_path, 'a');
  assert.equal(turnFiles(turn, '--- a/f\n+++ b/f\n@@\n-old\n+new')[0].path, 'f');
});
test('goal only captures an explicit command with an objective', () => {
  assert.equal(goalText('/goal a\nb'), 'a\nb');
  assert.throws(() => goalText('/goal'), /填写/);
  assert.ok(!goalText('/goals'));
});

test('only confirmed ACP mutations appear in the file review',()=>{
  const item={type:'tool_call',outcome:'completed',acpDiffs:[{path:'a',oldText:'a',newText:'b'},
    {path:'new',newText:'one\ntwo\n'}]};
  const files=turnFiles({items:[item,{...item,outcome:'failed'},{...item,outcome:'in_progress'}]},'');
  assert.deepEqual(files.map((x:any)=>[x.path,x.kind,x.additions,x.deletions]),[['a','update',1,1],['new','add',2,0]]);
});

test('native timeline edits persist separately from a provider plan, with idempotent dispatch', async () => {
  const { editTimeline, withEdits } = await import('../src/timeline-edits.mjs');
  const plan = { plans:{ t:{entries:[{step:'build',status:'pending'}]} } };
  const view = timelineView(plan,'Build');
  const tree = view.trees[0].id, task = view.trees[0].tasks[0].id;
  const [edits] = editTimeline(view,{}, { action:'priority',tree,task,priority:'P0' });
  const target = { kind:'task',tree,task };
  const [notes,result] = editTimeline(view,edits,{ action:'annotate',id:'a',target,text:'verify' });
  assert.equal(result.context.taskTitle,'build');
  const control = {action:'control',intent:'pause',target,id:'b',text:'pause'};
  const [saved,first] = editTimeline(view,notes,control);
  assert.equal(first.dispatch,true);
  assert.equal(editTimeline(view,saved,control)[1].dispatch,false);
  const [updated] = editTimeline(view,saved,{action:'delivery',id:'b',delivery:'accepted'});
  const restored = withEdits(timelineView(plan,'Build'),structuredClone(updated));
  assert.equal(restored.trees[0].tasks[0].priority,'P0');
  assert.equal(restored.annotations[1].control.delivery,'accepted');
  assert.throws(()=>editTimeline(view,notes,{...control,target:{...target,task:'gone'}}));
  assert.equal(view.trees[0].tasks[0].priority,null);
});

test('timeline activation delegates native sessions and reloads local edits after teardown', async () => {
  const { installTimeline } = await import('../src/timeline-edits.mjs');
  const sessionId = 'agent-connect-test';
  const view = timelineView({ plans:{ t:{entries:[{ step:'build',status:'pending' }] } } },'Build');
  let persisted: any;
  const original = () => 'native';
  const timeline: any = { edit: original };
  for (let i = 0; i < 2; i++) {
    const effects: any[] = [];
    const store = { loadAll:async()=>({global:persisted}), setGlobal:async(v:any)=>{persisted=structuredClone(v);}, close:async()=>{} };
    const ctx: any = { timeline, inject:(_:any,activate:any)=>activate(ctx),effect:(fn:any)=>effects.push(fn()),
      storage:{ backend:{ get:()=>({kv:{open:async()=>store}}) }} };
    const thread = {mirror:{values:{timeline:view},update:()=>{}}};
    const source: any = {rows:new Map([[sessionId,{}]]),threads:new Map([[sessionId,thread]])};
    installTimeline(ctx,source);
    assert.equal(timeline.edit({sessionId:'local'}),'native');
    const target = {kind:'tree',tree:view.trees[0].id};
    await timeline.edit({sessionId,action:'annotate',id:String(i),text:'note',target});
    assert.equal(source.timelineEdits[sessionId].annotations.length,i+1);
    for (const dispose of effects.reverse()) await dispose();
    assert.equal(timeline.edit,original);
    assert.equal(source.timelineEdits,undefined);
  }
});
