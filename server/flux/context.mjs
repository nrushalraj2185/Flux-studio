import {evaluate, diff, comparable} from '../../dist/engine.mjs';
import {copyRequirements} from '../../dist/project-context.mjs';
import {FluxError} from './errors.mjs';

export const projectIdPattern = /^[A-Za-z0-9_-]{1,80}$/;
const invalid = message => new FluxError('invalid_context', message, 422);
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const owns = (id, ref) => {
  if (ref !== id) throw new FluxError('project_scope', 'The requested context belongs to a different project.', 403);
};

/** @typedef {import('../../dist/project-context.mjs').ProjectContext} ProjectContext */
/** @typedef {import('../../dist/project-context.mjs').Workflow} Workflow */
/** @typedef {ReturnType<typeof evaluate>} EngineeringReport */
/** @typedef {{id: string, label: string, report: EngineeringReport}} DesignContext */

function reportFor(input, catalog) {
  if (!object(input)) throw invalid('Complete the project requirements before asking FLUX.');
  try {
    const report = evaluate(copyRequirements(input), catalog);
    if (!Number.isFinite(report.estimated_converter_loss_w)) throw new Error();
    return report;
  } catch {
    throw invalid('The selected design has invalid sizing inputs.');
  }
}

/** @param {EngineeringReport} report @param {string} mpn */
export function getComponentContext(report, mpn) {
  const candidate = report.shortlist.find(row => row.mpn === mpn);
  if (candidate) return {mpn, status: 'shortlisted', candidate};
  const rejected = report.rejected.find(row => row.mpn === mpn);
  return rejected ? {mpn, status: 'rejected', candidate: rejected} : {mpn, status: 'unavailable', candidate: null};
}

/** @param {DesignContext} baseline @param {DesignContext} target */
export function getComparisonContext(baseline, target) {
  const changes = diff(comparable(baseline.report), comparable(target.report));
  return {baseline, target, changes};
}

/**
 * Resolve an untrusted, project-scoped browser snapshot. Reports and component
 * results come from the server engine, never from browser-supplied files.
 * @param {unknown} raw
 * @param {string} projectId
 * @param {Workflow} workflow
 * @param {Parameters<typeof evaluate>[1]} catalog
 */
export function resolveProjectContext(raw, projectId, workflow, catalog) {
  if (!object(raw)) throw invalid('Select an active project before asking FLUX.');
  const input = /** @type {ProjectContext} */ (raw);
  if (!object(input.project)) throw invalid('The active project is missing.');
  owns(projectId, input.project.id);
  if (typeof input.project.name !== 'string' || !input.project.name.trim() || input.project.name.length > 70) {
    throw invalid('The active project has an invalid name.');
  }
  if (!object(input.draft) || !['applied', 'unsaved', 'invalid_edits'].includes(input.draft.mode)) {
    throw invalid('The active draft is missing.');
  }
  const project = {id: projectId, name: input.project.name.trim()};
  const draft = {id: 'draft', mode: input.draft.mode,
    label: input.draft.mode === 'unsaved' ? 'Unsaved draft' : 'Applied draft',
    report: reportFor(input.draft.requirements, catalog)};
  if (!Array.isArray(input.revisions) || input.revisions.length > 2 || !Number.isSafeInteger(input.savedRevisionCount)
      || input.savedRevisionCount < input.revisions.length) throw invalid('The saved revision context is invalid.');
  const scope = input.comparison;
  if (scope !== null && (!object(scope) || ['review', 'design'].includes(workflow) || scope.baselineId === 'draft'
      || typeof scope.baselineId !== 'string' || typeof scope.targetId !== 'string')) {
    throw invalid('Select a saved baseline and a valid comparison target.');
  }
  const expectedIds = new Set(scope ? [scope.baselineId, scope.targetId].filter(id => id !== 'draft') : []);
  const revisions = new Map(), numbers = new Set();
  for (const ref of input.revisions) {
    if (!object(ref)) throw invalid('The saved revision context is invalid.');
    owns(projectId, ref.projectId);
    if (typeof ref.id !== 'string' || !projectIdPattern.test(ref.id) || !expectedIds.has(ref.id)
        || revisions.has(ref.id) || numbers.has(ref.number) || !Number.isSafeInteger(ref.number)
        || ref.number < 1 || ref.number > input.savedRevisionCount) {
      throw invalid('Only the selected revisions can be used for comparison.');
    }
    numbers.add(ref.number);
    revisions.set(ref.id, {id: ref.id, label: 'Revision ' + ref.number, report: reportFor(ref.requirements, catalog)});
  }
  if (revisions.size !== expectedIds.size) throw invalid('A selected revision is unavailable in this project.');
  const comparison = scope
    ? getComparisonContext(revisions.get(scope.baselineId), scope.targetId === 'draft' ? draft : revisions.get(scope.targetId))
    : null;
  let component = null;
  if (input.component !== null) {
    if (!object(input.component) || typeof input.component.mpn !== 'string' || !/^[\w.-]{1,60}$/.test(input.component.mpn)) {
      throw invalid('The selected workspace component is invalid.');
    }
    owns(projectId, input.component.projectId);
    component = getComponentContext(draft.report, input.component.mpn);
  }
  const regulator = draft.report.shortlist[0]?.mpn ?? null;
  return {project, draft, savedRevisionCount: input.savedRevisionCount, comparison, component, regulator};
}
