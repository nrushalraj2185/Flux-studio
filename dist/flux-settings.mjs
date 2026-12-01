export function installFluxSettings({memory, project, notify, onChange}) {
  const $ = id => document.getElementById(id);
  const dialog = $('flux-settings-dialog');
  const form = $('flux-preferences');
  const status = $('flux-settings-status');
  function report(text) { status.textContent = text; }
  function field(name) { return form.elements.namedItem(name); }
  function loadProfile() {
    const profile = memory.profile();
    field('enabled').checked = profile.enabled;
    for (const key of ['experience','explanation','priority','budget']) field(key).value = profile[key] || '';
    for (const key of ['manufacturers','packages']) field(key).value = profile[key].join(', ');
    $('flux-confirmed').textContent = memory.confirmation() ? 'Preferences explicitly confirmed by saving.' : 'No saved preference confirmations.';
  }
  function entry(text, label, remove) {
    const item = document.createElement('li'), button = document.createElement('button');
    item.append(document.createTextNode(text + ' '));
    button.type = 'button';
    button.textContent = 'Delete';
    button.setAttribute('aria-label', 'Delete ' + label);
    button.addEventListener('click', () => change(remove, label + ' deleted.'));
    item.append(button);
    return item;
  }
  function renderProject() {
    const current = project(), data = memory.project(current.id);
    $('flux-memory-project').textContent = current.name + ' · ' + data.turns.length + ' saved conversations';
    $('flux-decision-add').disabled = !memory.profile().enabled;
    $('flux-decisions').replaceChildren(...data.decisions.map(note => entry(note.text, 'design decision',
      () => memory.deleteDecision(current.id, note.id))));
    $('flux-feedback').replaceChildren(...memory.feedback(current.id).map(note =>
      entry(note.kind + ' · ' + note.topic + (note.note ? ' · ' + note.note : '') + (note.summary ? ' · ' + note.summary : ''), 'feedback',
        () => memory.deleteFeedback(current.id, note.turnId))));
  }
  function change(action, success) {
    try {
      action();
      loadProfile();
      renderProject();
      onChange();
      report(success);
    } catch { report('Browser storage could not save this change.'); }
  }
  $('flux-settings').addEventListener('click', () => {
    loadProfile();
    renderProject();
    report('');
    dialog.showModal();
  });
  $('flux-settings-close').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(form);
    const list = name => data.get(name).split(',');
    change(() => memory.saveProfile({...Object.fromEntries(data), enabled:field('enabled').checked,
      manufacturers:list('manufacturers'), packages:list('packages')}), 'FLUX settings saved.');
  });
  $('flux-preferences-delete').addEventListener('click', () =>
    change(() => memory.deleteProfile(), 'Preferences deleted and memory disabled.'));
  $('flux-decision').addEventListener('submit', event => {
    event.preventDefault();
    const text = $('flux-decision-text').value.trim();
    if (!text || !memory.profile().enabled) return;
    const id = project().id;
    change(() => { memory.saveDecision(id, text); event.target.reset(); }, 'Design decision saved.');
  });
  $('flux-clear-project-memory').addEventListener('click', () => {
    const id = project().id;
    if (window.confirm('Clear this project’s saved FLUX conversations, decisions, selection and feedback?')) {
      change(() => {
        memory.clearProject(id);
        onChange(id);
        notify('Project memory cleared.');
      }, 'Project memory cleared. Design and revisions retained.');
    }
  });
}
