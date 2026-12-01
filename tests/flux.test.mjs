import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {parseBrief, evaluate, comparable, diff} from '../dist/engine.mjs';
import {readSse} from '../dist/sse.mjs';
import {createStudioServer} from '../server/local.mjs';
import {designPatch, functionCalls, parseProviderInput, providerResponse} from './provider-fixture.mjs';

const draft = parseBrief('5V to 3.3V 500mA');
const active = {id: 'test-project', name: 'Fixture power rail'};
const data = {question: 'What changed?', workflow: 'compare', history: [], context: {
  project: active, draft: {requirements: draft, mode: 'applied'}, component: null, savedRevisionCount: 1,
  revisions: [{id: 'previous', projectId: active.id, number: 1, requirements: {...draft, iout_a: .4}}],
  comparison: {baselineId: 'previous', targetId: 'draft'},
}};
const endpoint = '/api/v1/projects/test-project/flux/turns';

async function start(t, config = {}) {
  const server = createStudioServer(config);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

function send(origin, turn = data, headers = {}) {
  return fetch(origin + endpoint, {
    method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(turn),
  });
}

async function events(response) {
  const output = [];
  for await (const item of readSse(response.body)) output.push({event: item.event, data: JSON.parse(item.data)});
  return output;
}

test('serves the unchanged design workflow and streams validated evidence through Responses API adapter', async t => {
  const fakeKey = 'integration-fixture-secret';
  const origin = await start(t, {apiKey: fakeKey, model: 'fixture-model', async fetchImpl(url, init) {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init.headers.Authorization, 'Bearer ' + fakeKey);
    const {body, question, project_history, evidence} = parseProviderInput(init);
    assert.equal(question, 'What changed?');
    const input = parseProviderInput(init);
    assert.deepEqual(input.project, active);
    assert.equal(input.workflow, 'compare');
    assert.equal(input.revision_scope.baseline.id, 'previous');
    assert.equal(input.revision_scope.target.id, 'draft');
    assert.ok(!evidence.some(card => card.kind === 'Project input'));
    assert.deepEqual(project_history, []);
    assert.equal(body.model, 'fixture-model');
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.text.format.strict, true);
    const change = evidence.find(card => card.text.includes('requirements.iout_a changed'));
    assert.ok(change.text.includes('0.4 A to 0.5 A'));
    return providerResponse({focus: 'comparison', evidence_ids: [change.id], prose: 'Fabricated: 999 A'});
  }});
  const html = await fetch(origin).then(response => response.text());
  for (const label of ['Design', 'Files', 'Compare', 'Save revision', 'FLUX']) assert.ok(html.includes(label));
  for (const path of ['/', '/app.mjs', '/flux-panel.mjs', '/engine.mjs', '/catalog.json']) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    assert.ok(!(await response.text()).includes(fakeKey));
  }
  for (const path of ['/.env', '/server/flux/openai.mjs']) assert.equal((await fetch(origin + path)).status, 404);
  const response = await send(origin, {...data, history: [{projectId: active.id, question: 'What is the load?', answer: 'Project input: 0.5 A.'}]});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const stream = await events(response);
  assert.deepEqual(stream.map(item => item.event), ['accepted', 'status', 'answer', 'evidence', 'evidence', 'completed']);
  assert.match(stream[3].data.text, /current catalog and sizing engine/);
  assert.match(stream[4].data.text, /0\.4 A to 0\.5 A/);
  assert.ok(!JSON.stringify(stream).includes('999 A'));
});

test('rejects missing configuration, invalid context, oversized input and cross-origin calls', async t => {
  const unconfigured = await start(t);
  assert.equal((await send(unconfigured)).status, 503);
  const origin = await start(t, {apiKey: 'fixture', fetchImpl: () => assert.fail('Provider should be untouched')});
  assert.equal((await send(origin, data, {Origin: 'https://example.invalid'})).status, 403);
  assert.equal((await send(origin, {...data, context: {...data.context, draft: {mode: 'applied', requirements: {...draft, vin_min_v: 0}}}})).status, 422);
  assert.equal((await send(origin, {...data, extra: 'a'.repeat(50 * 1024)})).status, 413);
  assert.equal((await send(origin, data, {'Content-Type': 'text/plain'})).status, 415);
});

test('project scope rejects mismatched projects, revisions, inspected components, and history', async t => {
  const origin = await start(t, {apiKey: 'fixture', fetchImpl: () => assert.fail('Provider must not see foreign context')});
  const context = data.context;
  for (const foreign of [
    {...data, context: {...context, project: {id: 'different', name: 'Foreign project'}}},
    {...data, context: {...context, revisions: [{...context.revisions[0], projectId: 'different'}]}},
    {...data, context: {...context, component: {projectId: 'different', mpn: 'TPS62160'}}},
    {...data, history: [{projectId: 'different', question: 'Secret', answer: 'Secret'}]},
  ]) {
    const response = await send(origin, foreign);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'project_scope');
  }
  assert.equal((await send(origin, {...data, context: {...context, revisions: []}})).status, 422);
  assert.equal((await send(origin, {...data, context: {...context, savedRevisionCount: 2,
    revisions: [...context.revisions, {...context.revisions[0], id: 'unrequested'}]}})).status, 422);
});

test('a missing comparison baseline produces guidance without sending project data', async t => {
  const origin = await start(t, {apiKey: 'fixture', fetchImpl: () => assert.fail('An unavailable comparison should not call the provider')});
  const response = await send(origin, {...data, context: {...data.context, comparison: null, revisions: [], savedRevisionCount: 0}});
  const stream = await events(response);
  assert.match(stream.find(item => item.event === 'evidence').data.text, /baseline is missing/);
  assert.equal(stream.at(-1).event, 'completed');
});

test('unknown evidence is rejected and retry creates a fresh, streamed answer', async t => {
  let calls = 0;
  const origin = await start(t, {apiKey: 'fixture', fetchImpl: async (_, init) => {
    const {evidence} = parseProviderInput(init);
    return providerResponse({focus: 'review', evidence_ids: [++calls === 1 ? 'unverified' : evidence[0].id]});
  }});
  const error = await events(await send(origin));
  assert.equal(error.at(-1).data.code, 'invalid_plan');
  assert.ok(error.every(item => item.event !== 'evidence'));
  const retry = await events(await send(origin));
  assert.equal(retry.at(-1).event, 'completed');
});

test('provider failures and timeouts surface as safe terminal events', async t => {
  const denied = await start(t, {apiKey: 'fixture', fetchImpl: async () => new Response('sensitive upstream data', {status: 401})});
  const error = await events(await send(denied));
  assert.equal(error.at(-1).data.code, 'provider_credentials');
  assert.ok(!JSON.stringify(error).includes('sensitive upstream data'));
  const slow = await start(t, {apiKey: 'fixture', timeoutMs: 40, fetchImpl: async (_, {signal}) => {
    await once(signal, 'abort');
    throw signal.reason;
  }});
  assert.equal((await events(await send(slow))).at(-1).data.code, 'timeout');
});

test('a browser disconnect aborts the underlying model request', async t => {
  let startProvider, abortProvider;
  const started = new Promise(resolve => { startProvider = resolve; });
  const aborted = new Promise(resolve => { abortProvider = resolve; });
  const origin = await start(t, {apiKey: 'fixture', fetchImpl: async (_, {signal}) => {
    startProvider();
    await once(signal, 'abort');
    abortProvider();
    throw signal.reason;
  }});
  const controller = new AbortController();
  const response = await fetch(origin + endpoint, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(data), signal: controller.signal});
  assert.equal(response.status, 200);
  await started;
  controller.abort();
  const timeout = new AbortController();
  try {
    await Promise.race([aborted, once(AbortSignal.any([timeout.signal, AbortSignal.timeout(3000)]), 'abort').then(() => {
      if (!timeout.signal.aborted) assert.fail('Provider never received cancellation');
    })]);
  } finally { timeout.abort(); }
});

test('existing sizing and comparison keep their sample results', async t => {
  const origin = await start(t);
  const catalog = await fetch(origin + '/catalog.json').then(r => r.json());
  const buck = evaluate(draft, catalog);
  assert.equal(buck.shortlist[0].mpn, 'TPS62160');
  assert.equal(buck.shortlist[0].sizing.inductor_nominal_uh, 3.3);
  assert.deepEqual(evaluate(parseBrief('5V to 15V Boost 2A'), catalog).rejected.map(part => part.mpn), ['TPS55340','TPS61089']);
  const previous = evaluate({...draft, iout_a: .4}, catalog);
  assert.equal(diff(comparable(previous), comparable(buck)).find(row => row.field === 'requirements.iout_a').after, .5);
});

test('SSE reader handles split frames and refuses an incomplete final frame', async () => {
  const encode = new TextEncoder();
  const chunks = ['event: status\r', '\ndata: {"message":\r\ndata: "ready"}\r\n\r', '\n', 'data: partial'];
  const input = new ReadableStream({start(controller) {
    for (const chunk of chunks) controller.enqueue(encode.encode(chunk));
    controller.close();
  }});
  const reader = readSse(input);
  assert.deepEqual((await reader.next()).value, {event: 'status', data: '{"message":\n"ready"}'});
  await assert.rejects(reader.next(), /Incomplete event stream/);
});

test('native Responses tool calls stream activity, feed qualified results back and produce grounded evidence', async t => {
  let steps = 0;
  const origin = await start(t, {apiKey:'fixture', fetchImpl:async (_, init) => {
    const {body} = parseProviderInput(init);
    assert.equal(body.store, false);
    if (++steps === 1) {
      assert.equal(body.tools.length, 10);
      assert.ok(body.tools.every(tool => tool.strict && !tool.parameters.additionalProperties));
      return functionCalls([
        {id:'call_1', name:'calculate_feedback_resistors', args:{design:'draft', mpn:null, bottom_ohm:10_000}},
        {id:'call_2', name:'generate_design_report', args:{design:'baseline'}},
      ]);
    }
    const outputs = body.input.filter(item => item.type === 'function_call_output');
    assert.deepEqual(outputs.map(output => output.call_id), ['call_1', 'call_2']);
    assert.equal(body.input.find(item => item.type === 'function_call').call_id, 'call_1');
    const resistor = JSON.parse(outputs[0].output);
    const report = JSON.parse(outputs[1].output);
    assert.equal(resistor.ok, true);
    assert.equal(resistor.data.top.unit, 'Ω');
    assert.ok(Math.abs(resistor.data.top.value - 31250) < 1e-9);
    assert.equal(report.data.simulation.status, 'unavailable');
    return providerResponse({focus:'review', evidence_ids:[resistor.evidence_id, report.evidence_id]});
  }});
  const stream = await events(await send(origin, {...data, workflow:'ask', question:'Calculate feedback with Rbottom = 10 kΩ and generate a report.'}));
  assert.equal(steps, 2);
  assert.deepEqual(stream.filter(item => item.event === 'tool_activity').map(item => item.data.status),
    ['running','completed','running','completed']);
  assert.match(stream.find(item => item.event === 'evidence').data.text, /31250 Ω/);
  assert.equal(stream.find(item => item.event === 'report_artifact').data.report.requirements.iout_a, .4);
  assert.equal(stream.at(-1).event, 'completed');
});

test('unknown tools and bad arguments yield safe structured errors without running code', async t => {
  let steps = 0;
  const origin = await start(t, {apiKey:'fixture', fetchImpl:async (_, init) => {
    if (++steps === 1) return functionCalls([
      {id:'bad1', name:'exec', args:{command:'echo unsafe'}},
      {id:'bad2', name:'calculate_feedback_resistors', args:{design:'draft', mpn:null, bottom_ohm:'10kΩ'}},
    ]);
    const {body} = parseProviderInput(init);
    const outputs = body.input.filter(item => item.type === 'function_call_output').map(item => JSON.parse(item.output));
    assert.deepEqual(outputs.map(output => output.error.code), ['unknown_tool','invalid_arguments']);
    return providerResponse({focus:'limited', evidence_ids:outputs.map(output => output.evidence_id)});
  }});
  const stream = await events(await send(origin));
  assert.ok(stream.some(item => item.event === 'tool_activity' && item.data.status === 'unavailable'));
  assert.doesNotMatch(JSON.stringify(stream), /echo unsafe/);
  assert.equal(stream.at(-1).event, 'completed');
});

test('tool loop caps rounds and rejects oversized call batches before executing them', async t => {
  let steps = 0;
  const repeating = await start(t, {apiKey:'fixture', fetchImpl:async (_, init) => {
    const {body} = parseProviderInput(init);
    steps++;
    if (steps === 4) assert.equal(body.tool_choice, 'none');
    return functionCalls([{id:'call_' + steps, name:'get_project_context', args:{}}]);
  }});
  const limited = await events(await send(repeating));
  assert.equal(steps, 4);
  assert.equal(limited.at(-1).data.code, 'tool_limit');
  assert.equal(limited.filter(item => item.event === 'tool_activity' && item.data.status === 'completed').length, 3);

  const batched = await start(t, {apiKey:'fixture', fetchImpl:async () => functionCalls(
    Array.from({length:9}, (_, n) => ({id:'call_' + n, name:'get_project_context', args:{}}))
  )});
  const invalid = await events(await send(batched));
  assert.equal(invalid.at(-1).data.code, 'tool_limit');
  assert.ok(invalid.every(item => item.event !== 'tool_activity'));
});

test('different profiles change presentation while engineering facts and tool results remain identical', async t => {
  const inputs = [], outputs = [];
  const origin = await start(t, {apiKey:'fixture', fetchImpl:async (_, init) => {
    const input = parseProviderInput(init);
    inputs.push(input);
    const step = input.body.input.find(item => item.type === 'function_call_output');
    if (!step) return functionCalls([{id:'ind', name:'calculate_inductor', args:{design:'draft', mpn:null}}]);
    const output = JSON.parse(step.output);
    outputs.push(output.data);
    return providerResponse({focus:'review', evidence_ids:[output.evidence_id]});
  }});
  const memory = {preferences:{priority:'cost', manufacturers:['Unknown manufacturer'], packages:['QFN'], budget:'Under ₹150'},
    decisions:[{projectId:active.id, text:'Consider lower cost only after screening.'}], feedback:[]};
  const sendProfile = async (experience, explanation, preferences) => events(await send(origin, {...data, workflow:'ask',
    memory:{...memory, preferences, presentation:{experience, explanation}}}));
  const beginner = await sendProfile('beginner','detailed', memory.preferences);
  const expert = await sendProfile('expert','concise', {...memory.preferences, priority:'efficiency', manufacturers:['TI']});
  const text = stream => stream.find(item => item.event === 'answer').data.presentation;
  assert.match(text(beginner), /Nominal means/);
  assert.match(text(expert), /^Engineering findings/);
  assert.ok(text(beginner).length > text(expert).length);
  assert.deepEqual(beginner.filter(item => item.event === 'evidence'), expert.filter(item => item.event === 'evidence'));
  assert.deepEqual(outputs[0], outputs[1]);
  assert.equal(outputs[0].mpn, 'TPS62160');
  assert.equal(outputs[0].values.inductor_nominal_uh.value, 3.3);
  assert.equal(inputs[0].advisory_memory.preferences.priority, 'cost');
  assert.doesNotMatch(JSON.stringify(inputs[0]), /beginner|detailed/);
});

test('foreign or oversized memory is rejected before the provider receives it', async t => {
  const origin = await start(t, {apiKey:'fixture', fetchImpl:() => assert.fail('No unscoped memory may reach the provider')});
  const memory = {presentation:{experience:'beginner', explanation:'detailed'}, preferences:null, feedback:[]};
  const foreign = await send(origin, {...data, memory:{...memory, decisions:[{projectId:'not-project', text:'Foreign note'}]}});
  assert.equal(foreign.status, 403);
  const oversized = await send(origin, {...data, memory:{...memory, decisions:[{projectId:active.id, text:'x'.repeat(321)}]}});
  assert.equal(oversized.status, 422);
});

test('proposal approvals are scoped, tamper resistant, revalidated and revision-bound', async t => {
  const base = {version:'2026-11-26T08:00:00Z', headId:'previous', headNumber:1, requirements:draft};
  const origin = await start(t, {apiKey:'fixture', fetchImpl:async (_, init) => {
    const {body} = parseProviderInput(init);
    const tool = body.tools.find(item => item.name === 'propose_design_change');
    assert.ok(tool);
    const output = body.input.find(item => item.type === 'function_call_output');
    if (!output) return functionCalls([{id:'preview', name:tool.name, args:designPatch({iout_a:.6})}]);
    const toolResult = JSON.parse(output.output);
    assert.equal(toolResult.data.allowed, true);
    assert.equal(toolResult.data.ticket, undefined);
    return providerResponse({focus:'review', evidence_ids:[toolResult.evidence_id]});
  }});
  const stream = await events(await send(origin, {...data, question:'Raise the load to 0.6 A.', workflow:'design',
    context:{...data.context, base, comparison:null, revisions:[]}}));
  const preview = stream.find(item => item.event === 'design_proposal').data;
  assert.deepEqual(preview.changes, [{label:'Load current', unit:'A', before:.5, after:.6}]);
  const approval = (action, input, projectId = active.id) => fetch(origin + '/api/v1/projects/' + projectId + '/flux/proposals/' + action,
    {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(input)});
  const input = {confirmed:true, ticket:preview.ticket, current:base};
  assert.equal((await approval('apply', {...input, confirmed:false})).status, 422);
  assert.equal((await approval('apply', input, 'different')).status, 403);
  assert.equal((await approval('apply', {...input, ticket:'a' + input.ticket})).status, 422);
  assert.equal((await approval('undo', input)).status, 422);
  assert.equal((await approval('apply', {...input, current:{...base, requirements:{...draft, iout_a:.55}}})).status, 409);
  assert.equal((await approval('apply', {...input, current:{...base, headId:'another'}})).status, 409);
  const approved = await (await approval('apply', input)).json();
  assert.equal(approved.revision.number, 2);
  assert.equal(approved.revision.report.requirements.iout_a, .6);
  assert.equal(approved.revision.fluxParentId, 'previous');
  const current = {version:approved.revision.created, headId:approved.revision.id, headNumber:2,
    requirements:approved.revision.report.requirements};
  assert.equal((await approval('apply', {...input, current})).status, 409);
  const undone = await (await approval('undo', {confirmed:true, ticket:approved.undoTicket, current})).json();
  assert.equal(undone.revision.number, 3);
  assert.deepEqual(undone.revision.report.requirements, draft);
});

test('stateless tool continuation keeps the prompt and full provider output in order for multiple rounds', async t => {
  const sent = [];
  const reasoning = {type:'reasoning', id:'rs_fixture', summary:[], encrypted_content:'fixtureEncryptedReasoning'};
  const origin = await start(t, {apiKey:'fixture', fetchImpl:async (_, init) => {
    const {body} = parseProviderInput(init);
    sent.push(body);
    if (sent.length === 1) return functionCalls([
      {id:'one', name:'get_project_context', args:{}},
      {id:'two', name:'rank_components', args:{design:'draft'}},
    ], {reasoning:{...reasoning, created_by:'fixture-only'}});
    assert.deepEqual(body.input[0], sent[0].input[0]);
    assert.deepEqual(body.tools, sent[0].tools);
    assert.deepEqual(body.text, sent[0].text);
    assert.deepEqual(body.input.slice(1,6).map(item => item.id || item.call_id),
      ['fc_one', 'rs_fixture', 'fc_two', 'one', 'two']);
    assert.deepEqual(body.input[2], reasoning);
    if (sent.length === 2) return functionCalls([{id:'three',name:'calculate_capacitor',args:{design:'draft',mpn:null}}]);
    const tool = JSON.parse(body.input.at(-1).output);
    assert.equal(tool.evidence.kind, 'Output capacitor sizing');
    assert.equal(tool.evidence.id, tool.evidence_id);
    return providerResponse({focus:'review', evidence_ids:[tool.evidence_id]});
  }});
  const stream = await events(await send(origin, {...data, workflow:'ask'}));
  assert.equal(sent.length, 3);
  assert.equal(stream.at(-1).event, 'completed');
});

test('provider refusal, incomplete generation and malformed terminal events are sanitized', async t => {
  const cases = [
    [{type:'response.incomplete',response:{incomplete_details:{reason:'max_output_tokens'}}}, 'provider_incomplete'],
    [{type:'response.completed',response:{status:'completed',output:[{type:'message',
      content:[{type:'refusal',refusal:'raw upstream text'}]}]}}, 'provider_refusal'],
    [{type:'response.completed',response:{status:'in_progress',output:[]}}, 'provider_protocol'],
    ['invalid JSON', 'provider_protocol'],
  ];
  for (const [frame, code] of cases) {
    const source = typeof frame === 'string' ? frame : JSON.stringify(frame);
    const origin = await start(t, {apiKey:'fixture', fetchImpl:async () =>
      new Response('data: ' + source + '\n\n', {headers:{'Content-Type':'text/event-stream'}})});
    const stream = await events(await send(origin));
    assert.equal(stream.at(-1).data.code, code);
    assert.ok(stream.every(item => item.event !== 'evidence'));
    assert.doesNotMatch(JSON.stringify(stream), /raw upstream text/);
  }
});
