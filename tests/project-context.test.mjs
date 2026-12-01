import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {evaluate, parseBrief} from '../dist/engine.mjs';
import {getActiveProjectContext, readRequirementsForm} from '../dist/project-context.mjs';
import {resolveProjectContext} from '../server/flux/context.mjs';
import {evidenceFor, resolvePlan} from '../server/flux/evidence.mjs';

const catalog = JSON.parse(readFileSync(new URL('../dist/catalog.json', import.meta.url)));
const draft = parseBrief('5V to 3.3V 500mA');
const rev = (number, load) => ({
  id: 'saved-' + number, number, report: {...evaluate({...draft, iout_a:load}, catalog), injected: 'Untrusted file field'},
});
const rail = {id: 'rail', name: 'Sensor power rail', req: draft, revisions: [rev(1,.3), rev(2,.4), rev(3,.45)]};
const boost = {id: 'boost', name: 'Sensitive other project', req: parseBrief('5V to 15V Boost 2A'), revisions: []};
const workspace = {active: rail.id, projects: [rail, boost]};
const defaults = {projectId: rail.id, workflow: 'compare', working: null, component: null,
  baselineId: 'saved-2', targetId: 'saved-3'};
const capture = options => getActiveProjectContext(workspace, {...defaults, ...options}, catalog);

test('active context captures only chosen revisions, never exports or unrelated projects', () => {
  const snapshot = capture();
  assert.deepEqual(snapshot.project, {id: rail.id, name: rail.name});
  assert.deepEqual(snapshot.draft, {requirements: draft, mode: 'applied'});
  assert.deepEqual(snapshot.revisions.map(row => row.id), ['saved-2', 'saved-3']);
  assert.equal(snapshot.savedRevisionCount, 3);
  assert.doesNotMatch(JSON.stringify(snapshot), /Untrusted file field|Sensitive other project|saved-1/);
  assert.throws(() => capture({projectId: boost.id}), /active project/);
  assert.deepEqual(capture({workflow: 'review'}).revisions, []);
  assert.equal(capture({baselineId: 'foreign', targetId: 'draft'}).comparison, null);
});

test('valid working edits drive draft calculations and invalid edits are clearly excluded', () => {
  const working = {...draft, vin_min_v: 4.8, vin_max_v: 5.2, iout_a: .65, ripple_v: .02, efficiency: .91};
  const snapshot = capture({working, targetId: 'draft'});
  assert.deepEqual(snapshot.draft, {requirements: working, mode: 'unsaved'});
  const context = resolveProjectContext(snapshot, rail.id, 'compare', catalog);
  assert.equal(context.draft.report.output_power_w, 3.3 * .65);
  assert.equal(context.comparison.target.label, 'Unsaved draft');
  assert.equal(context.comparison.changes.find(row => row.field === 'requirements.iout_a').before, .4);
  assert.equal(context.comparison.changes.find(row => row.field === 'requirements.iout_a').after, .65);
  const form = new FormData();
  for (const [key, value] of Object.entries(working)) form.set(key, String(value));
  form.set('iout_a', '');
  assert.deepEqual(capture({working: readRequirementsForm(form)}).draft, {requirements: draft, mode: 'invalid_edits'});
  assert.equal(rail.req.iout_a, .5);
});

test('saved-to-saved comparison uses saved requirements even when a different working draft exists', () => {
  const snapshot = capture({working: {...draft, iout_a: .8}});
  const context = resolveProjectContext(snapshot, rail.id, 'compare', catalog);
  assert.equal(context.comparison.baseline.id, 'saved-2');
  assert.equal(context.comparison.target.id, 'saved-3');
  assert.equal(context.comparison.changes.find(row => row.field === 'requirements.iout_a').after, .45);
  const evidence = evidenceFor({...context, workflow: 'compare'}, catalog);
  assert.doesNotMatch(JSON.stringify(evidence), /0\.8 A|0\.5 A/);
  assert.ok(evidence.some(card => card.text.includes('0.4 A to 0.45 A')));
});

test('review grounds selections, regulator availability and rejection reasons in the recalculated report', () => {
  const activeWorkspace = {...workspace, active: boost.id};
  const options = {...defaults, projectId: boost.id, workflow: 'review'};
  const foreign = getActiveProjectContext(activeWorkspace, {...options, component: {projectId: rail.id, mpn: 'TPS62160'}}, catalog);
  assert.equal(foreign.component, null);
  const chosen = getActiveProjectContext(activeWorkspace, {...options, component: {projectId: boost.id, mpn: 'TPS55340'}}, catalog);
  const context = resolveProjectContext(chosen, boost.id, 'review', catalog);
  assert.equal(context.regulator, null);
  assert.equal(context.component.status, 'rejected');
  assert.deepEqual(context.component.candidate.reasons, context.draft.report.rejected[0].reasons);
  const evidence = evidenceFor({...context, workflow: 'review'}, catalog);
  const selection = evidence.find(card => card.kind === 'Workspace selection');
  const answer = resolvePlan({focus:'review', evidence_ids:[selection.id]}, evidence, 'review');
  assert.ok(answer.cards.some(card => card.kind === 'Regulator context' && card.text.includes('unresolved')));
  assert.equal(answer.cards.filter(card => card.kind === 'Rejected candidate').length, 2);
  assert.doesNotMatch(JSON.stringify(evidence), /Sensor power rail|TPS62160/);
  assert.equal(resolveProjectContext({...chosen, component: {projectId: boost.id, mpn: 'TPS62160'}}, boost.id, 'review', catalog).component.status, 'unavailable');
});
