import {explanations, experiences, feedbackKinds, normalizeProfile, priorities} from '../../dist/flux-memory.mjs';
import {object} from './context.mjs';
import {FluxError} from './errors.mjs';

const invalid = () => new FluxError('invalid_memory', 'FLUX memory does not match the expected format.', 422);
const bounded = (value, limit) => typeof value === 'string' && value.length <= limit;
const optional = (choices, value) => value === null || choices.includes(value);

export function resolveMemory(input, projectId, workflow) {
  if (input == null) return {presentation:null, advisory:null};
  if (!object(input) || !object(input.presentation) ||
    !optional(experiences, input.presentation.experience) || !optional(explanations, input.presentation.explanation)) {
    throw invalid();
  }
  const {experience, explanation} = input.presentation;
  const items = (value, normalize) => {
    if (!Array.isArray(value) || value.length > 3) throw invalid();
    return value.map(entry => {
      if (!object(entry)) throw invalid();
      if (entry.projectId !== projectId) throw new FluxError('project_scope', 'Saved memory belongs to a different project.', 403);
      return normalize(entry);
    });
  };
  const decisions = items(input.decisions, ({text}) => {
    if (!bounded(text, 320) || !text.trim()) throw invalid();
    return text;
  });
  const feedback = items(input.feedback, ({kind, topic, note, summary}) => {
    if (!feedbackKinds.includes(kind) || !bounded(topic, 240) || !bounded(note, 320) || !bounded(summary, 400) || (kind === 'correction' && !note.trim())) throw invalid();
    return {kind, topic, note, summary};
  });
  let preferences = null;
  if (input.preferences !== null) {
    const value = input.preferences;
    const validList = list => Array.isArray(list) && list.length <= 8 && list.every(item => bounded(item, 50));
    if (!object(value) || !optional(priorities, value.priority) || !validList(value.manufacturers)
      || !validList(value.packages) || !bounded(value.budget, 120)) throw invalid();
    const {priority, manufacturers, packages, budget} = normalizeProfile(value);
    if (priority || manufacturers.length || packages.length || budget) preferences = {priority, manufacturers, packages, budget};
  }
  const advisory = workflow !== 'compare' && (preferences || decisions.length || feedback.length)
    ? {preferences, decisions, feedback}
    : null;
  return {presentation:{experience, explanation}, advisory};
}

export function describeEvidence({experience, explanation} = {}, cards) {
  if (!experience && !explanation) return '';
  const tone = {
    beginner: 'Start with the project inputs and the result they produce.',
    intermediate: 'Use the findings below to review the chosen operating point.',
    expert: 'Engineering findings for the selected design context.',
  };
  const intro = tone[experience] || 'Here are the findings for the selected design context.';
  if (explanation !== 'detailed') return intro;
  if (cards.some(card => card.kind === 'Draft scope' || card.kind.startsWith('Comparison'))) {
    return intro + ' Check the draft or revision label before comparing values. A preview uses the inputs named in its scope.';
  }
  if (cards.some(card => /^(Inductor sizing|Output capacitor sizing|Feedback divider)$/.test(card.kind))) {
    return intro + (experience === 'beginner'
      ? ' Nominal means the specified component value. The ripple and current limits describe the operating conditions the component must handle.'
      : ' Use the nominal values with the stated retention and operating assumptions. Check device tolerances and component ratings before selecting parts.');
  }
  return intro + (experience === 'beginner'
    ? ' Project inputs are your design targets. Calculated estimates describe how the design is expected to behave under the listed assumptions.'
    : ' Read the operating conditions alongside the figures. Preliminary screening leaves behavior outside the modeled conditions unverified.');
}
