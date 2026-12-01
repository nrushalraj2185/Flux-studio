export function parseBrief(brief) {
  const match = brief.match(/^(?:design\s+(?:an?\s+)?)?\s*(?:(buck|boost)\s*:?\s*)?(\d+(?:\.\d+)?)\s*v\s*(?:to|→|->)\s*(\d+(?:\.\d+)?)\s*v\s*(?:(buck|boost)\s*)?(\d+(?:\.\d+)?)\s*(ma|a)(?:\s+(buck|boost|step[- ]down(?: converter)?|step[- ]up(?: converter)?))?\.?$/i);
  if (!match) throw Error('Use a brief like “5V to 3.3V 500mA”.');
  const [, prefix, input, output, middle, load, unit, suffix] = match;
  const choices = [prefix, middle, suffix].filter(Boolean).map(word => /buck|down/i.test(word) ? 'buck' : 'boost');
  if (new Set(choices).size > 1) throw Error('The brief contains conflicting topologies.');
  return {topology:choices[0] || (+input > +output ? 'buck' : 'boost'), vin_min_v:+input, vin_max_v:+input, vout_v:+output, iout_a:+load / (unit.toLowerCase() === 'ma' ? 1000 : 1), ripple_v:.03, efficiency:.85};
}

export function evaluate(req, catalog) {
  const {topology, vin_min_v:lo, vin_max_v:hi, vout_v:out, iout_a:load, ripple_v:ripple, efficiency} = req;
  if (![lo,hi,out,load,ripple,efficiency].every(n => Number.isFinite(n) && n > 0) || lo > hi || efficiency > 1) throw Error('Use positive values, an ordered input range, and efficiency at or below 1.');
  if (!['buck','boost'].includes(topology) || (topology === 'buck' ? out >= lo : out <= hi)) throw Error('The entire input range must be above output for buck or below output for boost.');
  const buck = topology === 'buck', power = out * load, input = power / (lo * efficiency);
  const loss = power * (1 / efficiency - 1);
  if (![power,input,loss].every(Number.isFinite) || power <= 0 || input <= 0) {
    throw Error('The requested operating point exceeds the numerical range.');
  }
  const shortlist = [], rejected = [];
  for (const part of catalog.filter(item => item.topology === topology)) {
    const item = {mpn:part.mpn, source:part.source, source_location:part.source_location, qualification:part.qualification};
    const reasons = [];
    if (lo < part.vin_v[0] || hi > part.vin_v[1]) reasons.push('Input range exceeds catalog operating limits.');
    if (out < part.vout_v[0] || out > part.vout_v[1]) reasons.push('Output voltage exceeds catalog operating limits.');
    if (part.output_max_a !== null && load > part.output_max_a) reasons.push('Load exceeds the continuous output rating.');
    if (reasons.length) { rejected.push({...item, reasons}); continue; }
    const f = part.frequency_hz, adjusted = out + part.diode_drop_v;
    const duty = buck ? out / lo : 1 - lo / adjusted;
    const corner = Math.max(lo, Math.min(hi, adjusted / 2));
    const voltSeconds = (buck ? out * (1 - out / hi) : corner * (1 - corner / adjusted)) / f;
    const average = buck ? load : input, minimumAverage = buck ? load : out * load / (hi * efficiency);
    const limit = part.peak_limit_a, target = .3 * average;
    const budget = Math.min(target, 2 * (.9 * limit - average));
    if (part.max_duty !== null && duty > part.max_duty) reasons.push('Estimated duty exceeds catalog maximum.');
    if (average >= limit) reasons.push('Average inductor current alone reaches or exceeds the peak switch limit.');
    else if (budget <= 0) reasons.push('Average current consumes the 10% current margin.');
    const operating_point = {max_duty_estimate:duty, max_average_inductor_a:average, max_estimated_input_a:input, peak_limit_a:limit, frequency_used_hz:f};
    if (reasons.length) { rejected.push({...item, reasons, operating_point}); continue; }
    const lc = part.reference_lc, l = lc ? lc.inductor_uh * 1e-6 : voltSeconds / (.8 * budget);
    const delta = voltSeconds / (.8 * l), peak = average + delta / 2;
    const effective = 2 * (buck ? delta / (8 * f) : load * duty / f) / ripple;
    const nominal = lc ? lc.capacitor_uf * 1e-6 : effective / .5;
    if (lc && (peak > .9 * limit || nominal * .5 < effective)) reasons.push('The reference LC pair misses the current or capacitance screen.');
    if (delta >= 2 * minimumAverage) reasons.push('The ripple envelope does not establish continuous conduction at full load.');
    const sizing = {inductor_nominal_uh:l * 1e6, inductor_peak_normal_a:peak, inductor_rms_normal_a:Math.hypot(average, delta / Math.sqrt(12)), inductor_ripple_pp_bound_a:delta, peak_current_headroom_fraction:1 - peak / limit, cout_effective_min_uf:effective * 1e6, cout_nominal_uf_assuming_50pct_retention:nominal * 1e6, cout_esr_max_ohm:ripple / (2 * (buck ? delta : peak)), feedback_rtop_over_rbottom:out / part.reference_v - 1};
    if (Object.values(sizing).some(value => !Number.isFinite(value))) reasons.push('Sizing exceeds the numerical range.');
    if (reasons.length) { rejected.push({...item, reasons, operating_point}); continue; }
    if (lc && delta > target) reasons.push('The datasheet LC pair exceeds the heuristic 30% inductor ripple target.');
    if (part.max_duty === null) reasons.push('Maximum duty requires verification.');
    shortlist.push({...item, reasons, sizing, operating_point});
  }
  shortlist.sort((a,b) => b.sizing.peak_current_headroom_fraction - a.sizing.peak_current_headroom_fraction || a.mpn.localeCompare(b.mpn));
  return {requirements:req, catalog:'Offline TI datasheet snapshot', output_power_w:power, estimated_converter_loss_w:loss, assumptions:{inductor_retained_fraction:.8, capacitor_retained_fraction:.5, esr_ripple_budget_fraction:.5, minimum_peak_current_headroom_fraction:.1}, shortlist, rejected};
}

function flatten(value, prefix = '', entries = new Map()) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) flatten(child, prefix ? prefix + '.' + key : key, entries);
  } else entries.set(prefix, value);
  return entries;
}

export function diff(before, after) {
  const oldFields = flatten(before), newFields = flatten(after);
  return [...new Set([...oldFields.keys(),...newFields.keys()])].sort().flatMap(field => {
    const oldValue = oldFields.get(field), newValue = newFields.get(field);
    if (JSON.stringify(oldValue) === JSON.stringify(newValue)) return [];
    return [{field, before:oldValue, after:newValue, delta:typeof oldValue === 'number' && typeof newValue === 'number' ? newValue - oldValue : null}];
  });
}

export function comparable(report) {
  return {requirements:report.requirements, output_power_w:report.output_power_w, estimated_converter_loss_w:report.estimated_converter_loss_w,
    candidates:Object.fromEntries([...report.shortlist.map(row => [row.mpn,{status:'preliminary',...row.operating_point,...row.sizing, notes:row.reasons}]),...report.rejected.map(row => [row.mpn,{status:'rejected',...row.operating_point, reasons:row.reasons}])])};
}
