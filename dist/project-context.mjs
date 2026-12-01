import {evaluate} from './engine.mjs';

/** @typedef {{topology: 'buck'|'boost', vin_min_v: number, vin_max_v: number, vout_v: number, iout_a: number, ripple_v: number, efficiency: number}} Requirements */
/** @typedef {'ask'|'design'|'review'|'compare'} Workflow */
/** @typedef {{id: string, number: number, report: {requirements: Requirements}}} SavedRevision */
/** @typedef {{id: string, name: string, updated: string, req: Requirements, revisions: SavedRevision[]}} Project */
/** @typedef {{id: string, projectId: string, number: number, requirements: Requirements}} RevisionContext */
/** @typedef {{projectId: string, mpn: string}} ComponentRef */
/** @typedef {{requirements: Requirements, mode: 'applied'|'unsaved'|'invalid_edits'}} DraftContext */
/** @typedef {{project: {id: string, name: string}, draft: DraftContext, savedRevisionCount: number, revisions: RevisionContext[], comparison: {baselineId: string, targetId: string}|null, component: ComponentRef|null}} ProjectContext */

/** @param {Requirements} req @returns {Requirements} */
export function copyRequirements(req) {
  return {
    topology: req.topology, vin_min_v: req.vin_min_v, vin_max_v: req.vin_max_v,
    vout_v: req.vout_v, iout_a: req.iout_a, ripple_v: req.ripple_v, efficiency: req.efficiency,
  };
}

/** @param {FormData} values @returns {Requirements} */
export function readRequirementsForm(values) {
  const number = key => {
    const value = values.get(key);
    return typeof value === 'string' && value.trim() ? Number(value) : NaN;
  };
  const topology = values.get('topology');
  return {topology: /** @type {Requirements['topology']} */ (topology),
    vin_min_v: number('vin_min_v'), vin_max_v: number('vin_max_v'), vout_v: number('vout_v'),
    iout_a: number('iout_a'), ripple_v: number('ripple_v'), efficiency: number('efficiency')};
}

/** @param {Project} project */
export function projectRevisionBase(project) {
  const head = project.revisions.at(-1);
  return {version:project.updated, headId:head?.id ?? null, headNumber:head?.number ?? 0,
    requirements:copyRequirements(project.req)};
}

/** @param {Project} project @param {string} id @returns {RevisionContext|null} */
export function getRevisionContext(project, id) {
  const revision = project.revisions.find(entry => entry.id === id);
  return revision ? {id, projectId: project.id, number: revision.number, requirements: copyRequirements(revision.report.requirements)} : null;
}

/**
 * Capture only the active project. Local workspace state controls what can be
 * read, and the transport includes only referenced revision requirements.
 * @param {{active: string, projects: Project[]}} workspace
 * @param {{projectId: string, working: Requirements|null, baselineId: string, targetId: string, component: ComponentRef|null, workflow: Workflow}} options
 * @param {Parameters<typeof evaluate>[1]} catalog
 * @returns {ProjectContext}
 */
export function getActiveProjectContext(workspace, options, catalog) {
  if (workspace.active !== options.projectId) throw new Error('FLUX can only read the active project.');
  const project = workspace.projects.find(entry => entry.id === options.projectId);
  if (!project) throw new Error('The active project is unavailable.');
  const applied = copyRequirements(project.req);
  /** @type {DraftContext} */
  const draft = {requirements: applied, mode: 'applied'};
  if (options.working && JSON.stringify(options.working) !== JSON.stringify(applied)) {
    try {
      const report = evaluate(options.working, catalog);
      if (!Number.isFinite(report.estimated_converter_loss_w)) throw new Error();
      draft.requirements = copyRequirements(options.working);
      draft.mode = 'unsaved';
    } catch {
      draft.mode = 'invalid_edits';
    }
  }
  const from = ['review','design'].includes(options.workflow) ? null : getRevisionContext(project, options.baselineId);
  const to = from && options.targetId !== 'draft' ? getRevisionContext(project, options.targetId) : null;
  /** @type {RevisionContext[]} */
  const revisions = [];
  let comparison = null;
  if (from && (to || options.targetId === 'draft')) {
    comparison = {baselineId: from.id, targetId: to?.id || 'draft'};
    revisions.push(from);
    if (to && to.id !== from.id) revisions.push(to);
  }
  return {
    project: {id: project.id, name: project.name}, draft, savedRevisionCount: project.revisions.length,
    revisions,
    ...(options.workflow === 'design' && {base:projectRevisionBase(project)}),
    comparison, component: options.component?.projectId === project.id ? {...options.component} : null,
  };
}
