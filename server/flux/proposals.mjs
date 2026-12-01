import {createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {evaluate} from '../../dist/engine.mjs';
import {copyRequirements} from '../../dist/project-context.mjs';
import {object, projectIdPattern} from './context.mjs';
import {FluxError} from './errors.mjs';

const fields = Object.keys(copyRequirements({}));
export const patchSchema = Object.fromEntries(fields.map(key => [key, key === 'topology'
  ? {type:['string','null'], enum:['buck','boost',null]} : {type:['number','null']}]));
const titles = {topology:['Topology',''], vin_min_v:['Input minimum','V'], vin_max_v:['Input maximum','V'],
  vout_v:['Output voltage','V'], iout_a:['Load current','A'], ripple_v:['Ripple limit','V'], efficiency:['Assumed efficiency','%']};
const invalid = message => new FluxError('invalid_proposal', message, 422);
const conflict = () => new FluxError('stale_proposal', 'The applied draft or latest revision changed. Generate a new proposal for the current design.', 409);

function checkedReport(requirements, catalog) {
  if (!object(requirements)) throw invalid('The applied requirements are missing.');
  try {
    const result = evaluate(copyRequirements(requirements), catalog);
    if (!Number.isFinite(result.estimated_converter_loss_w)) throw Error();
    return result;
  } catch {
    throw invalid('These requirements are invalid. Check topology, voltage range, load, ripple and efficiency.');
  }
}

export function readProposalBase(input, requirements, catalog) {
  if (!object(input) || typeof input.version !== 'string' || input.version.length > 40
      || !/^\d{4}-\d{2}-\d{2}T/.test(input.version) || !Number.isFinite(Date.parse(input.version))
      || !Number.isSafeInteger(input.headNumber) || input.headNumber < 0 || input.headNumber >= Number.MAX_SAFE_INTEGER
      || (input.headNumber === 0 ? input.headId !== null
        : typeof input.headId !== 'string' || !projectIdPattern.test(input.headId))) {
    throw invalid('The project revision context is incomplete.');
  }
  return {version:input.version, headId:input.headId, headNumber:input.headNumber,
    requirements:checkedReport(requirements, catalog).requirements};
}

function candidate(report) {
  return report.shortlist[0]?.mpn || 'No eligible candidate';
}

export function createProposalService(catalog, {secret = randomBytes(32), now = Date.now} = {}) {
  const sign = value => createHmac('sha256', secret).update(value).digest();
  function mint(data) {
    const value = Buffer.from(JSON.stringify(data)).toString('base64url');
    return value + '.' + sign(value).toString('base64url');
  }
  function open(ticket, action, projectId) {
    if (typeof ticket !== 'string' || ticket.length > 4096 || !/^[\w-]+\.[\w-]+$/.test(ticket)) {
      throw invalid('The proposal approval token is invalid.');
    }
    const [value, signature] = ticket.split('.');
    const supplied = Buffer.from(signature, 'base64url'), expected = sign(value);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw invalid('The proposal approval token is invalid or the server was restarted.');
    }
    const payload = JSON.parse(Buffer.from(value, 'base64url').toString());
    if (payload.projectId !== projectId) throw new FluxError('project_scope', 'This change belongs to a different project.', 403);
    if (payload.action !== action) throw invalid('This approval token cannot perform that action.');
    if (payload.expires <= now()) throw new FluxError('proposal_expired', 'This approval expired. Generate a new proposal.', 409);
    return payload;
  }

  return {
    preview(context, patch) {
      const {draft, project, proposalBase} = context;
      if (!proposalBase || draft.mode !== 'applied') throw invalid('Apply or clear unsaved edits before proposing changes.');
      if (!object(patch) || Object.keys(patch).some(key => !fields.includes(key))) throw invalid('Only design requirements can be changed.');
      const next = {...proposalBase.requirements};
      for (const key of fields) if (patch[key] != null) next[key] = patch[key];
      const before = draft.report, after = checkedReport(next, catalog);
      const changes = fields.filter(key => next[key] !== before.requirements[key]).map(key => {
        const [label, unit] = titles[key], scale = key === 'efficiency' ? 100 : 1;
        return {label, unit, before:scale === 1 ? before.requirements[key] : before.requirements[key] * scale,
          after:scale === 1 ? next[key] : next[key] * scale};
      });
      if (!changes.length) throw invalid('The proposed values match the applied design.');
      const id = randomUUID(), expires = now() + 30 * 60 * 1000;
      const allowed = after.shortlist.length > 0;
      const ticket = allowed ? mint({action:'apply', projectId:project.id, base:proposalBase, next,
        revisionId:id, expires}) : null;
      return {id, ticket, projectId:project.id, baseRevision:proposalBase.headNumber, expires,
        allowed, changes, metrics:[
          {label:'Output power', unit:'W', before:before.output_power_w, after:after.output_power_w},
          {label:'Estimated loss', unit:'W', before:before.estimated_converter_loss_w, after:after.estimated_converter_loss_w},
          {label:'Top screened candidate', unit:'', before:candidate(before), after:candidate(after)},
        ],
        rejected:after.rejected.map(({mpn,reasons}) => ({mpn,reasons})),
        qualifications:after.shortlist[0]?.reasons ?? [],
        limitation:'Preliminary steady-state screening. Simulation and hardware validation are unavailable.'};
    },
    approve(projectId, action, input) {
      if (!object(input) || input.confirmed !== true || !object(input.current)) throw invalid('Explicit approval and the current project revision are required.');
      const payload = open(input.ticket, action, projectId);
      const current = readProposalBase(input.current, input.current.requirements, catalog);
      if (JSON.stringify(current) !== JSON.stringify(payload.base)) throw conflict();
      const report = checkedReport(payload.next, catalog);
      if (action === 'apply' && !report.shortlist.length) throw invalid('No catalog regulator passes preliminary screening for this change.');
      const created = new Date(now()).toISOString();
      const revision = {id:payload.revisionId, number:current.headNumber + 1, report, created,
        fluxAction:action, fluxParentId:current.headId};
      const nextBase = {version:created, headId:revision.id, headNumber:revision.number, requirements:report.requirements};
      const undoTicket = action === 'apply' ? mint({action:'undo', projectId, base:nextBase, next:current.requirements,
        revisionId:randomUUID(), expires:now() + 24 * 60 * 60 * 1000}) : null;
      return {projectId, revision, undoTicket};
    },
  };
}
