import {expect, test} from '@playwright/test';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createStudioServer} from '../../server/local.mjs';
import {designPatch, functionCalls, parseProviderInput, providerResponse} from '../provider-fixture.mjs';

let studio, origin, inputs, releaseProvider;
test.beforeEach(async ({page}) => {
  inputs = [];
  studio = createStudioServer({apiKey: 'fixture-key', fetchImpl: async (_, init) => {
    const input = parseProviderInput(init);
    inputs.push(input);
    if (input.workflow === 'design') {
      const outputs = input.body.input.filter(item => item.type === 'function_call_output');
      if (!outputs.length) return functionCalls([
        {id:'propose', name:'propose_design_change', args:designPatch({iout_a:input.question.includes('4 A') ? 4 : .6})},
      ]);
      return providerResponse({focus:'review', evidence_ids:outputs.map(item => JSON.parse(item.output).evidence_id)});
    }
    if (input.question === 'Compare the screened components and show their ranking.') {
      const outputs = input.body.input.filter(item => item.type === 'function_call_output');
      if (!outputs.length) return functionCalls([{id:'rank', name:'rank_components', args:{design:'draft'}}]);
      return providerResponse({focus:'review', evidence_ids:outputs.map(item => JSON.parse(item.output).evidence_id)});
    }
    if (input.question === 'Calculate the inductor and create a design report.') {
      const outputs = input.body.input.filter(item => item.type === 'function_call_output');
      if (!outputs.length) return functionCalls([
        {id:'ind', name:'calculate_inductor', args:{design:'draft', mpn:null}},
        {id:'report', name:'generate_design_report', args:{design:'draft'}},
      ]);
      return providerResponse({focus:'review', evidence_ids:outputs.map(item => JSON.parse(item.output).evidence_id)});
    }
    if (input.question === 'Wait for this review.') await new Promise(resolve => { releaseProvider = resolve; });
    if (input.question === 'Please retry.' && inputs.filter(item => item.question === input.question).length === 1) {
      return new Response(null, {status: 429});
    }
    const change = input.evidence.find(card => card.text.includes('requirements.iout_a changed'));
    return providerResponse({
      focus: input.question.includes('changes') ? 'comparison' : 'review',
      evidence_ids: [(input.question.includes('changes') && change ? change : input.evidence[0]).id],
    });
  }});
  studio.listen(0, '127.0.0.1');
  await once(studio, 'listening');
  origin = 'http://127.0.0.1:' + studio.address().port;
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.goto(origin);
});
test.afterEach(async () => {
  releaseProvider?.();
  releaseProvider = undefined;
  await new Promise(resolve => {
    studio.close(resolve);
    studio.closeAllConnections();
  });
});

const assistant = page => page.locator('.assistant');
async function ask(page, text) {
  await page.getByRole('textbox', {name: 'Ask about this project'}).fill(text);
  await page.getByRole('button', {name: 'Send question'}).click();
}

async function openSettings(page) {
  await page.getByRole('button', {name:'Design assistant settings'}).click();
  return page.getByRole('dialog', {name:'FLUX settings'});
}

async function configureMemory(page, {experience, explanation, enabled = true} = {}) {
  const settings = await openSettings(page);
  await settings.getByRole('checkbox', {name:/Enable FLUX memory/}).setChecked(enabled);
  if (experience) await settings.getByLabel('Engineering experience').selectOption(experience);
  if (explanation) await settings.getByLabel('Explanation style').selectOption(explanation);
  await settings.getByRole('button', {name:'Save settings'}).click();
  await expect(settings).toContainText('FLUX settings saved.');
  await settings.getByRole('button', {name:'Close FLUX settings'}).click();
}

test('FLUX streams pinned evidence and keeps completed history separate by project', async ({page}) => {
  await configureMemory(page);
  await page.getByRole('button', {name: 'Explain changes'}).click();
  await expect(assistant(page)).toContainText('0.4 A to 0.5 A');
  await ask(page, 'Which design is this?');
  await expect(assistant(page).locator('.flux-answer').last()).toContainText('load 0.5 A');
  expect(inputs[1].project_history.map(turn => turn.question)).toEqual(['Explain revision changes']);

  await ask(page, 'Wait for this review.');
  await expect(assistant(page)).toContainText('FLUX is selecting evidence');
  await expect.poll(() => typeof releaseProvider).toBe('function');
  await page.getByRole('button', {name: /15 V boost stage/}).click();
  await expect(assistant(page)).not.toContainText('Wait for this review.');
  releaseProvider();
  await ask(page, 'What is the boost load?');
  await expect(assistant(page)).toContainText('load 2 A');
  expect(inputs.at(-1).project_history).toEqual([]);
  expect(inputs.at(-1).project.name).toBe('15 V boost stage');
  expect(inputs.at(-1).project.id).not.toBe(inputs[0].project.id);
  expect(JSON.stringify(inputs.at(-1))).not.toContain('Sensor power rail');
  await page.getByRole('button', {name: /Sensor power rail/}).click();
  await expect(assistant(page)).toContainText('Wait for this review.');
  await expect(assistant(page)).not.toContainText('What is the boost load?');
});

test('retry reuses the question without adding a duplicate turn', async ({page}) => {
  await ask(page, 'Please retry.');
  await expect(assistant(page)).toContainText('rate limited');
  await page.getByRole('button', {name: 'Retry', exact: true}).click();
  await expect(assistant(page)).toContainText('load 0.5 A');
  await expect(assistant(page).locator('.message.user')).toHaveCount(1);
  expect(inputs).toHaveLength(2);
  expect(inputs[1].project_history).toEqual([]);
});

test('project creation, applied edits, revisions, files and compare still work', async ({page}) => {
  await page.getByRole('button', {name: /New project/}).click();
  await page.getByLabel('Project name').fill('USB sensor');
  await page.getByRole('button', {name: 'Create project'}).click();
  await expect(page.getByRole('heading', {name: 'USB sensor'})).toBeVisible();
  await page.getByRole('button', {name: /Save revision/}).click();
  await page.getByLabel('LOAD · A').fill('0.6');
  await page.getByRole('button', {name: 'Apply & evaluate'}).click();
  await page.getByRole('main').getByRole('button', {name: /Compare/}).click();
  await expect(page.getByRole('table')).toContainText('requirements.iout_a');
  await expect(page.getByRole('table')).toContainText('0.6');
  await page.getByRole('button', {name: /Files/}).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', {name: /Download JSON/}).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('usb-sensor-draft-report.json');
  expect(JSON.parse(await readFile(await download.path(), 'utf8')).requirements.iout_a).toBe(.6);
  await page.reload();
  await expect(page.getByRole('heading', {name: 'USB sensor'})).toBeVisible();
  await expect(page.getByLabel('LOAD · A')).toHaveValue('0.6');
  expect(inputs).toHaveLength(0);
});

test('Review uses pending inputs and the inspected component without modifying the saved draft', async ({page}) => {
  await page.getByLabel('LOAD · A').fill('0.7');
  await page.getByRole('button', {name: 'Inspect TPS62160'}).click();
  await expect(page.locator('#context')).toContainText('Unsaved draft preview');
  await expect(page.locator('#context')).toContainText('TPS62160');
  await page.getByRole('button', {name: 'Review design'}).click();
  await expect(assistant(page)).toContainText('load 0.7 A');
  await expect(assistant(page)).toContainText('valid unsaved edits');
  expect(inputs[0].workflow).toBe('review');
  expect(inputs[0].revision_scope).toBeNull();
  expect(inputs[0].evidence.some(card => card.kind === 'Workspace selection' && card.text.includes('TPS62160'))).toBe(true);

  await page.getByRole('main').getByRole('button', {name: /Compare/}).click();
  await page.getByRole('button', {name: 'Explain changes'}).click();
  await expect(assistant(page)).toContainText('0.4 A to 0.7 A');
  expect(inputs[1].workflow).toBe('compare');
  expect(inputs[1].revision_scope.target.label).toBe('Unsaved draft');
  await page.getByLabel('COMPARE WITH').selectOption({label:'Revision 2'});
  await page.getByRole('button', {name: 'Explain changes'}).click();
  await expect(assistant(page).locator('.flux-answer').last()).toContainText('0.4 A to 0.5 A');
  expect(inputs[2].revision_scope.target.label).toBe('Revision 2');
  expect(JSON.stringify(inputs[2])).not.toContain('0.7 A');

  await page.getByRole('button', {name: /Files/}).click();
  await page.getByLabel('SOURCE').selectOption({label:'Current draft'});
  const report = JSON.parse(await page.locator('pre').textContent());
  expect(report.requirements.iout_a).toBe(.5);
  await page.getByRole('button', {name: /15 V boost stage/}).click();
  await expect(page.locator('#context')).not.toContainText('TPS62160');
  await page.getByRole('button', {name: /Sensor power rail/}).click();
  await expect(page.getByLabel('LOAD · A')).toHaveValue('0.7');
});

test('invalid working inputs are excluded and disclosed in the design review', async ({page}) => {
  await page.getByLabel('LOAD · A').fill('');
  await expect(page.locator('#context')).toContainText('invalid edits excluded');
  await page.getByRole('button', {name: 'Review design'}).click();
  await expect(assistant(page)).toContainText('load 0.5 A');
  await expect(assistant(page)).toContainText('invalid or incomplete edits');
});

test('assistant shows engineering tool activity and downloads the generated design report', async ({page}) => {
  await ask(page, 'Calculate the inductor and create a design report.');
  const panel = assistant(page);
  await expect(panel.getByRole('list', {name:'Engineering tool activity'})).toContainText('Calculating inductance and inductor currents · Complete');
  await expect(panel).toContainText('Generating the engineering design report · Complete');
  await expect(panel).toContainText('3.3 µH nominal');
  const pendingDownload = page.waitForEvent('download');
  await panel.getByRole('button', {name:'Download design report JSON'}).click();
  const downloaded = await pendingDownload;
  expect(downloaded.suggestedFilename()).toBe('flux-design-report.json');
  const report = JSON.parse(await readFile(await downloaded.path(), 'utf8'));
  expect(report.project.name).toBe('Sensor power rail');
  expect(report.simulation.status).toBe('unavailable');
  expect(report.shortlist[0].sizing.inductor_nominal_uh).toBe(3.3);
});

test('preferences, inspected parts, project decisions, conversation and corrections persist across reload', async ({page}) => {
  const settings = await openSettings(page);
  await settings.getByRole('checkbox', {name:/Enable FLUX memory/}).check();
  await settings.getByLabel('Engineering experience').selectOption('beginner');
  await settings.getByLabel('Explanation style').selectOption('detailed');
  await settings.getByLabel('Design priority').selectOption('compactness');
  await settings.getByLabel('Preferred manufacturers').fill('TI, Analog Devices');
  await settings.getByLabel('Preferred component packages').fill('QFN');
  await settings.getByLabel('Budget preferences').fill('Under ₹150');
  await settings.getByRole('button', {name:'Save settings'}).click();
  await settings.getByLabel('Design decision').fill('Keep a QFN regulator footprint.');
  await settings.getByRole('button', {name:'Save design decision'}).click();
  await settings.getByRole('button', {name:'Close FLUX settings'}).click();
  await page.getByRole('button', {name:'Inspect TPS62160'}).click();
  await ask(page, 'Review the regulator.');
  await expect(assistant(page)).toContainText('Start with the project inputs');
  await assistant(page).getByText('Remember feedback').click();
  await assistant(page).getByLabel('Feedback type').selectOption('correction');
  await assistant(page).getByLabel('Feedback note').fill('The regulator footprint target is QFN.');
  await assistant(page).getByRole('button', {name:'Save feedback'}).click();
  await expect(assistant(page)).toContainText('Feedback saved · correction');
  await page.reload();
  await expect(assistant(page)).toContainText('Review the regulator.');
  await expect(page.locator('#context')).toContainText('TPS62160');
  await openSettings(page);
  await expect(settings.getByLabel('Engineering experience')).toHaveValue('beginner');
  await expect(settings.getByLabel('Preferred manufacturers')).toHaveValue('TI, Analog Devices');
  await expect(settings.getByLabel('Preferred component packages')).toHaveValue('QFN');
  await expect(settings.getByLabel('Budget preferences')).toHaveValue('Under ₹150');
  await expect(settings).toContainText('Keep a QFN regulator footprint.');
  await expect(settings).toContainText('The regulator footprint target is QFN.');
  await settings.getByRole('button', {name:'Close FLUX settings'}).click();
  await ask(page, 'Which regulator package is suitable?');
  await expect.poll(() => inputs.at(-1).advisory_memory?.feedback?.[0]?.kind).toBe('correction');
  expect(inputs.at(-1).advisory_memory.preferences.priority).toBe('compactness');
  expect(inputs.at(-1).project_history.map(turn => turn.question)).toContain('Review the regulator.');

  await page.getByRole('button', {name:/15 V boost stage/}).click();
  await expect(page.locator('#context')).toContainText('15 V boost stage');
  await ask(page, 'Review the regulator.');
  await expect(assistant(page)).toContainText('load 2 A');
  expect(inputs.at(-1).advisory_memory.feedback).toEqual([]);
  expect(inputs.at(-1).advisory_memory.decisions).toEqual([]);
  expect(inputs.at(-1).project_history).toEqual([]);
});

test('disabling memory omits saved context and deleting preferences resets the panel', async ({page}) => {
  await configureMemory(page, {experience:'expert', explanation:'concise'});
  await ask(page, 'Review the regulator and package.');
  await expect(assistant(page)).toContainText('Engineering findings');
  const settings = await openSettings(page);
  await settings.getByRole('checkbox', {name:/Enable FLUX memory/}).uncheck();
  await settings.getByRole('button', {name:'Save settings'}).click();
  await settings.getByRole('button', {name:'Close FLUX settings'}).click();
  await page.reload();
  await expect(assistant(page)).not.toContainText('Review the regulator and package.');
  await ask(page, 'Review that regulator.');
  await expect(assistant(page)).toContainText('load 0.5 A');
  expect(inputs.at(-1).project_history).toEqual([]);
  expect(inputs.at(-1).advisory_memory).toBeUndefined();
  await openSettings(page);
  await settings.getByRole('button', {name:'Delete saved preferences'}).click();
  await expect(settings.getByLabel('Engineering experience')).toHaveValue('');
  await expect(settings).toContainText('No saved preference confirmations.');
  page.once('dialog', dialog => dialog.accept());
  await settings.getByRole('button', {name:'Clear project memory'}).click();
  await expect(settings).toContainText('0 saved conversations');
  await expect(settings.getByRole('status')).toContainText('Design and revisions retained.');
  await settings.getByRole('button', {name:'Close FLUX settings'}).click();
  await expect(page.getByRole('heading', {name:'Sensor power rail'})).toBeVisible();
  await expect(page.locator('#subtitle')).toContainText('2 saved revisions');
});

const modeGroup = page => page.getByRole('group', {name:'FLUX mode'});
const proposal = page => page.getByRole('region', {name:'Proposed design change'});
async function requestChange(page, text) {
  await modeGroup(page).getByRole('button', {name:'Design', exact:true}).click();
  await ask(page, text);
}

test('Design proposes a screened change, explicit approval saves it, and undo adds a restoring revision', async ({page}) => {
  await modeGroup(page).getByRole('button', {name:'Design', exact:true}).click();
  await assistant(page).getByRole('button', {name:'Change load'}).click();
  await expect(page.getByRole('textbox', {name:'Ask about this project'})).toBeFocused();
  await ask(page, 'Raise the output load to 0.6 A.');
  await expect(proposal(page)).toContainText('latest R2');
  await expect(proposal(page).getByRole('table', {name:'Before and after'})).toContainText('0.6 A');
  await expect(assistant(page)).toContainText('Checking the proposed design change · Complete');
  await expect(page.getByLabel('LOAD · A')).toHaveValue('0.5');
  await expect(page.locator('#subtitle')).toContainText('2 saved revisions');
  expect(inputs[0].body.tools.map(item => item.name)).toContain('propose_design_change');

  await proposal(page).getByRole('button', {name:'Apply as revision'}).click();
  await expect(proposal(page)).toContainText('Applied as revision R3.');
  await expect(page.getByLabel('LOAD · A')).toHaveValue('0.6');
  await expect(page.locator('#subtitle')).toContainText('3 saved revisions');
  await page.getByRole('button', {name:/^⇄\s+Compare$/}).click();
  await expect(page.locator('#content').getByRole('table')).toContainText('requirements.iout_a');
  await expect(page.locator('#content').getByRole('table')).toContainText('0.6');

  await proposal(page).getByRole('button', {name:'Undo change'}).click();
  await expect(proposal(page)).toContainText('Previous requirements restored in revision R4.');
  await expect(page.getByLabel('LOAD · A')).toHaveValue('0.5');
  await page.reload();
  await expect(page.locator('#subtitle')).toContainText('4 saved revisions');
  await expect(page.getByLabel('LOAD · A')).toHaveValue('0.5');
});

test('proposals are dismissible and stale applied designs cannot be overwritten', async ({page}) => {
  await requestChange(page, 'Raise the output load to 0.6 A.');
  await proposal(page).getByRole('button', {name:'Dismiss'}).click();
  await expect(proposal(page)).toContainText('Dismissed.');
  await expect(proposal(page).getByRole('button', {name:'Apply as revision'})).toHaveCount(0);
  await expect(page.locator('#subtitle')).toContainText('2 saved revisions');
  await requestChange(page, 'Preview a 0.6 A load again.');
  const latest = proposal(page).last();
  await expect(latest.getByRole('button', {name:'Apply as revision'})).toBeVisible();
  await page.getByLabel('LOAD · A').fill('0.55');
  await latest.getByRole('button', {name:'Apply as revision'}).click();
  await expect(latest).toContainText('Apply or clear unsaved edits');
  await page.getByRole('button', {name:'Apply & evaluate'}).click();
  await latest.getByRole('button', {name:'Apply as revision'}).click();
  await expect(latest).toContainText('applied draft or latest revision changed');
  await expect(page.getByLabel('LOAD · A')).toHaveValue('0.55');
  await expect(page.locator('#subtitle')).toContainText('2 saved revisions');
});

test('mode commands, component comparisons and blocked proposals work at phone width', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button', {name:'Inspect TPS62160'}).click();
  await expect(assistant(page).getByRole('button', {name:'Explain component'})).toBeVisible();
  await assistant(page).getByRole('button', {name:'Compare components'}).click();
  const table = assistant(page).getByRole('table', {name:/Component comparison/});
  await expect(table).toContainText('TPS62160');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await modeGroup(page).getByRole('button', {name:'Validate', exact:true}).click();
  await expect(modeGroup(page).getByRole('button', {name:'Validate', exact:true})).toHaveAttribute('aria-pressed','true');
  await assistant(page).getByRole('button', {name:'Check constraints'}).click();
  await expect(assistant(page).locator('.flux-answer').last()).toContainText('Design review');
  expect(inputs.at(-1).workflow).toBe('review');
  expect(inputs.at(-1).body.tools.map(item => item.name)).not.toContain('propose_design_change');

  await requestChange(page, 'Raise the output load to 4 A.');
  await expect(proposal(page)).toContainText('No catalog candidate passed. Apply is unavailable.');
  await expect(proposal(page).getByRole('button', {name:'Apply as revision'})).toHaveCount(0);
  await expect(proposal(page)).toContainText('Simulation and hardware validation are unavailable.');
});

test('a malformed local workspace opens a recoverable sample without overwriting the original data', async ({page}) => {
  const corrupt = '{"active":"missing","projects":[]}';
  await page.evaluate(raw => localStorage.setItem('circuitflux-workspace-v1', raw), corrupt);
  await page.reload();
  await expect(page.getByRole('heading', {name:'Sensor power rail'})).toBeVisible();
  await expect(page.getByRole('status').filter({hasText:'Existing data was preserved'})).toBeVisible();
  await page.getByRole('button', {name:/Save revision/}).click();
  await expect(page.getByRole('status').filter({hasText:'could not save'})).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('circuitflux-workspace-v1'))).toBe(corrupt);
});

test('approval from a stale tab cannot overwrite a newer saved revision', async ({page, context}) => {
  await requestChange(page, 'Raise the output load to 0.6 A.');
  await expect(proposal(page).getByRole('button', {name:'Apply as revision'})).toBeVisible();
  const other = await context.newPage();
  try {
    await other.goto(origin);
    await other.getByLabel('LOAD · A').fill('0.55');
    await other.getByRole('button', {name:'Apply & evaluate'}).click();
    await expect(other.getByRole('status').filter({hasText:'Draft evaluated'})).toBeVisible();
    await other.getByRole('button', {name:/Save revision/}).click();
    await expect(page.locator('#subtitle')).toContainText('3 saved revisions');
    await proposal(page).getByRole('button', {name:'Apply as revision'}).click();
    await expect(proposal(page)).toContainText('applied draft or latest revision changed');
    await expect(page.getByLabel('LOAD · A')).toHaveValue('0.55');
    await expect(page.locator('#subtitle')).toContainText('3 saved revisions');
  } finally { await other.close(); }
});
