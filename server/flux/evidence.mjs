const format = value => typeof value === 'number' ? String(Number(value.toPrecision(6)))
  : Array.isArray(value) ? value.join(' ') || 'none' : value ?? 'not present';
const percent = fraction => format(fraction * 100) + '%';
const units = {
  vin_min_v: 'V', vin_max_v: 'V', vout_v: 'V', iout_a: 'A', ripple_v: 'V',
  efficiency: 'ratio', max_duty_estimate: 'ratio', peak_current_headroom_fraction: 'ratio', feedback_rtop_over_rbottom: 'ratio',
  output_power_w: 'W', estimated_converter_loss_w: 'W', max_estimated_input_a: 'A',
  max_average_inductor_a: 'A', peak_limit_a: 'A', frequency_used_hz: 'Hz',
  inductor_nominal_uh: 'µH', inductor_peak_normal_a: 'A', inductor_rms_normal_a: 'A',
  inductor_ripple_pp_bound_a: 'A', cout_effective_min_uf: 'µF',
  cout_nominal_uf_assuming_50pct_retention: 'µF', cout_esr_max_ohm: 'Ω',
};
export const unitForField = field => units[field.split('.').at(-1)];
const labels = {
  review: 'Design review', comparison: 'Revision comparison',
  clarification: 'Clarification', limited: 'Evidence limits',
};

export function evidenceFor({project, draft, comparison, component, regulator, savedRevisionCount, workflow}, catalog) {
  const cards = [];
  const add = (kind, text, source) => cards.push({id: 'e' + (cards.length + 1), kind, text, ...(source && {source})});
  const r = draft.report;
  const {topology, vin_min_v, vin_max_v, vout_v, iout_a, ripple_v, efficiency} = r.requirements;
  if (workflow !== 'compare') {
    add('Project input', `${project.name} · ${draft.label} specifies ${topology}, VIN ${format(vin_min_v)}–${format(vin_max_v)} V, VOUT ${format(vout_v)} V, load ${format(iout_a)} A and a ${format(ripple_v)} V ripple limit.`);
    if (draft.mode === 'invalid_edits') add('Draft scope', 'The current form contains invalid or incomplete edits. FLUX is using the last applied requirements.');
    if (draft.mode === 'unsaved') add('Draft scope', 'This preview uses valid unsaved edits from the Design form. The applied project and saved revisions are unchanged.');
    const assumptions = r.assumptions;
    add('Assumption', `Sizing uses ${percent(efficiency)} efficiency, ${percent(assumptions.inductor_retained_fraction)} retained inductance, ${percent(assumptions.capacitor_retained_fraction)} retained output capacitance and a ${percent(assumptions.minimum_peak_current_headroom_fraction)} peak-current margin. The ESR allocation is ${percent(assumptions.esr_ripple_budget_fraction)} of the output ripple budget.`);
    add('Power estimate', `At the specified output the load is ${format(r.output_power_w)} W. Estimated converter loss is ${format(r.estimated_converter_loss_w)} W at the assumed efficiency.`);
    add('Screening result', r.shortlist.length
      ? `The draft's preliminary shortlist, ranked by estimated peak-current headroom, is ${r.shortlist.map(row => row.mpn).join(', ')}.`
      : 'No regulator in the current catalog passed the draft’s preliminary screen.');
    add('Regulator context', regulator
      ? `${regulator} is the highest-ranked regulator shown for these inputs. The workspace does not record a separate final regulator choice.`
      : 'A regulator is unresolved for these inputs.');
    if (component) {
      const details = component.status === 'unavailable' ? 'has no screening result for these inputs.'
        : component.status === 'rejected' ? 'was rejected. ' + component.candidate.reasons.join(' ')
        : 'is on the preliminary shortlist.';
      add('Workspace selection', `${component.mpn}, the inspected component, ${details}`);
    } else {
      add('Workspace selection', 'No workspace component is selected. Use Inspect on a candidate to focus the review.');
    }
    for (const row of [...r.shortlist, ...r.rejected]) {
      const {mpn, reasons, sizing: s, operating_point: op} = row;
      const source = {url: row.source, label: `${mpn} datasheet · ${row.source_location}`};
      const part = catalog.find(item => item.mpn === mpn);
      const duty = part.max_duty === null ? 'The catalog has no qualified maximum duty value.' : `Catalog maximum duty used for screening is ${percent(part.max_duty)}.`;
      const output = part.vout_v[0] === 0 ? `VOUT above VIN, up to ${part.vout_v[1]} V` : `VOUT range ${part.vout_v.join('–')} V`;
      add('Datasheet catalog', `${mpn}: catalog VIN range ${part.vin_v.join('–')} V and ${output}. The current-limit value used for screening is ${format(part.peak_limit_a)} A. ${duty} ${row.qualification}`, source);
      if (op) add('Calculated estimate', `${mpn}: estimated maximum duty ${percent(op.max_duty_estimate)}, maximum average inductor current ${format(op.max_average_inductor_a)} A and maximum estimated input current ${format(op.max_estimated_input_a)} A.`);
      if (!s) {
        add('Rejected candidate', `${mpn} was rejected. ${reasons.join(' ')}`, source);
        continue;
      }
      add('Calculated estimate', `${mpn}: nominal L ${format(s.inductor_nominal_uh)} µH, estimated peak current ${format(s.inductor_peak_normal_a)} A, RMS current ${format(s.inductor_rms_normal_a)} A and ripple bound ${format(s.inductor_ripple_pp_bound_a)} A peak-to-peak. Estimated peak-current headroom is ${percent(s.peak_current_headroom_fraction)}.`);
      add('Calculated estimate', `${mpn}: COUT ${format(s.cout_nominal_uf_assuming_50pct_retention)} µF nominal with the stated retention assumption, ${format(s.cout_effective_min_uf)} µF minimum effective and ${format(s.cout_esr_max_ohm)} Ω estimated ESR ceiling. Feedback resistor ratio Rtop/Rbottom is ${format(s.feedback_rtop_over_rbottom)}.`);
      if (reasons.length) add('Screening qualification', `${mpn}: ${reasons.join(' ')}`, source);
    }
  }
  if (comparison) {
    const {baseline, target, changes} = comparison;
    const prefix = `${baseline.label} → ${target.label}`;
    add('Comparison scope', `${prefix}: ${changes.length} changed fields after recomputing both designs with the current catalog and sizing engine. Stored historical reports may differ.`);
    if (target.id === 'draft' && draft.mode === 'invalid_edits' && workflow === 'compare') {
      add('Draft scope', 'The form has invalid or incomplete edits. The comparison uses the last applied draft.');
    }
    if (target.id === 'draft' && draft.mode === 'unsaved' && workflow === 'compare') {
      add('Draft scope', 'The comparison includes valid unsaved edits from the Design form.');
    }
    const ordered = [...changes.filter(change => change.field.startsWith('requirements.')),
      ...changes.filter(change => !change.field.startsWith('requirements.'))];
    for (const {field, before, after, delta} of ordered.slice(0, 90)) {
      const unit = unitForField(field);
      const suffix = unit ? ' ' + unit : '';
      add('Calculated comparison', `${prefix}: ${field} changed from ${format(before)}${before === undefined ? '' : suffix} to ${format(after)}${after === undefined ? '' : suffix}${delta === null ? '' : ` (Δ ${format(delta)}${suffix})`}.`);
    }
  } else if (workflow !== 'review') {
    add('Comparison scope', 'A comparison baseline is missing. Save or select a revision, then choose a comparison target.');
  }
  add('Project scope', `${project.name} (project ID ${project.id}) has ${savedRevisionCount} saved ${savedRevisionCount === 1 ? 'revision' : 'revisions'}.`);
  add('Evidence limit', 'The current tools perform preliminary steady-state screening. No simulation, bench measurements, or loop stability and thermal validation are available.');
  add('Next step', 'Check the candidate datasheet’s operating conditions and validate behavior over the required input, load and temperature range.');
  add('Clarifying question', 'Which part, design metric or revision would you like me to examine?');
  add('Clarifying question', 'What input range, load conditions and ripple limit should I use for the screening?');
  return cards;
}

export function resolvePlan(plan, cards, workflow) {
  if (!plan || typeof plan !== 'object' || !Object.hasOwn(labels, plan.focus)
      || !Array.isArray(plan.evidence_ids) || !plan.evidence_ids.length || plan.evidence_ids.length > 8) return null;
  const lookup = new Map(cards.map(card => [card.id, card]));
  if (plan.evidence_ids.some(id => typeof id !== 'string' || !lookup.has(id))) return null;
  const selected = [...new Set(plan.evidence_ids)].map(id => lookup.get(id));
  const showComparisonScope = workflow === 'compare' || selected.some(item => item.kind === 'Calculated comparison');
  const reviewKinds = ['Project input', 'Assumption', 'Power estimate', 'Screening result', 'Rejected candidate', 'Regulator context', 'Workspace selection', 'Evidence limit'];
  const mandatory = cards.filter(card => card.kind === 'Draft scope'
    || (showComparisonScope && card.kind === 'Comparison scope')
    || (workflow === 'review' && reviewKinds.includes(card.kind)));
  if (workflow === 'compare') {
    const primaryChange = cards.find(card => card.kind === 'Calculated comparison');
    if (primaryChange) mandatory.push(primaryChange);
  }
  const title = workflow === 'design' ? 'Design exploration' : workflow === 'review' ? labels.review : workflow === 'compare' ? labels.comparison : labels[plan.focus];
  return {title, cards: [...new Set([...mandatory, ...selected])]};
}
