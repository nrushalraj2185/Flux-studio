import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFluxMemory} from '../dist/flux-memory.mjs';

const storage = () => {
  const data = new Map();
  return {getItem:key => data.get(key) ?? null, setItem:(key, value) => data.set(key, value),
    removeItem:key => data.delete(key)};
};
const prefs = {enabled:true, experience:'beginner', explanation:'detailed', priority:'efficiency',
  manufacturers:['TI'], packages:['QFN'], budget:'Under ₹150'};

test('preferences resolve per browser profile and explicit confirmations are editable and deletable', () => {
  const first = storage(), other = storage();
  const memory = createFluxMemory(first);
  assert.equal(memory.profile().enabled, false);
  memory.saveProfile(prefs);
  assert.deepEqual(createFluxMemory(first).profile(), prefs);
  assert.deepEqual(memory.confirmation().preferences.packages, ['QFN']);
  const different = createFluxMemory(other);
  different.saveProfile({...prefs, experience:'expert', explanation:'concise', manufacturers:['Analog Devices']});
  assert.equal(memory.profile().experience, 'beginner');
  assert.equal(different.profile().experience, 'expert');
  memory.saveProfile({...prefs, manufacturers:[]});
  assert.deepEqual(memory.confirmation().preferences.manufacturers, []);
  memory.deleteProfile();
  assert.equal(memory.confirmation(), null);
  assert.equal(memory.profile().enabled, false);
  assert.equal(different.profile().enabled, true);
});

test('project decisions, component selection, turns and feedback persist separately, scoped to the active project', () => {
  const backing = storage(), memory = createFluxMemory(backing);
  memory.saveProfile(prefs);
  memory.inspect('alpha', 'TPS62160');
  memory.saveTurn('alpha', {id:'first', question:'What is the regulator?', title:'Review', cards:[]});
  memory.saveDecision('alpha', 'The regulator should use a QFN footprint.');
  memory.saveDecision('alpha', 'The enclosure has a brass label.');
  memory.saveDecision('beta', 'Regulator business case is private.');
  memory.saveFeedback('alpha', {turnId:'first', kind:'rejected', topic:'Regulator selection', summary:'TPS62160 was shortlisted.', note:'Footprint too large.'});
  memory.saveFeedback('beta', {turnId:'other', kind:'correction', topic:'Private regulator', note:'Private correction'});
  const reloaded = createFluxMemory(backing);
  const sent = reloaded.forTurn('alpha', 'Which regulator package works?', 'ask', [
    {projectId:'alpha', question:'What is the regulator.', answer:'TPS62160.'},
    {projectId:'alpha', question:'What is the enclosure?', answer:'Painted brass.'},
    {projectId:'beta', question:'Private regulator history?', answer:'Private beta context.'},
  ]);
  assert.deepEqual(sent.history.map(turn => turn.question), ['What is the regulator.']);
  assert.deepEqual(sent.memory.decisions.map(item => item.text), ['The regulator should use a QFN footprint.']);
  assert.deepEqual(sent.memory.feedback.map(item => item.kind), ['rejected']);
  assert.doesNotMatch(JSON.stringify(sent), /private|brass/i);
  assert.equal(reloaded.project('alpha').inspected, 'TPS62160');
  assert.equal(reloaded.project('alpha').turns.length, 1);
  const compare = reloaded.forTurn('alpha', 'Explain revision changes', 'compare', sent.history);
  assert.deepEqual(compare.history, []);
  assert.equal(compare.memory.preferences, null);
  assert.deepEqual(compare.memory.feedback, []);
  assert.equal(reloaded.forTurn('alpha', 'How many amps?', 'ask', sent.history).memory.preferences, null);
  reloaded.clearProject('alpha');
  assert.equal(reloaded.project('alpha').turns.length, 0);
  assert.equal(reloaded.feedback('alpha').length, 0);
  assert.equal(reloaded.project('beta').decisions.length, 1);
});

test('disabled memory neither updates nor recalls saved records', () => {
  const memory = createFluxMemory(storage());
  memory.saveProfile(prefs);
  memory.saveDecision('alpha', 'Original regulator decision.');
  memory.saveProfile({...prefs, enabled:false});
  memory.saveDecision('alpha', 'This disabled action should not persist.');
  memory.inspect('alpha', 'TPS62160');
  assert.equal(memory.project('alpha').inspected, null);
  assert.equal(memory.project('alpha').decisions.length, 1);
  assert.deepEqual(memory.forTurn('alpha', 'regulator', 'ask', []), {history:[], memory:null});
});
