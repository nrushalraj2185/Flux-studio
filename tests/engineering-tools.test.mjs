import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {parseBrief} from '../dist/engine.mjs';
import {resolveProjectContext} from '../server/flux/context.mjs';
import {engineeringTools, runEngineeringTool} from '../server/flux/engineering-tools.mjs';

const catalog = JSON.parse(readFileSync(new URL('../dist/catalog.json', import.meta.url)));
const buck = parseBrief('5V to 3.3V 500mA');
const boost = {...parseBrief('5V to 12V Boost 1A'), vin_min_v:4.75, vin_max_v:5.25};
const project = {id:'design', name:'Bench rail'};
const baseline = {id:'rev-1', projectId:project.id, number:1, requirements:{...buck, iout_a:.4}};

function registry(requirements = buck, catalogOverride = catalog) {
  const context = resolveProjectContext({project, draft:{mode:'applied', requirements},
    savedRevisionCount:1, revisions:[baseline], component:null,
    comparison:{baselineId:baseline.id, targetId:'draft'}}, project.id, 'ask', catalogOverride);
  return engineeringTools({...context, question:'Calculate the divider with Rbottom = 10 kΩ.'}, catalogOverride);
}
const invoke = (tools, name, args) => runEngineeringTool(tools.get(name), JSON.stringify(args));
const assertQty = (quantity, value, unit) => {
  assert.equal(quantity.unit, unit);
  assert.ok(Math.abs(quantity.value - value) < 1e-9, `expected ${value} ${unit}, got ${quantity.value}`);
};

test('buck calculation tools reuse reference LC, ripple equation and feedback ratio with explicit units', () => {
  const tools = registry();
  const args = {design:'draft', mpn:null};
  const {data: l} = invoke(tools, 'calculate_inductor', args);
  const {data: c} = invoke(tools, 'calculate_capacitor', args);
  const {data: r} = invoke(tools, 'calculate_feedback_resistors', {...args, bottom_ohm:10_000});
  const delta = (5 - 3.3) * (3.3 / 5) / (2.25e6 * 3.3e-6 * .8);
  assertQty(l.values.inductor_nominal_uh, 3.3, 'µH');
  assertQty(l.values.inductor_ripple_pp_bound_a, delta, 'A');
  assertQty(l.values.inductor_peak_normal_a, .5 + delta / 2, 'A');
  assertQty(c.values.cout_nominal_uf_assuming_50pct_retention, 22, 'µF');
  assertQty(c.values.cout_effective_min_uf, delta / (8 * 2.25e6 * .015) * 1e6, 'µF');
  assertQty(c.values.cout_esr_max_ohm, .015 / delta, 'Ω');
  assertQty(r.ratio, 3.3 / .8 - 1, 'ratio');
  assertQty(r.top, 31_250, 'Ω');
  assert.equal(invoke(tools, 'calculate_feedback_resistors', {...args, bottom_ohm:null}).data.top.value, null);
  assert.equal(invoke(tools, 'calculate_feedback_resistors', {...args, bottom_ohm:1000}).error.code, 'resistance_unconfirmed');
});

test('boost calculations use VIN corners and preserve catalog ranking and rejected reasons', () => {
  const tools = registry(boost);
  const args = {design:'draft', mpn:'TPS61089'};
  const dc = 1 - 4.75 / 12;
  const iin = 12 / (4.75 * .85);
  const {data: l} = invoke(tools, 'calculate_inductor', args);
  const {data: c} = invoke(tools, 'calculate_capacitor', args);
  assertQty(l.values.inductor_nominal_uh, 5.25 * (1 - 5.25 / 12) / (500e3 * .8 * .3 * iin) * 1e6, 'µH');
  assertQty(c.values.cout_effective_min_uf, dc / (500e3 * .015) * 1e6, 'µF');
  assert.deepEqual(invoke(tools, 'rank_components', {design:'draft'}).data.ranked.map(row => row.mpn), ['TPS61089', 'TPS55340']);
  const rejected = registry(parseBrief('5V to 15V Boost 2A'));
  const {data} = invoke(rejected, 'validate_design', {design:'draft'});
  assert.equal(data.status, 'no_candidate');
  assert.equal(data.simulation.status, 'unavailable');
  assert.match(data.checked[0].reasons.join(' '), /peak switch limit/);
  assert.equal(invoke(rejected, 'calculate_inductor', {design:'draft', mpn:'TPS55340'}).error.code, 'candidate_unavailable');
});

test('specification and search tools require sources and report catalog limits explicitly', () => {
  const tools = registry();
  const {data} = invoke(tools, 'get_component_specifications', {mpn:'tps61089'});
  assert.match(data.source.url, /^https:\/\/www\.ti\.com\//);
  assert.deepEqual(data.specifications.max_duty_used, {value:null, unit:'ratio'});
  assert.equal(invoke(tools, 'get_component_specifications', {mpn:'InventedPart'}).error.code, 'specifications_unavailable');
  assert.deepEqual(invoke(tools, 'search_components', {query:'tps', topology:'buck', limit:5}).data.results.map(row => row.mpn), ['TPS62160']);
  const fake = [{...catalog[0], source:'https://invalid.example/tps62160.pdf'}];
  const untrusted = registry(buck, fake);
  assert.equal(invoke(untrusted, 'get_component_specifications', {mpn:'TPS62160'}).error.code, 'specifications_unavailable');
  assert.equal(invoke(untrusted, 'validate_design', {design:'draft'}).error.code, 'source_unavailable');
});

test('only typed, bounded schema arguments are accepted and project data stays scoped', () => {
  const tools = registry();
  assert.equal(tools.size, 10);
  assert.equal(runEngineeringTool(tools.get('exec'), '{}').error.code, 'unknown_tool');
  assert.equal(runEngineeringTool(tools.get('rank_components'), '[]').error.code, 'invalid_arguments');
  for (const bottom_ohm of ['10kΩ', 0, -1]) {
    assert.equal(invoke(tools, 'calculate_feedback_resistors', {design:'draft', mpn:null, bottom_ohm}).error.code, 'invalid_arguments');
  }
  assert.equal(invoke(tools, 'search_components', {query:null, topology:null, limit:10.5}).error.code, 'invalid_arguments');
  assert.equal(invoke(tools, 'search_components', {query:null, topology:null, limit:11}).error.code, 'invalid_arguments');
  assert.equal(invoke(tools, 'get_project_context', {projectId:'other'}).error.code, 'invalid_arguments');
  assert.equal(invoke(tools, 'rank_components', {design:'foreign-revision'}).error.code, 'invalid_arguments');
  const compare = invoke(tools, 'compare_revisions', {}).data;
  assert.equal(compare.baseline.id, baseline.id);
  assert.deepEqual(compare.changes.find(change => change.field === 'requirements.iout_a'),
    {field:'requirements.iout_a', before:.4, after:.5, delta:.5-.4, unit:'A'});
  const report = invoke(tools, 'generate_design_report', {design:'baseline'}).artifact.report;
  assert.equal(report.requirements.iout_a, .4);
  assert.equal(report.simulation.status, 'unavailable');
  assert.equal(report.shortlist[0].mpn, 'TPS62160');
});

test('the shared engine rejects an overflowing loss estimate before storing a report', () => {
  assert.throws(() => registry({...buck, vin_min_v:1e307, vin_max_v:1e307, vout_v:1e155, iout_a:1e150, efficiency:1e-8}),
    /invalid sizing/);
});
