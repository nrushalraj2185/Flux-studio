import {parseBrief, evaluate, diff, comparable} from './engine.mjs';
import {createFluxPanel} from './flux-panel.mjs';
import {createFluxMemory} from './flux-memory.mjs';
import {installFluxSettings} from './flux-settings.mjs';
import {getActiveProjectContext, projectRevisionBase, readRequirementsForm} from './project-context.mjs';
const $ = id => document.getElementById(id);
const catalog = await fetch('./catalog.json').then(response => response.json());
const storeKey = 'circuitflux-workspace-v1';
const memory = createFluxMemory({
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
  removeItem: key => localStorage.removeItem(key),
});
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const fmt = value => typeof value === 'number' ? String(Number(value.toPrecision(5))) : value === undefined ? '—' : Array.isArray(value) ? value.join(' ') || '—' : String(value);
const stamp = () => new Date().toISOString();
const makeProject = (name, req) => ({id:crypto.randomUUID(),name,req,updated:stamp(),revisions:[]});
const revision = (req, number) => ({id:crypto.randomUUID(), number, created:stamp(), report:evaluate(req,catalog)});
function seed() {
  const buck = makeProject('Sensor power rail',parseBrief('5V to 3.3V 500mA'));
  buck.revisions.push(revision({...buck.req,iout_a:.4},1));
  buck.revisions.push(revision(buck.req,2));
  const boost = makeProject('15 V boost stage',parseBrief('5V to 15V Boost 2A'));
  boost.revisions.push(revision(boost.req,1));
  return {active:buck.id,projects:[buck,boost]};
}
function readWorkspace() {
  const snapshot = JSON.parse(localStorage.getItem(storeKey));
  if (snapshot === null) return null;
  const id = value => typeof value === 'string' && /^[\w-]{1,80}$/.test(value);
  const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const req = value => value && ['buck','boost'].includes(value.topology)
    && ['vin_min_v','vin_max_v','vout_v','iout_a','ripple_v','efficiency'].every(key => Number.isFinite(value[key]));
  const record = value => value && Array.isArray(value.shortlist) && Array.isArray(value.rejected)
    && Number.isFinite(value.output_power_w) && Number.isFinite(value.estimated_converter_loss_w) && req(value.requirements)
    && [...value.shortlist, ...value.rejected].every(row =>
      typeof row?.mpn === 'string' && Array.isArray(row.reasons));
  const projects = snapshot?.projects;
  if (!Array.isArray(projects) || !projects.length || !projects.some(p => p?.id === snapshot.active)
      || projects.some(p => !p || !id(p.id) || typeof p.name !== 'string' || !p.name.trim() || p.name.length > 70
        || !timestamp(p.updated) || !req(p.req) || !Array.isArray(p.revisions)
        || new Set(p.revisions.map(revision => revision?.id)).size !== p.revisions.length
        || p.revisions.some((rev, index) => !rev || !id(rev.id) || rev.number !== index + 1
          || !timestamp(rev.created) || !record(rev.report)))
      || new Set(projects.map(p => p.id)).size !== projects.length) throw new Error('Invalid workspace');
  for (const p of projects) evaluate(p.req, catalog);
  return snapshot;
}
let state, workspaceDamaged = false;
try {
  state = readWorkspace();
  if (!state) {
    state = seed();
    localStorage.setItem(storeKey, JSON.stringify(state));
  }
} catch {
  workspaceDamaged = !state;
  state ||= seed();
}
let tab = 'design', selectedFile = 'report.json', baseline = '', target = 'draft';
let toastTimer, workspaceWriting = false;
function syncWorkspaceControls() {
  for (const button of document.querySelectorAll('#save, #requirements button, [data-tab]')) {
    button.disabled = workspaceWriting;
  }
}
const inspectedComponents = new Map();
const workingEdits = new Map();
const inspectedFor = id => inspectedComponents.has(id) ? inspectedComponents.get(id)
  : memory.profile().enabled ? memory.project(id).inspected : null;
const project = () => state.projects.find(p => p.id === state.active);
const report = () => evaluate(project().req,catalog);
function notify(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').textContent = '', 3600);
}
async function persist(next, expected = state, guard) {
  if (workspaceWriting) { notify('Wait for the current workspace change to finish.'); return false; }
  workspaceWriting = true;
  syncWorkspaceControls();
  const commit = () => {
    const stored = readWorkspace();
    if (stored && JSON.stringify(stored) !== JSON.stringify(expected)) {
      state = stored;
      resetComparison(project());
      render();
      notify('This workspace changed in another tab. Review the latest design and try again.');
      return false;
    }
    guard?.();
    localStorage.setItem(storeKey, JSON.stringify(next));
    state = next;
    return true;
  };
  try {
    return navigator.locks ? await navigator.locks.request(storeKey, commit) : commit();
  } catch { notify('Browser storage could not save this change. Existing data was preserved.'); return false; }
  finally { workspaceWriting = false; syncWorkspaceControls(); }
}
function update(nextProject, guard) {
  return persist({...state,projects:state.projects.map(p => p.id === nextProject.id ? nextProject : p)}, state, guard);
}

async function approveDesign(action, id, ticket) {
  function capture() {
    const p = project();
    if (p.id !== id) throw new Error('Activate the project for this change first.');
    if (fluxSelection(id, 'design').draft.mode !== 'applied') {
      throw new Error('Apply or clear unsaved edits before approving this revision.');
    }
    return projectRevisionBase(p);
  }
  const current = capture();
  const response = await fetch('/api/v1/projects/' + encodeURIComponent(id) + '/flux/proposals/' + action, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({confirmed:true, ticket, current}), signal:AbortSignal.timeout(15_000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.revision) throw new Error(result?.message || 'FLUX could not confirm this revision.');
  if (JSON.stringify(capture()) !== JSON.stringify(current) || result.projectId !== id
      || result.revision.number !== current.headNumber + 1 || result.revision.fluxParentId !== current.headId) {
    throw new Error('The current design changed before approval could be saved.');
  }
  const p = project(), revision = result.revision;
  const next = {...p, req:revision.report.requirements, updated:revision.created, revisions:[...p.revisions, revision]};
  const guard = () => {
    if (JSON.stringify(capture()) !== JSON.stringify(current)) throw new Error('The draft changed.');
  };
  if (!await update(next, guard)) throw new Error('The revision was not saved. Review the current workspace and retry.');
  workingEdits.delete(id);
  if (project().id === id) {
    baseline = current.headId || revision.id;
    target = revision.id;
    tab = 'design';
    render();
  }
  return {revision, undoTicket:result.undoTicket};
}

const files = {
  'requirements.json':r => r.requirements,
  'report.json':r => r,
  'component-shortlist.json':r => ({shortlist:r.shortlist,rejected:r.rejected}),
};
const panel = (title,body,tag = '') => '<article class="panel"><div class="panel-head"><h2>' + title + '</h2>' + tag + '</div>' + body + '</article>';
const specFields = {vin_min_v:'VIN MIN · V',vin_max_v:'VIN MAX · V',vout_v:'VOUT · V',iout_a:'LOAD · A',ripple_v:'RIPPLE LIMIT · V',efficiency:'EFFICIENCY · 0–1'};
function designView(p,r) {
  const best = r.shortlist[0];
  const point = best?.sizing;
  const metrics = [['OUTPUT POWER',fmt(r.output_power_w)+' W'],['INDUCTOR',point ? fmt(point.inductor_nominal_uh)+' µH' : '—'],['OUTPUT CAP',point ? fmt(point.cout_nominal_uf_assuming_50pct_retention)+' µF' : '—']];
  const schematic = panel('Topology overview','<div class="diagram"><canvas id="diagram" role="img" aria-label="'+p.req.topology+' power stage block diagram"></canvas></div>','<span class="tag">BLOCK DIAGRAM</span>');
  const specs = panel('Design requirements','<form id="requirements" class="panel-body"><div class="specs">' +
    Object.entries(specFields).map(([key,label]) => '<label>'+label+'<input type="number" step="any" min="0" name="'+key+'" value="'+p.req[key]+'" required></label>').join('') +
    '<label>TOPOLOGY<select name="topology"><option'+(p.req.topology==='buck'?' selected':'')+'>buck</option><option'+(p.req.topology==='boost'?' selected':'')+'>boost</option></select></label></div><div class="actions"><button>Apply &amp; evaluate</button></div></form>');
  const results = panel('Sizing and candidate screening','<div class="panel-body"><div class="metrics">'+metrics.map(([k,v])=>'<div class="metric"><small>'+k+'</small><strong>'+v+'</strong></div>').join('')+'</div>'+
    [...r.shortlist,...r.rejected].map(item => '<div class="row"><div><strong>'+escape(item.mpn)+'</strong><div class="muted">'+escape(item.reasons.join(' ') || 'Preliminary sizing candidate')+'</div></div><div class="candidate-actions"><button type="button" data-inspect="'+escape(item.mpn)+'" aria-label="Inspect '+escape(item.mpn)+'" aria-pressed="'+(inspectedFor(p.id)===item.mpn)+'">Inspect</button><a href="'+escape(item.source)+'" target="_blank" rel="noopener">Datasheet</a></div></div>').join('')+
    '<p class="muted">Steady-state estimates. Verify operating conditions, loop stability, and thermal performance.</p></div>',
    '<span class="tag '+(best?'':'warn')+'">'+(best?'PRELIMINARY':'NO CANDIDATE')+'</span>');
  return schematic + specs + results;
}
function choices(label,id,items,selected) {
  return '<label>'+label+'<select id="'+id+'">'+items.map(([key,name])=>'<option value="'+escape(key)+'"'+(key===selected?' selected':'')+'>'+escape(name)+'</option>').join('')+'</select></label>';
}
const versions = p => p.revisions.slice().reverse().map(v=>[v.id,'Revision '+v.number+(v.imported?' · Imported requirements':'')]);
const selectedReport = (p,id) => p.revisions.find(v=>v.id===id)?.report || report();
function fileView(p) {
  return panel('Generated project files','<div class="panel-body"><div class="selects">'+choices('SOURCE','file-source',[['draft','Current draft'],...versions(p)],target)+
    choices('FILE','file-name',Object.keys(files).map(name=>[name,name]),selectedFile)+'</div><button id="download">↓ Download JSON</button> <button id="import">↑ Import previous JSON</button><input id="import-file" type="file" accept=".json,application/json" hidden><pre>'+escape(JSON.stringify(files[selectedFile](selectedReport(p,target)),null,2))+'</pre></div>');
}
function compare(p) {
  const from = p.revisions.find(v => v.id === baseline);
  return from ? diff(comparable(from.report),comparable(selectedReport(p,target))) : [];
}
function compareView(p) {
  if (!p.revisions.length) return panel('Compare revisions','<div class="panel-body muted">Save a revision to establish a comparison baseline.</div>');
  const rows = compare(p);
  return panel('Compare engineering changes','<div class="panel-body"><div class="selects">'+choices('BASELINE','baseline',versions(p),baseline)+choices('COMPARE WITH','compare-target',[['draft','Current draft'],...versions(p)],target)+'</div>'+
    (rows.length ? '<table><thead><tr><th>Field</th><th>Baseline</th><th>Compared</th><th>Delta</th></tr></thead><tbody>'+rows.map(row=>'<tr><td>'+escape(row.field)+'</td><td>'+escape(fmt(row.before))+'</td><td>'+escape(fmt(row.after))+'</td><td>'+escape(row.delta===null?'—':(row.delta>0?'+':'')+fmt(row.delta))+'</td></tr>').join('')+'</tbody></table>' : '<p class="muted">The selected designs have the same evaluated values.</p>')+'</div>','<span class="tag">'+rows.length+' CHANGES</span>');
}
function resetComparison(p) {
  baseline = p.revisions.at(-2)?.id || p.revisions.at(-1)?.id || '';
  target = 'draft';
}
function drawDiagram(p,r) {
  const canvas = $('diagram');
  if (!canvas) return;
  const width = canvas.clientWidth, height = canvas.clientHeight, ratio = devicePixelRatio || 1;
  canvas.width = width * ratio; canvas.height = height * ratio;
  const ctx = canvas.getContext('2d');
  const scale = Math.min(width / 650,height / 200);
  ctx.setTransform(ratio * scale,0,0,ratio * scale,(width - 650*scale)*ratio/2,(height - 200*scale)*ratio/2);
  const nodes = [[30,'INPUT',p.req.vin_min_v===p.req.vin_max_v ? fmt(p.req.vin_min_v)+' V' : fmt(p.req.vin_min_v)+'–'+fmt(p.req.vin_max_v)+' V'],[246,p.req.topology.toUpperCase()+' STAGE',r.shortlist[0]?.mpn || 'Unresolved'],[462,'OUTPUT',fmt(p.req.vout_v)+' V / '+fmt(p.req.iout_a)+' A']];
  ctx.strokeStyle='#6aebcb';ctx.lineWidth=2;
  ctx.beginPath();ctx.moveTo(188,99);ctx.lineTo(462,99);ctx.stroke();
  for (const [x,label,value] of nodes) {
    ctx.fillStyle='#12242b'; ctx.strokeStyle='#3c736a'; ctx.lineWidth=1.5;
    ctx.beginPath();ctx.roundRect(x,58,158,83,8);ctx.fill();ctx.stroke();
    ctx.textAlign='center';ctx.fillStyle='#6aebcb';ctx.font='600 12px monospace';ctx.fillText(label,x+79,83);
    ctx.fillStyle='#e8f0f5';ctx.font='17px monospace';ctx.fillText(value,x+79,112);
  }
}
function fluxSelection(projectId, workflow) {
  const form = $('requirements');
  const edits = form ? new FormData(form) : workingEdits.get(projectId);
  const mpn = inspectedFor(projectId);
  return getActiveProjectContext(state, {
    projectId, workflow, baselineId: baseline, targetId: target,
    working: edits ? readRequirementsForm(edits) : null,
    component: mpn ? {projectId, mpn} : null,
  }, catalog);
}
const fluxPanel = createFluxPanel({project, memory, notify, selection:fluxSelection, approveDesign});
function render() {
  const p = project(), r = report();
  $('title').textContent = p.name;
  $('breadcrumb').textContent = p.name;
  $('topology').textContent = p.req.topology.toUpperCase()+' CONVERTER';
  $('subtitle').textContent = p.revisions.length+' saved '+(p.revisions.length===1?'revision':'revisions')+' · '+fmt(r.output_power_w)+' W output';
  $('project-count').textContent = state.projects.length;
  $('projects').innerHTML = state.projects.map(item=>'<button class="project '+(item.id===p.id?'active':'')+'" data-project="'+item.id+'" aria-current="'+(item.id===p.id?'true':'false')+'"><strong>'+escape(item.name)+'</strong><small>'+item.req.topology.toUpperCase()+' · '+item.revisions.length+' saved</small></button>').join('');
  $('tree').innerHTML = Object.keys(files).map(name=>'<button data-file="'+name+'" class="tree-file">▤ '+name+'</button>').join('');
  document.querySelectorAll('[data-tab]').forEach(el=>{el.classList.toggle('active',el.dataset.tab===tab);el.setAttribute('aria-pressed',el.dataset.tab===tab);});
  $('content').innerHTML = tab === 'design' ? designView(p,r) : tab === 'files' ? fileView(p) : compareView(p);
  const form = $('requirements'), edits = workingEdits.get(p.id);
  if (form && edits) {
    for (const [name, value] of edits) form.elements.namedItem(name).value = value;
  }
  drawDiagram(p,r);
  syncWorkspaceControls();
  fluxPanel.render();
}
installFluxSettings({memory, project, notify, onChange(clearId) {
  if (clearId) inspectedComponents.delete(clearId);
  fluxPanel.memoryChanged(clearId);
  for (const item of document.querySelectorAll('[data-inspect]')) {
    item.setAttribute('aria-pressed', String(item.dataset.inspect === inspectedFor(project().id)));
  }
}});
window.addEventListener('storage', event => {
  if (event.key === storeKey && event.newValue) {
    try {
      const next = readWorkspace();
      if (next && JSON.stringify(next) !== JSON.stringify(state)) {
        state = next;
        resetComparison(project());
        render();
      }
    } catch { notify('The other tab’s workspace could not be loaded.'); }
  }
  if (event.key === null || event.key.startsWith('circuitflux-flux-v1:')) {
    const cleared = event.newValue === null && /^circuitflux-flux-v1:project:(.+)$/.exec(event.key || '');
    if (cleared) inspectedComponents.delete(cleared[1]);
    fluxPanel.memoryChanged(cleared ? cleared[1] : undefined);
  }
});
resetComparison(project());
render();
if (workspaceDamaged) notify('Saved workspace could not be loaded. Sample projects are shown. Existing data was preserved.');
window.addEventListener('resize',()=>drawDiagram(project(),report()));
$('new').onclick = () => $('project-dialog').showModal();
$('save').onclick = async () => {
  const p = project(), next = {...p,updated:stamp(),revisions:[...p.revisions,revision(p.req,p.revisions.length+1)]};
  if (await update(next)) { resetComparison(next); render(); notify('Revision '+next.revisions.length+' saved.'); }
};
document.addEventListener('click',async event=>{
  const button = event.target.closest('button');
  if (!button) return;
  const {tab:view,project:id,file,close,ask:question,workflow,inspect} = button.dataset;
  if (view) { tab=view; render(); }
  if (id) {
    fluxPanel.setSwitching(true);
    try {
      if (await persist({...state, active:id})) {
        tab = 'design';
        resetComparison(project());
        $('question').value = '';
        render();
      }
    } finally { fluxPanel.setSwitching(false); }
  }
  if (file) { selectedFile=file; tab='files'; target='draft'; render(); }
  if (close) $(close).close();
  if (question) fluxPanel.ask(question, workflow);
  if (inspect) {
    const id = project().id;
    const selected = inspectedFor(id) === inspect ? null : inspect;
    inspectedComponents.set(id, selected);
    try { memory.inspect(id, selected); }
    catch { notify('Browser storage could not save the inspected component.'); }
    document.querySelectorAll('[data-inspect]').forEach(item =>
      item.setAttribute('aria-pressed', String(item.dataset.inspect === selected)));
    fluxPanel.renderContext();
  }
  if (button.id === 'import') $('import-file').click();
  if (button.id === 'download') {
    const p = project(), r = selectedReport(p,target);
    const url = URL.createObjectURL(new Blob([JSON.stringify(files[selectedFile](r),null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;
    const version = p.revisions.find(v=>v.id===target);
    link.download=(p.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'') || 'project')+'-'+(version?'r'+version.number:'draft')+'-'+selectedFile;
    link.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
});
$('content').addEventListener('change',async event=>{
  if (event.target.id === 'import-file') {
    const file = event.target.files[0], active = project().id;
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw Error('Choose a requirements or report JSON under 1 MB.');
      const decoded = JSON.parse(await file.text());
      const source = decoded.requirements ?? decoded;
      const req = {topology:source.topology, ...Object.fromEntries(Object.keys(specFields).map(key=>[key,source[key]]))};
      const p = state.projects.find(item=>item.id === active);
      const imported = {...revision(req,p.revisions.length+1),imported:true};
      if (await update({...p,updated:stamp(),revisions:[...p.revisions,imported]})) {
        if (project().id === active) {baseline=imported.id;target='draft';tab='compare';render();}
        notify('Historical requirements re-evaluated and saved as a baseline.');
      }
    } catch (error) {notify('Import failed. '+error.message);}
    return;
  }
  const {id,value} = event.target;
  if (id==='baseline') baseline=value;
  if (id==='compare-target' || id==='file-source') target=value;
  if (id==='file-name') selectedFile=value;
  if (['baseline','compare-target','file-source','file-name'].includes(id)) { render(); $(id)?.focus(); }
});
$('content').addEventListener('input', event => {
  const form = event.target.form;
  if (form?.id === 'requirements') {
    workingEdits.set(project().id, new FormData(form));
    fluxPanel.renderContext();
  }
});
$('content').addEventListener('submit',async event=>{
  if (event.target.id!=='requirements') return;
  event.preventDefault();
  const p = project(), req = readRequirementsForm(new FormData(event.target));
  try { evaluate(req,catalog); if(await update({...p,req,updated:stamp()})) {workingEdits.delete(p.id);render();notify('Draft evaluated.');} }
  catch (err) {notify(err.message);}
});
$('create').onsubmit = async event => {
  event.preventDefault();
  const values=new FormData(event.target);
  try {
    const name=values.get('name').trim();
    if (!name) throw Error('Enter a project name.');
    const p=makeProject(name,parseBrief(values.get('brief').trim()));
    evaluate(p.req,catalog);
    if(await persist({active:p.id,projects:[...state.projects,p]})) { $('project-dialog').close(); event.target.reset(); tab='design'; resetComparison(p); $('question').value=''; render(); notify('Project created.'); }
  } catch (err) {notify(err.message);}
};
