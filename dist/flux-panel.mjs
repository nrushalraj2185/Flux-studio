import {readSse} from './sse.mjs';

export function createFluxPanel({project, selection, memory, notify, approveDesign}) {
  const $ = id => document.getElementById(id);
  const chats = new Map();
  const modes = {ask:'ask', design:'design', validate:'review'};
  let mode = 'ask';
  let switching = false;
  let memoryGeneration = 0;
  let enabled = memory.profile().enabled;
  function turnsFor(id) {
    const session = chats.get(id) || [];
    if (!memory.profile().enabled) return session;
    const sessionIds = new Set(session.map(turn => turn.id));
    const saved = memory.project(id).turns.filter(turn => !sessionIds.has(turn.id)).map(turn => ({
      ...turn, request:{question:turn.question}, activity:new Map(), artifacts:[], tables:[], proposals:[], completed:true, remember:true,
    }));
    return [...saved, ...session].slice(-20);
  }
  const send = $('flux-send');
  const stop = $('flux-stop');
  const retry = $('flux-retry');

  function node(tag, text, className) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function downloadReport(artifact) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(artifact.report, null, 2) + '\n'], {type:'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = artifact.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function feedbackForm(turn, projectId, existing) {
    const details = node('details', '', 'flux-feedback');
    details.append(node('summary', existing ? 'Feedback saved · ' + existing.kind : 'Remember feedback'));
    const form = document.createElement('form'), select = document.createElement('select');
    select.setAttribute('aria-label', 'Feedback type');
    for (const [value, text] of [['accepted','Accept recommendation'], ['rejected','Reject suggestion'], ['correction','Save a correction']]) {
      const option = node('option', text);
      option.value = value;
      select.append(option);
    }
    select.value = existing?.kind || 'accepted';
    const note = document.createElement('textarea');
    note.setAttribute('aria-label', 'Feedback note');
    note.maxLength = 320;
    note.placeholder = 'What should FLUX remember?';
    note.value = existing?.note || '';
    const save = node('button', 'Save feedback'), status = node('small', '');
    status.setAttribute('role', 'status');
    form.append(select, note, save, status);
    details.append(form);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!memory.profile().enabled || project().id !== projectId) return;
      if (select.value === 'correction' && !note.value.trim()) {
        status.textContent = 'Enter the correction you want FLUX to remember.';
        note.focus();
        return;
      }
      try {
        const keyKinds = /rank|screening result|regulator|tool limitation/i;
        const focus = turn.cards.filter(card => keyKinds.test(card.kind));
        const summary = (focus.length ? focus : turn.cards).map(card => card.text).join(' ');
        memory.saveFeedback(projectId, {turnId:turn.id, topic:turn.request.question, kind:select.value, note:note.value, summary});
        details.querySelector('summary').textContent = 'Feedback saved · ' + select.value;
        status.textContent = 'Saved to this project.';
      } catch { status.textContent = 'Browser storage could not save feedback.'; }
    });
    return details;
  }

  function tableView({title, columns, rows}) {
    const table = node('table', '', 'flux-table');
    table.append(node('caption', title));
    const head = table.createTHead().insertRow();
    for (const label of columns) {
      const cell = node('th', label);
      cell.scope = 'col';
      head.append(cell);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const line = body.insertRow();
      row.forEach((value, index) => {
        const cell = node(index === 0 ? 'th' : 'td', value);
        if (index === 0) cell.scope = 'row';
        line.append(cell);
      });
    }
    return table;
  }

  function proposalCard(proposal) {
    const card = node('section', '', 'flux-proposal');
    const heading = node('h3', 'Proposed design change');
    heading.id = 'proposal-heading-' + proposal.id;
    card.setAttribute('aria-labelledby', heading.id);
    card.append(heading, node('small', 'Applied draft · ' + (proposal.baseRevision ? 'latest R' + proposal.baseRevision : 'first revision')));
    const format = (value, unit) => (typeof value === 'number' ? Number(value.toPrecision(7)) : value) + (unit ? ' ' + unit : '');
    card.append(tableView({title:'Before and after', columns:['Field','Before','After'],
      rows:[...proposal.changes, ...proposal.metrics].map(row => [row.label, format(row.before,row.unit), format(row.after,row.unit)])}));
    if (proposal.rejected.length) {
      const list = node('ul', '', 'flux-proposal-checks');
      for (const result of proposal.rejected) list.append(node('li', result.mpn + ': ' + result.reasons.join(' ')));
      card.append(list);
    }
    if (proposal.qualifications.length) card.append(node('p', proposal.qualifications.join(' '), 'muted'));
    card.append(node('p', proposal.limitation, 'muted'));
    const status = node('p', proposal.error || proposal.status || (proposal.allowed
      ? 'Ready for approval.' : 'No catalog candidate passed. Apply is unavailable.'), proposal.error ? 'flux-error' : 'mint');
    status.setAttribute('role', 'status');
    status.id = 'proposal-status-' + proposal.id;
    status.tabIndex = -1;
    card.append(status);
    const actions = node('div', '', 'flux-proposal-actions');
    const button = (label, run, primary = false) => {
      const control = node('button', label, primary ? 'primary' : '');
      control.type = 'button';
      control.disabled = Boolean(proposal.busy);
      control.addEventListener('click', run);
      actions.append(control);
    };
    if (!proposal.state) {
      if (proposal.allowed) button('Apply as revision', () => changeProposal(proposal, 'apply'), true);
      button('Dismiss', () => {
        proposal.state = 'dismissed';
        proposal.error = '';
        proposal.status = 'Dismissed.';
        render();
        $(status.id)?.focus();
      });
    }
    if (proposal.state === 'applied' && proposal.undoTicket && project().revisions.at(-1)?.id === proposal.revisionId) {
      button('Undo change', () => changeProposal(proposal, 'undo'));
    }
    card.append(actions);
    return card;
  }

  async function changeProposal(proposal, action) {
    if (proposal.busy || project().id !== proposal.projectId) return;
    proposal.busy = true;
    proposal.error = '';
    proposal.status = action === 'apply' ? 'Checking current revision…' : 'Checking undo…';
    render();
    $('proposal-status-' + proposal.id)?.focus();
    try {
      const result = await approveDesign(action, proposal.projectId, action === 'apply' ? proposal.ticket : proposal.undoTicket);
      proposal.state = action === 'apply' ? 'applied' : 'undone';
      proposal.revisionId = result.revision.id;
      proposal.undoTicket = result.undoTicket;
      proposal.status = action === 'apply' ? 'Applied as revision R' + result.revision.number + '.'
        : 'Previous requirements restored in revision R' + result.revision.number + '.';
    } catch (error) { proposal.error = error.message || 'FLUX could not update this design.'; }
    finally {
      proposal.busy = false;
      if (project().id === proposal.projectId) {
        render();
        $('proposal-status-' + proposal.id)?.focus();
      }
    }
  }

  function showTurn(turn, projectId, feedback) {
    const reply = node('article', '', 'message flux-answer');
    if (turn.activity.size) {
      const list = node('ul', '', 'flux-tool-log');
      list.setAttribute('aria-label', 'Engineering tool activity');
      for (const {label, status, message} of turn.activity.values()) {
        const state = {running:'Running', completed:'Complete', unavailable:'Unavailable'}[status];
        list.append(node('li', label + ' · ' + state + (message ? '. ' + message : '')));
      }
      reply.append(list);
    }
    if (turn.title) reply.append(node('strong', turn.title));
    if (turn.presentation) reply.append(node('p', turn.presentation, 'flux-presentation'));
    for (const card of turn.cards) {
      const entry = node('div', '', 'flux-evidence');
      entry.append(node('small', card.kind), node('div', card.text));
      if (card.source?.url?.startsWith('https://')) {
        const link = node('a', card.source.label);
        link.href = card.source.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        entry.append(link);
      }
      reply.append(entry);
    }
    for (const table of turn.tables) reply.append(tableView(table));
    if (turn.completed) for (const proposal of turn.proposals) reply.append(proposalCard(proposal));
    for (const artifact of turn.artifacts) {
      const download = node('button', 'Download design report JSON', 'flux-report-download');
      download.type = 'button';
      download.addEventListener('click', () => downloadReport(artifact));
      reply.append(download);
    }
    if (turn.status) reply.append(node('div', turn.status, turn.error ? 'flux-error' : 'muted'));
    if (turn.completed && feedback) reply.append(feedbackForm(turn, projectId, feedback.get(turn.id)));
    return reply;
  }

  function renderContext() {
    const p = project(), context = selection(p.id, modes[mode]);
    const {draft, comparison, revisions, component} = context;
    const draftLabel = {applied: 'Applied draft', unsaved: 'Unsaved draft preview',
      invalid_edits: 'Applied draft · invalid edits excluded'}[draft.mode];
    const revisionLabel = id => id === 'draft' ? 'draft' : 'R' + revisions.find(entry => entry.id === id)?.number;
    const label = comparison ? ' · ' + revisionLabel(comparison.baselineId) + ' → ' + revisionLabel(comparison.targetId) : '';
    $('context').textContent = '◉ ' + p.name + ' · ' + draftLabel + label + (component ? ' · ' + component.mpn : '');
    document.querySelector('[data-selected-command]').hidden = !component || mode !== 'ask';
  }

  function render() {
    renderContext();
    const id = project().id;
    const turns = turnsFor(id);
    const feedback = memory.profile().enabled ? new Map(memory.feedback(id).map(entry => [entry.turnId, entry])) : null;
    $('flux-privacy').textContent = feedback
      ? 'Sending shares this project’s design context and relevant saved memory with OpenAI.'
      : 'Sending shares this project’s design context with OpenAI. FLUX memory is off.';
    const latest = turns.at(-1);
    $('assistant-mode').textContent = latest?.pending ? 'Preparing a response' : 'Project engineering assistant';
    const messages = $('messages');
    messages.replaceChildren();
    if (!turns.length) messages.append(node('p', {
      ask:'Ask FLUX about a circuit, component, or design decision.',
      design:'Describe a change to the applied requirements. Review the preview before saving a revision.',
      validate:'Check current requirements, sizing estimates, and rejected constraints.',
    }[mode], 'muted'));
    for (const turn of turns) {
      messages.append(node('div', turn.request.question, 'message user'), showTurn(turn, id, feedback));
    }
    messages.scrollTop = messages.scrollHeight;
    question.disabled = switching;
    send.disabled = switching || Boolean(latest?.pending);
    for (const button of document.querySelectorAll('[data-ask], [data-prompt]')) button.disabled = send.disabled;
    stop.hidden = !latest?.pending;
    retry.hidden = !latest?.error;
  }

  function historyFor(projectId, turns) {
    return turns.filter(turn => turn.completed && turn.remember).map(turn => ({
      projectId,
      question: turn.request.question,
      answer: turn.cards.map(card => card.kind + ': ' + card.text).join('\n').slice(0, 2000),
    }));
  }

  async function run(id, turn) {
    turn.controller = new AbortController();
    const signal = turn.controller.signal;
    const generation = memoryGeneration;
    const request = {...turn.request, ...memory.forTurn(id, turn.request.question, turn.request.workflow, historyFor(id, turnsFor(id)))};
    Object.assign(turn, {title: '', presentation: '', cards: [], activity: new Map(), artifacts: [], tables: [], proposals: [],
      status: 'Contacting FLUX…', error: false, completed: false, pending: true, remember: false});
    const refresh = () => { if (project().id === id) render(); };
    refresh();
    try {
      const response = await fetch('/api/v1/projects/' + encodeURIComponent(id) + '/flux/turns', {
        method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'text/event-stream'},
        body: JSON.stringify(request), signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      });
      if (!response.ok) {
        const details = await response.json().catch(() => null);
        throw new Error(details?.message || 'FLUX backend is unavailable. Open Studio through the configured FLUX server and retry.');
      }
      if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        throw new Error('FLUX backend did not return a stream. Open Studio through the configured FLUX server and retry.');
      }
      for await (const {event, data} of readSse(response.body)) {
        const item = JSON.parse(data);
        if (event === 'error') throw new Error(item.message);
        if (event === 'accepted' || event === 'status') turn.status = item.message;
        if (event === 'tool_activity') turn.activity.set(item.id, item);
        if (event === 'component_table' && !turn.tables.some(table => JSON.stringify(table) === JSON.stringify(item))) turn.tables.push(item);
        if (event === 'design_proposal' && item.projectId === id) turn.proposals.push(item);
        if (event === 'report_artifact') turn.artifacts.push(item);
        if (event === 'answer') { turn.title = item.title; turn.presentation = item.presentation || ''; turn.status = ''; }
        if (event === 'evidence') turn.cards.push(item);
        if (event === 'completed') {
          turn.completed = Boolean(turn.title && turn.cards.length);
          break;
        }
        refresh();
      }
      if (!turn.completed) throw new Error('The response ended before FLUX finished. Please retry.');
      if (request.memory && memory.profile().enabled && generation === memoryGeneration && !signal.aborted) {
        turn.remember = true;
        try {
          memory.saveTurn(id, {id:turn.id, question:turn.request.question, title:turn.title,
            presentation:turn.presentation, cards:turn.cards});
        } catch { notify('Browser storage could not save this FLUX conversation.'); }
      }
    } catch (error) {
      Object.assign(turn, {title: '', presentation: '', cards: [], error: true,
        status: signal.aborted ? 'Response stopped. You can retry this question.' : error.message || 'FLUX could not connect. Please retry.'});
    } finally {
      for (const item of turn.activity.values()) {
        if (item.status === 'running') item.status = 'unavailable';
      }
      turn.pending = false;
      turn.controller = null;
      refresh();
    }
  }

  function ask(text, workflow = modes[mode]) {
    const question = text.trim();
    const p = project(), previous = turnsFor(p.id);
    if (switching || !question || question.length > 2000 || previous.at(-1)?.pending) return;
    const turn = {id:crypto.randomUUID(), request:structuredClone({question, workflow, context:selection(p.id, workflow)})};
    chats.set(p.id, [...(chats.get(p.id) || []).slice(-19), turn]);
    $('question').value = '';
    void run(p.id, turn);
  }
  const question = $('question');
  const modeButtons = document.querySelectorAll('[data-flux-mode]');
  function setMode(next) {
    mode = next;
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.fluxMode === mode));
    for (const button of document.querySelectorAll('[data-mode-command]')) button.hidden = button.dataset.modeCommand !== mode;
    question.placeholder = {ask:'Ask about this design…', design:'Describe a design change…', validate:'What should FLUX verify?'}[mode];
    render();
  }
  for (const button of modeButtons) button.addEventListener('click', () => setMode(button.dataset.fluxMode));
  for (const button of document.querySelectorAll('[data-prompt]')) button.addEventListener('click', () => {
    question.value = button.dataset.prompt;
    question.focus();
  });
  $('chat').addEventListener('submit', event => {
    event.preventDefault();
    ask($('question').value);
  });
  retry.addEventListener('click', () => {
    const id = project().id, turn = turnsFor(id).at(-1);
    if (turn?.error && !turn.pending) void run(id, turn);
  });
  stop.addEventListener('click', () => turnsFor(project().id).at(-1)?.controller?.abort());
  function memoryChanged(clearId) {
    if (clearId) {
      for (const turn of chats.get(clearId) || []) turn.controller?.abort();
      chats.delete(clearId);
    }
    const next = memory.profile().enabled;
    if (next !== enabled) {
      memoryGeneration++;
      enabled = next;
      if (!enabled) for (const turns of chats.values()) for (const turn of turns) turn.remember = false;
    }
    render();
  }
  return {ask, render, renderContext, memoryChanged, setSwitching(value) { switching = value; render(); }};
}
