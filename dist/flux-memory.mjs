const prefix = 'circuitflux-flux-v1:';
const profileKey = prefix + 'profile';
const confirmationKey = prefix + 'confirmation';
const projectKey = id => prefix + 'project:' + id;
const feedbackKey = id => prefix + 'feedback:' + id;
export const experiences = ['beginner', 'intermediate', 'expert'];
export const explanations = ['concise', 'detailed'];
export const priorities = ['cost', 'efficiency', 'compactness'];
export const feedbackKinds = ['accepted', 'rejected', 'correction'];

export function normalizeProfile(value = {}) {
  const pick = (choices, option) => choices.includes(option) ? option : null;
  const list = items => Array.isArray(items) ? [...new Set(items
    .filter(item => typeof item === 'string').map(item => item.trim().slice(0, 50)).filter(Boolean))].slice(0, 8) : [];
  return {enabled: value?.enabled === true, experience: pick(experiences, value?.experience),
    explanation: pick(explanations, value?.explanation), priority: pick(priorities, value?.priority),
    manufacturers: list(value?.manufacturers), packages: list(value?.packages),
    budget: typeof value?.budget === 'string' ? value.budget.trim().slice(0, 120) : ''};
}

const words = text => new Set(text.toLowerCase().match(/\b[a-z0-9]{3,}(?:[.-][a-z0-9]+)*\b/g) || []);
const common = new Set(['about','please','what','with','which','this','that','from','should','could','would','does','have','using','give','tell','explain','details','some','were','more','much','where','when','same','those','these']);
export function relevantMemories(records, question, textFor, limit) {
  const query = [...words(question)].filter(word => !common.has(word));
  return records.map((record, index) => {
    const terms = words(textFor(record));
    return {record, index, score: query.reduce((sum, term) => sum + Number(terms.has(term)), 0)};
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, limit).sort((a, b) => a.index - b.index).map(entry => entry.record);
}

export function createFluxMemory(storage) {
  function read(key, fallback) {
    try { return JSON.parse(storage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }
  const profile = () => normalizeProfile(read(profileKey, {}));
  const empty = {turns:[], decisions:[], inspected:null};
  const list = value => Array.isArray(value) ? value : [];
  function project(id) {
    const data = read(projectKey(id), empty);
    return {
      turns: list(data?.turns).filter(turn => turn?.projectId === id && typeof turn.question === 'string'
        && typeof turn.title === 'string' && Array.isArray(turn.cards)),
      decisions: list(data?.decisions).filter(note => note?.projectId === id && typeof note.text === 'string'),
      inspected: typeof data?.inspected === 'string' ? data.inspected : null,
    };
  }
  const feedback = id => list(read(feedbackKey(id), [])).filter(entry => entry?.projectId === id
    && feedbackKinds.includes(entry.kind) && typeof entry.topic === 'string' && typeof entry.note === 'string')
    .map(entry => ({...entry, summary:typeof entry.summary === 'string' ? entry.summary : ''}));
  function updateProject(id, update) {
    if (!profile().enabled) return;
    storage.setItem(projectKey(id), JSON.stringify(update(project(id))));
  }
  return {
    profile, project, feedback,
    confirmation: () => read(confirmationKey, null),
    saveProfile(input) {
      const next = normalizeProfile(input);
      storage.setItem(profileKey, JSON.stringify(next));
      const {enabled, ...preferences} = next;
      if (Object.values(preferences).some(value => Array.isArray(value) ? value.length > 0 : Boolean(value))) {
        storage.setItem(confirmationKey, JSON.stringify({kind:'confirmed_preferences', preferences, confirmedAt:new Date().toISOString()}));
      } else storage.removeItem(confirmationKey);
      return next;
    },
    deleteProfile() {
      storage.removeItem(profileKey);
      storage.removeItem(confirmationKey);
    },
    saveTurn(id, turn) {
      updateProject(id, data => ({...data,
        turns:[...data.turns.filter(item => item.id !== turn.id), {...turn, projectId:id}].slice(-20)}));
    },
    inspect(id, mpn) {
      updateProject(id, data => ({...data, inspected:mpn}));
    },
    saveDecision(id, text) {
      updateProject(id, data => ({...data,
        decisions:[...data.decisions, {id:crypto.randomUUID(), projectId:id, text:text.trim().slice(0, 320)}].slice(-30)}));
    },
    deleteDecision(id, decisionId) {
      const data = project(id);
      storage.setItem(projectKey(id), JSON.stringify({...data, decisions:data.decisions.filter(note => note.id !== decisionId)}));
    },
    saveFeedback(id, entry) {
      if (!profile().enabled) return;
      const next = {projectId:id, turnId:entry.turnId, kind:entry.kind, topic:entry.topic.slice(0, 240),
        note:entry.note.trim().slice(0, 320), summary:(entry.summary || '').slice(0, 400)};
      storage.setItem(feedbackKey(id), JSON.stringify([...feedback(id).filter(item => item.turnId !== entry.turnId), next].slice(-30)));
    },
    deleteFeedback(id, turnId) {
      storage.setItem(feedbackKey(id), JSON.stringify(feedback(id).filter(item => item.turnId !== turnId)));
    },
    clearProject(id) {
      storage.removeItem(projectKey(id));
      storage.removeItem(feedbackKey(id));
    },
    forTurn(id, question, workflow, turns) {
      const settings = profile();
      if (!settings.enabled) return {history:[], memory:null};
      const scoped = project(id);
      const scopedTurns = turns.filter(turn => turn.projectId === id);
      const matching = workflow === 'ask'
        ? relevantMemories(scopedTurns, question, turn => turn.question + ' ' + turn.answer, 6)
        : [];
      const followUp = /\b(that|this|it|those|they|these|previous|earlier|follow[- ]?up)\b/i.test(question);
      const history = workflow === 'ask' && !matching.length && followUp ? scopedTurns.slice(-2) : matching;
      const designQuestion = ['review','design'].includes(workflow) || /cost|efficien|compact|priorit|budget|vendor|part|recommend|regulator|component|package|alternativ|select|design|trade.off|manufactur/i.test(question);
      const preferences = workflow !== 'compare' && designQuestion ? {
        priority:settings.priority, manufacturers:settings.manufacturers, packages:settings.packages, budget:settings.budget,
      } : null;
      const decisionQuery = workflow === 'review'
        ? question + ' regulator component footprint priority current voltage ripple efficiency cost load capacitor inductor thermal'
        : question;
      const decisions = workflow === 'compare' ? [] : relevantMemories(scoped.decisions, decisionQuery, entry => entry.text, 3);
      const feedbackItems = workflow === 'compare' ? [] : relevantMemories(feedback(id), question, entry => entry.topic + ' ' + entry.note + ' ' + entry.summary, 3);
      return {history, memory:{presentation:{experience:settings.experience, explanation:settings.explanation},
        preferences, decisions:decisions.map(({projectId, text}) => ({projectId, text})),
        feedback:feedbackItems.map(({projectId, kind, topic, note, summary}) => ({projectId, kind, topic, note, summary}))}};
    },
  };
}
