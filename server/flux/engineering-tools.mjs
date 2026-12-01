import {getComponentContext} from './context.mjs';
import {unitForField} from './evidence.mjs';
import {FluxError} from './errors.mjs';
import {patchSchema} from './proposals.mjs';

const unavailableSimulation = Object.freeze({status: 'unavailable', reason: 'Studio has no simulation engine.'});
const sizingLimit = 'Preliminary full-load, steady-state estimate. Simulation and hardware validation are unavailable.';
const number = value => String(Number(value.toPrecision(6)));
const quantity = (value, unit) => ({value, unit});
const success = (data, kind, text, source) => ({data, evidence: {kind, text, ...(source && {source})}});
const failure = (code, message, details = {}) => ({error: {code, message, ...details}});
const summary = ({id, label}) => ({id, label});
const sizingFields = {
  inductor: {inductor_nominal_uh:'µH', inductor_peak_normal_a:'A', inductor_rms_normal_a:'A',
    inductor_ripple_pp_bound_a:'A', peak_current_headroom_fraction:'ratio'},
  capacitor: {cout_effective_min_uf:'µF', cout_nominal_uf_assuming_50pct_retention:'µF', cout_esr_max_ohm:'Ω'},
};

function datasheet(part) {
  if (!part || typeof part.source_location !== 'string' || !part.source_location.trim() ||
      typeof part.qualification !== 'string' || !part.qualification.trim()) return null;
  // Trusted records are shipped with the server. Model input never supplies URLs.
  const expected = 'https://www.ti.com/lit/ds/symlink/' + part.mpn.toLowerCase() + '.pdf';
  return part.source === expected ? {url: part.source, label: `${part.mpn} datasheet · ${part.source_location}`} : null;
}

function specifications(part) {
  return {
    vin: {min: part.vin_v[0], max: part.vin_v[1], unit: 'V'},
    vout: {min: part.vout_v[0] || null, max: part.vout_v[1], unit: 'V',
      ...(part.vout_v[0] === 0 && {condition: 'VOUT must exceed VIN'})},
    continuous_output_limit: quantity(part.output_max_a, 'A'),
    peak_switch_limit_used: quantity(part.peak_limit_a, 'A'),
    max_duty_used: quantity(part.max_duty, 'ratio'),
    switching_frequency_used: quantity(part.frequency_hz, 'Hz'),
    feedback_reference: quantity(part.reference_v, 'V'),
  };
}

const design = {type: 'string', enum: ['draft', 'baseline', 'target']};
const optionalMpn = {type: ['string', 'null']};
const designArgs = {design};
const sizingArgs = {...designArgs, mpn: optionalMpn};

function define(name, description, properties, activity, run) {
  return {
    schema: {type: 'function', name, description, strict: true,
      parameters: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false}},
    activity, run,
  };
}

// Absolute resistor values require an unambiguous lower-leg value in the
// current question, not a value supplied by the model or recalled memory.
function requestedBottomOhms(question = '') {
  const lower = String.raw`(?:\br[_ -]?bottom\b|\b(?:bottom|lower)[ -](?:resistor|leg)\b)`;
  const resistance = String.raw`(?<![\w.,+\-])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)\s*([kKmM]?)\s*(?:Ω|ohms?)(?![\w])`;
  const patterns = [
    new RegExp(lower + String.raw`\s*(?:=|:|of\b|is\b|to\b)?\s*` + resistance, 'gi'),
    new RegExp(resistance + String.raw`\s+(?:as|for)\s+(?:the\s+)?` + lower, 'gi'),
  ];
  const values = new Set(patterns.flatMap(pattern => Array.from(question.matchAll(pattern), ([, value, prefix]) =>
    Number(value.replaceAll(',', '')) * ({k:1e3, K:1e3, M:1e6, m:1e-3}[prefix] ?? 1))));
  return values.size === 1 ? [...values][0] : null;
}

/**
 * Construct a per-turn registry over the authorized snapshot and shipped catalog.
 * The model can select roles within that snapshot, but cannot supply project or revision IDs.
 */
export function engineeringTools(context, catalog, proposals) {
  const parts = catalog.filter(datasheet);
  const findPart = mpn => parts.find(part => part.mpn.toLowerCase() === mpn.trim().toLowerCase());

  function forDesign(args, use) {
    const selected = args.design === 'draft' ? context.draft : context.comparison?.[args.design];
    if (!selected) return failure('design_unavailable', 'The selected revision is unavailable. Choose a baseline and target in Compare.');
    const rows = [...selected.report.shortlist, ...selected.report.rejected];
    if (rows.some(row => !findPart(row.mpn))) {
      return failure('source_unavailable', 'The design contains a regulator without a trusted manufacturer datasheet record.');
    }
    return use(selected);
  }

  function forCandidate(args, use) {
    return forDesign(args, selected => {
      const requested = args.mpn ?? (args.design === 'draft' ? context.component?.mpn : null)
        ?? selected.report.shortlist[0]?.mpn;
      if (!requested) return failure('no_candidate', 'No regulator passed screening for these requirements.');
      const part = findPart(requested);
      if (!part) return failure('specifications_unavailable', 'No trusted manufacturer datasheet record was found for this part.');
      const match = getComponentContext(selected.report, part.mpn);
      if (match.status !== 'shortlisted') return failure('candidate_unavailable',
        match.status === 'rejected' ? `${part.mpn} was rejected: ${match.candidate.reasons.join(' ')}`
          : `${part.mpn} was not evaluated for this topology.`,
        {mpn: part.mpn, reasons: match.candidate?.reasons ?? [], source: datasheet(part)});
      return use(selected, match.candidate, datasheet(part));
    });
  }

  const entries = [
    define('get_project_context', 'Read current project requirements, inspected component, and comparison selection.', {},
      'Reading project requirements', () => {
        const {project, draft, regulator, component, savedRevisionCount, comparison} = context;
        const req = draft.report.requirements;
        return success({project, draft: {...summary(draft), mode: draft.mode, requirements: req},
          recommended_regulator: regulator, inspected_component: component && {mpn:component.mpn, status:component.status},
          saved_revision_count: savedRevisionCount, comparison: comparison && {
            baseline: summary(comparison.baseline), target: summary(comparison.target)}, simulation: unavailableSimulation},
        'Project requirements', `${project.name} · ${draft.label}: ${req.topology}, VIN ${req.vin_min_v}–${req.vin_max_v} V, VOUT ${req.vout_v} V, ${req.iout_a} A load, ${req.ripple_v} V ripple, ${number(req.efficiency * 100)}% assumed efficiency.`);
      }),
    define('search_components', 'Search the local manufacturer-datasheet catalog by optional MPN substring and topology. No live distributor search.',
      {query: {type: ['string', 'null']}, topology: {type: ['string', 'null'], enum: ['buck', 'boost', null]}, limit: {type: 'integer'}},
      'Searching the manufacturer catalog', ({query, topology, limit}) => {
        const needle = query?.trim().toLowerCase();
        const matches = parts.filter(part => (!needle || part.mpn.toLowerCase().includes(needle)) && (!topology || part.topology === topology));
        const results = matches.slice(0, limit).map(part => ({mpn: part.mpn, topology:part.topology, source:datasheet(part)}));
        return success({results, total:matches.length, coverage: 'Local curated TI datasheet catalog'}, 'Catalog search',
          results.length ? `Manufacturer catalog matches: ${results.map(part => part.mpn).join(', ')}.`
            : 'No matching parts are available in the local manufacturer catalog.');
      }),
    define('get_component_specifications', 'Read manufacturer-sourced specifications and operating conditions for an exact MPN. Unqualified fields remain null.',
      {mpn: {type: 'string'}}, 'Checking manufacturer datasheet specifications', ({mpn}) => {
        const part = findPart(mpn);
        if (!part) return failure('specifications_unavailable', 'No trusted manufacturer datasheet record was found for this part.');
        const specs = specifications(part);
        const source = datasheet(part);
        const vout = specs.vout.min === null ? `above VIN, up to ${specs.vout.max} V` : `${specs.vout.min}–${specs.vout.max} V`;
        const outputLimit = part.output_max_a === null ? 'Continuous output rating is not specified in the catalog.' : `Continuous output rating: ${part.output_max_a} A.`;
        const dutyLimit = part.max_duty === null ? 'Maximum duty is unqualified.' : `Maximum duty used: ${number(part.max_duty * 100)}%.`;
        return success({mpn:part.mpn, topology:part.topology, specifications:specs, qualifications:part.qualification, source},
          'Manufacturer specifications', `${part.mpn}: VIN ${specs.vin.min}–${specs.vin.max} V, VOUT ${vout}, feedback reference ${part.reference_v} V, peak switch limit used ${part.peak_limit_a} A. ${outputLimit} ${dutyLimit} ${part.qualification}`, source);
      }),
    define('rank_components', 'Rank screened candidates for the draft or selected comparison side by estimated peak-current headroom.',
      designArgs, 'Ranking screened regulator candidates', args => forDesign(args, selected => {
        const {shortlist, rejected} = selected.report;
        const ranked = shortlist.map((row, index) => ({rank:index + 1, mpn:row.mpn,
          peak_current_headroom:quantity(row.sizing.peak_current_headroom_fraction, 'ratio'), qualifications:row.reasons}));
        return {...success({design:summary(selected), ranking_basis:'Estimated peak-current headroom', ranked,
          rejected:rejected.map(row => ({mpn:row.mpn, reasons:row.reasons}))}, 'Component ranking',
        ranked.length ? `${selected.label}: ${ranked.map(row => `${row.rank}. ${row.mpn} (${number(row.peak_current_headroom.value * 100)}% headroom)`).join(', ')}.`
          : `${selected.label}: no catalog regulator passed screening.`),
          table:componentTable(selected)};
      })),
    define('calculate_inductor', 'Calculate nominal inductance, ripple bound, peak and RMS current for a shortlisted MPN. Use null MPN for the inspected or top-ranked part.',
      sizingArgs, 'Calculating inductance and inductor currents', args => forCandidate(args, (selected, row, source) => {
        const s = row.sizing;
        return success(sizingResult(selected, row, sizingFields.inductor, source), 'Inductor sizing',
          `${selected.label} · ${row.mpn}: ${number(s.inductor_nominal_uh)} µH nominal, ${number(s.inductor_ripple_pp_bound_a)} A peak-to-peak ripple bound, ${number(s.inductor_peak_normal_a)} A peak and ${number(s.inductor_rms_normal_a)} A RMS. ${sizingLimit}`, source);
      })),
    define('calculate_capacitor', 'Calculate output capacitance and ESR limits for a shortlisted MPN. Use null MPN for the inspected or top-ranked part.',
      sizingArgs, 'Calculating output capacitance and ESR', args => forCandidate(args, (selected, row, source) => {
        const s = row.sizing;
        return success(sizingResult(selected, row, sizingFields.capacitor, source), 'Output capacitor sizing',
          `${selected.label} · ${row.mpn}: ${number(s.cout_effective_min_uf)} µF minimum effective, ${number(s.cout_nominal_uf_assuming_50pct_retention)} µF nominal with the modeled retention, and ${number(s.cout_esr_max_ohm)} Ω estimated ESR ceiling. ${sizingLimit}`, source);
      })),
    define('calculate_feedback_resistors', 'Compute Rtop/Rbottom from datasheet VREF and requested VOUT. Optionally supply a positive Rbottom in ohms to compute ideal Rtop. Use null for ratio only.',
      {...sizingArgs, bottom_ohm:{type:['number','null']}}, 'Calculating feedback resistor values',
      args => forCandidate(args, (selected, row, source) => {
        if (args.bottom_ohm !== null && args.bottom_ohm !== requestedBottomOhms(context.question)) {
          return failure('resistance_unconfirmed', 'Specify one lower feedback resistance with units, or request the divider ratio only.');
        }
        const ratio = row.sizing.feedback_rtop_over_rbottom;
        const top = args.bottom_ohm === null ? null : ratio * args.bottom_ohm;
        if (!(ratio > 0) || top !== null && (!Number.isFinite(top) || top <= 0)) {
          return failure('feedback_unavailable', 'These inputs do not give a finite positive resistor divider.');
        }
        const disclaimer = 'Ideal divider values. Check datasheet resistance limits, tolerances and bias current.';
        const values = top === null ? 'Supply Rbottom in ohms for absolute resistor values.'
          : `With Rbottom = ${number(args.bottom_ohm)} Ω, ideal Rtop = ${number(top)} Ω.`;
        return success({design:summary(selected), mpn:row.mpn,
          ratio:quantity(ratio, 'ratio'), bottom:quantity(args.bottom_ohm,'Ω'), top:quantity(top,'Ω'),
          method:'VOUT / VREF − 1', limitation:disclaimer, source}, 'Feedback divider',
        `${selected.label} · ${row.mpn}: Rtop/Rbottom = ${number(ratio)}. ${values} ${disclaimer}`, source);
      })),
    define('validate_design', 'Run the deterministic preliminary design screen. Reports rejected constraints, qualifications, and unavailable validation.',
      designArgs, 'Validating design constraints', args => forDesign(args, selected => {
        const {shortlist, rejected} = selected.report;
        const checked = [...shortlist.map(row => ({mpn:row.mpn, status:'preliminary', qualifications:row.reasons})),
          ...rejected.map(row => ({mpn:row.mpn, status:'rejected', reasons:row.reasons}))];
        const rejectedText = rejected.map(row => `${row.mpn}: ${row.reasons.join(' ')}`).join(' ');
        return {...success({design:summary(selected), status:shortlist.length ? 'preliminary' : 'no_candidate',
          checked, simulation:unavailableSimulation, limitation:sizingLimit}, 'Design validation',
        `${selected.label}: ${shortlist.length} candidate(s) passed preliminary screening. ${rejectedText} ${sizingLimit}`.replace(/  +/g, ' ')), table:componentTable(selected)};
      })),
    define('compare_revisions', 'Compare the pinned baseline and target using the same current engine and catalog.', {},
      'Comparing the selected revisions', () => {
        if (!context.comparison) return failure('comparison_unavailable', 'Select a saved baseline and target in Compare.');
        const {baseline, target, changes} = context.comparison;
        const items = changes.map(change => ({...change, unit:unitForField(change.field) ?? null,
          before:change.before ?? null, after:change.after ?? null}));
        return success({baseline:summary(baseline), target:summary(target), basis:'Recomputed with current catalog',
          change_count:items.length, changes:items},
        'Revision comparison tool', `${baseline.label} → ${target.label}: ${items.length} changed fields after recalculation with the same current engine and catalog.`);
      }),
    define('generate_design_report', 'Generate a structured, downloadable JSON engineering report for the chosen project design. Does not save a revision.',
      designArgs, 'Generating the engineering design report', args => forDesign(args, selected => {
        const {requirements, ...report} = selected.report;
        const artifact = {project:context.project, design:summary(selected), requirements, ...report,
          simulation:unavailableSimulation, limitation:sizingLimit};
        return {...success({design:summary(selected), requirements, output_power:quantity(report.output_power_w, 'W'),
          shortlist:report.shortlist.map(row => row.mpn), rejected:report.rejected.map(row => ({mpn:row.mpn, reasons:row.reasons})),
          simulation:unavailableSimulation}, 'Generated design report',
        `${selected.label}: report generated for ${number(report.output_power_w)} W output with ${report.shortlist.length} shortlisted regulator(s). Simulation is unavailable.`),
        artifact: {filename:'flux-design-report.json', report:artifact}};
      })),
  ];
  if (context.workflow === 'design' && proposals) {
    entries.push(define('propose_design_change',
      'Preview explicit requested changes to project requirements. Use null for unchanged fields. Voltages and ripple are V, current is A, efficiency is a 0–1 fraction. This tool cannot apply or save a change.',
      patchSchema, 'Checking the proposed design change', patch => {
        const proposal = proposals.preview(context, patch);
        const {ticket, id, projectId, expires, ...data} = proposal;
        return {...success(data, 'Design change preview', proposal.allowed
          ? 'The proposed requirements pass preliminary screening and are ready for your review.'
          : 'No catalog regulator passes preliminary screening for the proposed requirements. Apply is unavailable.'),
          proposal};
      }));
  }
  return new Map(entries.map(entry => [entry.schema.name, entry]));
}

function componentTable({label, report}) {
  return {title:'Component comparison · ' + label,
    columns:['Part','Screen','Peak margin','Peak current'],
    rows:[
      ...report.shortlist.map(({mpn, sizing}) => [mpn, 'Preliminary',
        number(sizing.peak_current_headroom_fraction * 100) + '%', number(sizing.inductor_peak_normal_a) + ' A']),
      ...report.rejected.map(({mpn}) => [mpn, 'Rejected', '—', '—']),
    ]};
}

function sizingResult(selected, row, fields, source) {
  const values = Object.fromEntries(Object.entries(fields).map(([key, unit]) => [key, quantity(row.sizing[key], unit)]));
  return {design:summary(selected), mpn:row.mpn, values, assumptions:selected.report.assumptions,
    operating_point: row.operating_point, source, limitation:sizingLimit};
}

/** Validate the same shape advertised to OpenAI plus bounds on numbers and text. */
export function runEngineeringTool(entry, raw) {
  if (!entry) return failure('unknown_tool', 'This engineering tool is unavailable.');
  if (typeof raw !== 'string' || raw.length > 2048) return failure('invalid_arguments', 'Tool arguments are missing or too large.');
  let args;
  try { args = JSON.parse(raw); }
  catch { return failure('invalid_arguments', 'Tool arguments must be valid JSON.'); }
  const {properties, required} = entry.schema.parameters;
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== required.length
      || required.some(key => !Object.hasOwn(args, key) || !validValue(key, args[key], properties[key]))) {
    return failure('invalid_arguments', 'Tool arguments do not match the declared types, units or bounds.');
  }
  try { return entry.run(args); }
  catch (error) {
    if (error instanceof FluxError) return failure(error.code, error.message);
    return failure('execution_failed', 'The engineering tool could not complete this calculation.'); }
}

function validValue(key, value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false;
  const types = [schema.type].flat();
  if (value === null) return types.includes('null');
  if (types.includes('string') && typeof value === 'string') {
    return key === 'mpn' ? /^[\w.-]{1,60}$/.test(value) : value.length <= 80;
  }
  if (types.includes('integer')) return Number.isInteger(value) && value >= 1 && value <= 10;
  return types.includes('number') && Number.isFinite(value) && value > 0;
}
