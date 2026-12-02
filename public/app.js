const presets = {
  freight: { source: 'email', text: "Hi! We run a 40-person logistics startup called FreightPulse. Our ops team is drowning in manual WhatsApp orders. Can we hop on a call this week? Neha, neha@freightpulse.com" },
  robotics: { source: 'email', text: "Hi, I'm Aarav from Northstar Robotics (northstar.ai). Need a custom workflow integration by next month, budget $12k. Reach me at aarav@northstar.ai." },
  support: { source: 'dm', text: "Looking for help with a billing bug on our account. No email attached." },
};

const form = document.querySelector('#lead-form');
const sourceInput = document.querySelector('#source');
const rawText = document.querySelector('#raw-text');
const singleResult = document.querySelector('#single-result');
const fileInput = document.querySelector('#csv-file');
const fileName = document.querySelector('#file-name');
const uploadButton = document.querySelector('#upload-csv');
const bulkSummary = document.querySelector('#bulk-summary');
const resultsTable = document.querySelector('#bulk-results');
const resultsBody = resultsTable.querySelector('tbody');
const bulkProgress = document.querySelector('#bulk-progress');
const bulkProgressFill = bulkProgress.querySelector('span');
const ACTIVE_CSV_BATCH_KEY = 'csx-active-csv-batch';
let activeCsvBatchId = null;
const webhookEndpoint = `${window.location.origin}/api/ingest`;
const webhookUrl = document.querySelector('#webhook-url');
const webhookCommand = document.querySelector('#webhook-command');
const copyWebhookButton = document.querySelector('#copy-webhook-command');
const copyStatus = document.querySelector('#copy-status');
const webhookSettingsForm = document.querySelector('#webhook-settings-form');
const webhookDestinationInput = document.querySelector('#webhook-destination');
const webhookSettingsStatus = document.querySelector('#webhook-settings-status');
const mainTabs = [...document.querySelectorAll('[data-view]')];
const views = new Map(mainTabs.map((tab) => [tab.dataset.view, document.querySelector(`#view-${tab.dataset.view}`)]));
const addTabs = [...document.querySelectorAll('[data-add-tab]')];
const addPanels = new Map(addTabs.map((tab) => [tab.dataset.addTab, document.querySelector(`#${tab.getAttribute('aria-controls')}`)]));
let activeView = 'inbox';
let activeAddTab = 'single';

function setMainView(name, focus = false) {
  if (!views.has(name)) return;
  if (!leadDetail.hidden) closeLeadDetail(false);
  activeView = name;
  for (const tab of mainTabs) {
    const selected = tab.dataset.view === name;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    views.get(tab.dataset.view).hidden = !selected;
  }
  if (focus) document.querySelector(`#nav-${name}`).focus();
}

function setAddTab(name, focus = false) {
  if (!addPanels.has(name)) return;
  activeAddTab = name;
  for (const tab of addTabs) {
    const selected = tab.dataset.addTab === name;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    addPanels.get(tab.dataset.addTab).hidden = !selected;
  }
  if (name === 'csv') resumeActiveCsvBatch();
  if (focus) document.querySelector(`#add-tab-${name}`).focus();
}

function wireTabList(tabs, selectTab) {
  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab.dataset.view || tab.dataset.addTab));
    tab.addEventListener('keydown', (event) => {
      const index = tabs.indexOf(tab);
      let next = null;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % tabs.length;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + tabs.length) % tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = tabs.length - 1;
      if (next === null) return;
      event.preventDefault();
      const target = tabs[next];
      selectTab(target.dataset.view || target.dataset.addTab);
      target.focus();
    });
  }
}

wireTabList(mainTabs, (name) => setMainView(name));
wireTabList(addTabs, (name) => setAddTab(name));
document.querySelector('#open-add-leads').addEventListener('click', () => { setAddTab('single'); setMainView('add'); document.querySelector('#add-tab-single').focus(); });
document.querySelector('#empty-add-leads').addEventListener('click', () => { setAddTab('single'); setMainView('add'); document.querySelector('#add-tab-single').focus(); });
document.querySelector('#empty-show-all').addEventListener('click', () => document.querySelector('[data-filter="all"]').click());
document.querySelector('#retry-lead-list').addEventListener('click', () => { void loadLeadList(); });

const detailBackdrop = document.querySelector('#detail-backdrop');
const detailCloseButton = document.querySelector('#back-to-list');
let detailReturnFocus = null;
let detailOpen = false;

function showLeadPanel() {
  if (leadDetail.hidden) detailReturnFocus = document.activeElement;
  leadDetail.hidden = false;
  leadDetail.setAttribute('aria-hidden', 'false');
  detailBackdrop.hidden = false;
  detailOpen = true;
  document.body.classList.add('drawer-open');
  detailCloseButton.focus();
}

function closeLeadDetail(returnFocus = true) {
  if (leadDetail.hidden) return;
  leadDetail.hidden = true;
  leadDetail.setAttribute('aria-hidden', 'true');
  detailBackdrop.hidden = true;
  detailOpen = false;
  document.body.classList.remove('drawer-open');
  const prior = detailReturnFocus;
  detailReturnFocus = null;
  if (!returnFocus) return;
  if (prior?.isConnected && !prior.closest('[hidden]')) prior.focus();
  else document.querySelector(`#nav-${activeView}`).focus();
}

detailCloseButton.addEventListener('click', () => closeLeadDetail());
detailBackdrop.addEventListener('click', () => closeLeadDetail());
document.addEventListener('keydown', (event) => {
  if (!detailOpen) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeLeadDetail();
    return;
  }
  if (event.key !== 'Tab') return;
  const focusable = [...leadDetail.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,[tabindex]:not([tabindex="-1"])')]
    .filter((element) => element.offsetParent !== null);
  if (!focusable.length) { event.preventDefault(); detailCloseButton.focus(); return; }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !leadDetail.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || !leadDetail.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
});

webhookUrl.textContent = webhookEndpoint;
const powershellCommand = `curl.exe -i -X POST "${webhookEndpoint}" -H "Content-Type: application/json" --data-raw '{"source":"form","raw_text":"PowerShell webhook smoke test."}'`;
webhookCommand.textContent = powershellCommand;
copyWebhookButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(powershellCommand);
    copyStatus.textContent = 'PowerShell command copied.';
    copyStatus.className = 'copy-status success';
  } catch {
    copyStatus.textContent = 'Clipboard unavailable. Select and copy the command above.';
    copyStatus.className = 'copy-status error';
  }
});

document.querySelectorAll('[data-preset]').forEach((button) => {
  button.addEventListener('click', () => {
    const preset = presets[button.dataset.preset];
    sourceInput.value = preset.source;
    rawText.value = preset.text;
    rawText.focus();
  });
});

function showResult(element, message, kind = '') {
  element.className = `result ${kind}`.trim();
  element.textContent = message;
}

function extractionLabel(body) {
  if (body.extraction_state === 'complete') return 'Extraction complete.';
  if (body.extraction_state === 'pending') return 'Extraction pending.';
  if (body.extraction_state === 'failed') {
    const reason = body.extraction_error?.message || 'The lead was saved, but extraction failed.';
    return `Extraction failed (${body.extraction_error?.code || 'ERROR'}): ${reason}`;
  }
  return `Extraction state: ${body.extraction_state || 'not started'}.`;
}

function enrichmentLabel(body) {
  const skipped = body.enrichment_skipped || [];
  const errors = body.enrichment_errors || [];
  const mxSkipped = skipped.some((item) => item.check === 'mx');
  const mxError = errors.find((item) => item.check === 'mx' && item.kind === 'network');
  const mxLabel = body.domain_valid === true ? 'MX found' : body.domain_valid === false
    ? 'No usable MX' : mxSkipped ? 'MX skipped' : mxError ? `MX failed (${mxError.code})` : 'MX unavailable';
  const websiteSkipped = skipped.some((item) => item.check === 'website');
  const websiteError = errors.find((item) => item.check === 'website' && item.kind === 'network');
  const websiteLabel = body.website_status_code
    ? `Website HTTP ${body.website_status_code}${body.website_title ? ` · ${body.website_title}` : ''}`
    : body.website_live === false ? 'Website not live'
      : websiteSkipped ? 'Website skipped'
        : websiteError ? `Website failed (${websiteError.code})` : 'Website unavailable';
  const state = body.enrichment_state || 'not_started';
  return `Enrichment ${state}: ${mxLabel}; ${websiteLabel}.`;
}

function routingLabel(body) {
  if (body.routing_state === 'pending') return 'Routing pending.';
  if (!body.routing_state || body.routing_state === 'not_started') return 'Routing not started.';
  const status = body.review_decision || (['REJECTED', 'NEEDS_REVIEW', 'AUTO_QUALIFIED'].includes(body.status)
    ? body.status : body.routing_status);
  return `Status: ${status || 'NEEDS_REVIEW'} · original route reason: ${body.routing_reason || 'no_reason'}.`;
}

const leadListTable = document.querySelector('#lead-list');
const leadListBody = leadListTable.querySelector('tbody');
const leadListStatus = document.querySelector('#lead-list-status');
const leadListEmpty = document.querySelector('#lead-list-empty');
const leadListEmptyHeading = document.querySelector('#lead-list-empty-heading');
const leadListEmptyCopy = document.querySelector('#lead-list-empty-copy');
const leadDetail = document.querySelector('#lead-detail');
const reviewForm = document.querySelector('#review-form');
const reviewFields = document.querySelector('#review-fields');
let activeLeadFilter = 'all';
let activeLead = null;

function addCell(row, value) {
  const cell = document.createElement('td');
  cell.textContent = value == null || value === '' ? '—' : String(value);
  row.append(cell);
  return cell;
}

function displayStatus(lead) {
  if (lead.status) return lead.status.replaceAll('_', ' ');
  if (lead.routing_state === 'pending' || lead.extraction_state === 'pending' || lead.enrichment_state === 'pending') return 'Pending';
  return 'Not routed';
}

function leadLabel(lead) {
  const fields = lead.extracted || lead.reviewed_extracted || {};
  return fields.contact_name || fields.company_name || fields.email || (lead.source ? `${lead.source[0].toUpperCase()}${lead.source.slice(1)} inquiry` : 'Untitled inquiry');
}

function statusClass(lead) {
  return displayStatus(lead).toLowerCase().replaceAll(' ', '-');
}

async function loadLeadList() {
  leadListStatus.textContent = 'Loading leads…';
  leadListStatus.classList.remove('error');
  leadListEmpty.hidden = true;
  leadListTable.hidden = true;
  try {
    const response = await fetch(`/api/leads?filter=${encodeURIComponent(activeLeadFilter)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'Could not load leads.');
    leadListBody.replaceChildren();
    exportFilterLabel.textContent = `· ${activeLeadFilter === 'all' ? 'All' : activeLeadFilter.replaceAll('-', ' ')}`;
    if (!body.leads.length) {
      leadListStatus.textContent = '0 leads';
      leadListEmpty.hidden = false;
      const allFilter = activeLeadFilter === 'all';
      leadListEmptyHeading.textContent = allFilter ? 'No leads yet' : 'No matching leads';
      leadListEmptyCopy.textContent = allFilter ? 'Add a sample lead to see it appear in your inbox.' : 'Try another status filter to find a lead.';
      document.querySelector('#empty-add-leads').hidden = !allFilter;
      document.querySelector('#empty-show-all').hidden = allFilter;
      document.querySelector('#retry-lead-list').hidden = true;
      return;
    }
    for (const lead of body.leads) {
      const row = document.createElement('tr');
      const leadCell = document.createElement('td');
      leadCell.className = 'lead-label-cell';
      const open = document.createElement('button');
      open.className = 'lead-open';
      open.type = 'button';
      open.textContent = leadLabel(lead);
      open.title = leadLabel(lead);
      open.addEventListener('click', () => { void openLead(lead.lead_id); });
      leadCell.append(open);
      const id = document.createElement('span');
      id.className = 'lead-id';
      id.textContent = lead.lead_id;
      leadCell.append(id);
      row.append(leadCell);
      addCell(row, lead.source);
      const statusCell = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `status-pill status-${statusClass(lead)}`;
      pill.textContent = displayStatus(lead);
      statusCell.append(pill);
      row.append(statusCell);
      const received = addCell(row, lead.created_at ? new Date(lead.created_at).toLocaleString() : '—');
      received.className = 'received-cell';
      leadListBody.append(row);
    }
    leadListTable.hidden = false;
    leadListStatus.textContent = `${body.count} lead${body.count === 1 ? '' : 's'} · ${activeLeadFilter === 'all' ? 'All' : activeLeadFilter.replaceAll('-', ' ')}`;
  } catch (error) {
    leadListStatus.textContent = 'Inbox could not be loaded.';
    leadListStatus.classList.add('error');
    leadListEmpty.hidden = false;
    leadListEmptyHeading.textContent = 'Unable to load leads';
    leadListEmptyCopy.textContent = error.message || 'Please try again.';
    document.querySelector('#empty-add-leads').hidden = true;
    document.querySelector('#empty-show-all').hidden = true;
    document.querySelector('#retry-lead-list').hidden = false;
  }
}

function appendMetadata(target, entries) {
  target.replaceChildren();
  for (const [name, value] of entries) {
    const term = document.createElement('dt'); term.textContent = name;
    const description = document.createElement('dd'); description.textContent = value == null || value === '' ? '—' : String(value);
    target.append(term, description);
  }
}

function showJson(element, value) {
  element.textContent = value == null ? 'Not available.' : JSON.stringify(value, null, 2);
}

function addReviewField(labelText, name, value, type = 'text', wide = false) {
  const wrapper = document.createElement('div');
  if (wide) wrapper.className = 'wide-field';
  const id = `review-${name}`;
  const label = document.createElement('label'); label.htmlFor = id; label.textContent = labelText;
  let input;
  if (name === 'intent' || name === 'urgency') {
    input = document.createElement('select');
    const choices = name === 'intent' ? ['SALES', 'PARTNERSHIP', 'SUPPORT', 'SPAM', 'UNKNOWN'] : ['HIGH', 'MEDIUM', 'LOW'];
    for (const choice of choices) {
      const option = document.createElement('option'); option.value = choice; option.textContent = choice; input.append(option);
    }
  } else if (name === 'summary') {
    input = document.createElement('textarea'); input.rows = 3; input.maxLength = 800;
  } else {
    input = document.createElement('input'); input.type = type;
    if (name === 'confidence_score') { input.min = '0'; input.max = '1'; input.step = '0.01'; }
    if (name === 'email') input.maxLength = 320;
    if (name === 'company_domain') input.maxLength = 253;
  }
  input.id = id; input.name = name;
  input.value = value == null ? '' : String(value);
  wrapper.append(label, input);
  reviewFields.append(wrapper);
}

function renderReviewFields(lead) {
  const values = lead.extracted || {
    contact_name: null, email: null, company_name: null, company_domain: null, budget: null,
    intent: 'UNKNOWN', urgency: 'MEDIUM', summary: '', confidence_score: 0.5,
  };
  reviewFields.replaceChildren();
  addReviewField('Contact name', 'contact_name', values.contact_name);
  addReviewField('Email', 'email', values.email, 'email');
  addReviewField('Company name', 'company_name', values.company_name);
  addReviewField('Company domain', 'company_domain', values.company_domain);
  addReviewField('Budget', 'budget', values.budget);
  addReviewField('Intent', 'intent', values.intent);
  addReviewField('Urgency', 'urgency', values.urgency);
  addReviewField('Summary', 'summary', values.summary, 'text', true);
  addReviewField('Confidence score', 'confidence_score', values.confidence_score, 'number');
}

function renderAuditEvents(events) {
  const target = document.querySelector('#detail-audit');
  target.replaceChildren();
  if (!events?.length) {
    const empty = document.createElement('p'); empty.className = 'hint'; empty.textContent = 'No review events yet.'; target.append(empty); return;
  }
  for (const event of events) {
    const entry = document.createElement('article'); entry.className = 'audit-event';
    const heading = document.createElement('strong');
    heading.textContent = `${event.decision} · ${event.created_at}`;
    const routing = document.createElement('p');
    routing.textContent = `Original route: ${event.routing_status || 'Not routed'} · ${event.routing_reason || 'No routing reason'}`;
    const changes = document.createElement('pre'); changes.textContent = JSON.stringify(event.field_changes, null, 2);
    entry.append(heading, routing, changes);
    if (event.review_note) { const note = document.createElement('p'); note.textContent = `Note: ${event.review_note}`; entry.append(note); }
    target.append(entry);
  }
}

function renderDeliveryEvents(events) {
  const target = document.querySelector('#detail-deliveries');
  target.replaceChildren();
  if (!events?.length) {
    const empty = document.createElement('p'); empty.className = 'hint';
    empty.textContent = 'No outbound event. Rejected and unapproved leads do not trigger delivery.';
    target.append(empty); return;
  }
  for (const event of events) {
    const entry = document.createElement('article'); entry.className = 'audit-event';
    const heading = document.createElement('strong');
    heading.textContent = `${event.event_type} · ${event.status.toUpperCase()} · ${event.event_id}`;
    entry.append(heading);
    const created = document.createElement('p'); created.textContent = `Event created: ${event.created_at}`; entry.append(created);
    if (!event.attempts?.length) {
      const pending = document.createElement('p'); pending.textContent = 'Delivery pending.'; entry.append(pending);
    }
    for (const attempt of event.attempts || []) {
      const detail = document.createElement('p');
      const http = attempt.http_status == null ? '' : ` · HTTP ${attempt.http_status}`;
      const error = attempt.error_code ? ` · ${attempt.error_code}: ${attempt.error_message}` : '';
      detail.textContent = `Attempt ${attempt.attempt_number} · ${attempt.started_at} · ${attempt.outcome}${http}${error}`;
      entry.append(detail);
    }
    if (event.retryable) {
      const retry = document.createElement('button'); retry.className = 'secondary retry-webhook';
      retry.type = 'button'; retry.textContent = 'Retry Webhook';
      retry.addEventListener('click', async () => {
        retry.disabled = true;
        try {
          const response = await fetch(`/api/webhook-events/${encodeURIComponent(event.event_id)}/retry`, { method: 'POST' });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error?.message || 'Webhook retry failed.');
          await openLead(activeLead.lead_id);
        } catch (error) {
          retry.disabled = false;
          const message = document.createElement('p'); message.className = 'result error'; message.textContent = error.message;
          entry.append(message);
        }
      });
      entry.append(retry);
    }
    target.append(entry);
  }
}

function renderLeadDetail(lead) {
  activeLead = lead;
  leadDetail.hidden = false;
  leadDetail.setAttribute('aria-hidden', 'false');
  document.querySelector('#detail-heading').textContent = leadLabel(lead);
  document.querySelector('#detail-status').textContent = `${displayStatus(lead)} · ${lead.source} · ${lead.lead_id} · Routing reason: ${lead.routing_reason || 'No routing reason recorded'}`;
  appendMetadata(document.querySelector('#detail-metadata'), [
    ['Source', lead.source], ['Created', lead.created_at], ['Extraction updated', lead.extraction_updated_at],
    ['Enrichment updated', lead.enrichment_updated_at], ['Routed', lead.routed_at], ['Reviewed', lead.reviewed_at],
  ]);
  document.querySelector('#detail-raw').textContent = lead.raw_text || '';
  const extractionState = lead.extraction_state === 'failed'
    ? `Failed: ${lead.extraction_error?.code || 'ERROR'} — ${lead.extraction_error?.message || 'Extraction failed.'}${lead.extraction_error?.at ? ` · ${lead.extraction_error.at}` : ''}`
    : lead.extraction_state || 'not_started';
  document.querySelector('#detail-extraction-state').textContent = `Extraction: ${extractionState}`;
  showJson(document.querySelector('#detail-original-extraction'), lead.original_extracted);
  showJson(document.querySelector('#detail-current-extraction'), lead.reviewed_extracted || lead.extracted);
  const enrichmentSummary = lead.enrichment_stale
    ? 'Original MX/website verification is stale for the edited email or company domain.'
    : enrichmentLabel(lead);
  document.querySelector('#detail-enrichment').textContent = `${enrichmentSummary} ${lead.enrichment_skipped?.map((item) => `${item.check}: skipped (${item.reason})`).join(' · ') || ''} ${lead.enrichment_errors?.map((item) => `${item.check}: ${item.code} — ${item.message}`).join(' · ') || ''}`.trim();
  showJson(document.querySelector('#detail-original-enrichment'), lead.original_enrichment);
  renderDeliveryEvents(lead.delivery_events);
  appendMetadata(document.querySelector('#detail-routing'), [
    ['Current status', displayStatus(lead)], ['Original route', lead.routing_status || 'Not routed'],
    ['Routing reason', lead.routing_reason], ['Routing state', lead.routing_state],
    ['Review decision', lead.review_decision], ['Review version', lead.review_version],
  ]);
  renderAuditEvents(lead.audit_events);
  const reviewArea = document.querySelector('#review-area');
  const canReview = lead.status === 'NEEDS_REVIEW' && !lead.review_decision;
  reviewArea.hidden = !canReview;
  document.querySelector('#review-result').textContent = '';
  if (canReview) renderReviewFields(lead);
}

async function openLead(leadId) {
  const detailHeading = document.querySelector('#detail-heading');
  showLeadPanel();
  detailHeading.textContent = 'Loading lead…';
  try {
    const response = await fetch(`/api/leads/${encodeURIComponent(leadId)}`);
    const lead = await response.json();
    if (!response.ok) throw new Error(lead.error?.message || 'Could not load lead details.');
    renderLeadDetail(lead);
  } catch (error) {
    detailHeading.textContent = error.message || 'Could not load lead details.';
    document.querySelector('#detail-status').textContent = 'Lead details could not be loaded. Close and try opening the lead again.';
  }
}

document.querySelectorAll('[data-filter]').forEach((button) => {
  button.addEventListener('click', () => {
    activeLeadFilter = button.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((item) => {
      const selected = item === button;
      item.classList.toggle('active', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    void loadLeadList();
  });
});

const exportLeadsButton = document.querySelector('#export-leads');
const exportFilterLabel = document.querySelector('#export-filter-label');
const singleViewLeadButton = document.querySelector('#single-view-lead');
let latestLeadId = null;
singleViewLeadButton.addEventListener('click', () => { if (latestLeadId) void openLead(latestLeadId); });

async function refreshWebhookSettingState() {
  try {
    const response = await fetch('/api/webhook-settings');
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'Could not load webhook settings.');
    showResult(webhookSettingsStatus, body.configured
      ? 'A destination is configured. Its URL is hidden after saving.'
      : 'No destination is configured. Qualified leads will show a skipped attempt until one is saved.');
  } catch (error) { showResult(webhookSettingsStatus, error.message || 'Could not load webhook settings.', 'error'); }
}

webhookSettingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const buttons = webhookSettingsForm.querySelectorAll('button');
  buttons.forEach((button) => { button.disabled = true; });
  webhookSettingsForm.setAttribute('aria-busy', 'true');
  showResult(webhookSettingsStatus, 'Saving destination…');
  try {
    const response = await fetch('/api/webhook-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ destination_url: webhookDestinationInput.value.trim() }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'Could not save webhook settings.');
    webhookDestinationInput.value = '';
    showResult(webhookSettingsStatus, body.configured
      ? 'Destination saved on the server. The URL is not returned or logged.'
      : 'Destination cleared. Future qualifying events will be recorded as skipped.', 'success');
  } catch (error) { showResult(webhookSettingsStatus, error.message || 'Could not save webhook settings.', 'error'); }
  finally { buttons.forEach((button) => { button.disabled = false; }); webhookSettingsForm.removeAttribute('aria-busy'); }
});

document.querySelector('#clear-webhook-settings').addEventListener('click', async () => {
  const clearButton = document.querySelector('#clear-webhook-settings');
  const saveButton = document.querySelector('#save-webhook-settings');
  clearButton.disabled = true;
  saveButton.disabled = true;
  webhookSettingsForm.setAttribute('aria-busy', 'true');
  showResult(webhookSettingsStatus, 'Clearing destination…');
  try {
    const response = await fetch('/api/webhook-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destination_url: null }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'Could not clear webhook settings.');
    webhookDestinationInput.value = '';
    showResult(webhookSettingsStatus, 'Destination cleared. Future qualifying events will be recorded as skipped.', 'success');
  } catch (error) { showResult(webhookSettingsStatus, error.message || 'Could not clear webhook settings.', 'error'); }
  finally { clearButton.disabled = false; saveButton.disabled = false; webhookSettingsForm.removeAttribute('aria-busy'); }
});
void refreshWebhookSettingState();

exportLeadsButton.addEventListener('click', async () => {
  const button = exportLeadsButton;
  button.disabled = true;
  try {
    const response = await fetch(`/api/leads/export.csv?filter=${encodeURIComponent(activeLeadFilter)}`);
    if (!response.ok) {
      const body = await response.json();
      throw new Error(body.error?.message || 'Could not export this filter.');
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `leads-${activeLeadFilter}.csv`;
    document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    leadListStatus.classList.remove('error');
    leadListStatus.textContent = `Exported ${activeLeadFilter.replaceAll('-', ' ')} leads to CSV.`;
  } catch (error) {
    leadListStatus.textContent = error.message || 'Could not export this filter.';
    leadListStatus.classList.add('error');
  } finally {
    button.disabled = false;
  }
});

reviewForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const decision = event.submitter?.dataset.decision;
  if (!activeLead || !['APPROVED', 'REJECTED'].includes(decision)) return;
  const extracted = {};
  for (const field of EXTRACTION_FIELD_NAMES) {
    const input = reviewForm.elements.namedItem(field);
    if (field === 'confidence_score') extracted[field] = Number(input.value);
    else if (field === 'intent' || field === 'urgency' || field === 'summary') extracted[field] = input.value;
    else extracted[field] = input.value.trim() || null;
  }
  const buttons = reviewForm.querySelectorAll('button[type="submit"]');
  buttons.forEach((button) => { button.disabled = true; });
  reviewForm.setAttribute('aria-busy', 'true');
  showResult(document.querySelector('#review-result'), 'Saving review…');
  try {
    const response = await fetch(`/api/leads/${encodeURIComponent(activeLead.lead_id)}/review`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, review_version: activeLead.review_version, extracted, review_note: document.querySelector('#review-note').value }),
    });
    const body = await response.json();
    if (!response.ok) {
      if (response.status === 409) {
        const conflict = body.error?.message || 'Review conflict. The lead was refreshed.';
        const leadId = activeLead.lead_id;
        await loadLeadList();
        await openLead(leadId);
        showResult(document.querySelector('#review-result'), conflict, 'error');
        return;
      }
      throw new Error(body.error?.message || `Review failed (${response.status}).`);
    }
    renderLeadDetail(body);
    showResult(document.querySelector('#review-result'), `Lead ${body.status.toLowerCase()} and audit event saved.`, 'success');
    await loadLeadList();
  } catch (error) {
    showResult(document.querySelector('#review-result'), error.message || 'Review could not be saved.', 'error');
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
    reviewForm.removeAttribute('aria-busy');
  }
});

const EXTRACTION_FIELD_NAMES = ['contact_name', 'email', 'company_name', 'company_domain', 'budget', 'intent', 'urgency', 'summary', 'confidence_score'];
void loadLeadList();

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  singleViewLeadButton.hidden = true;
  latestLeadId = null;
  form.setAttribute('aria-busy', 'true');
  showResult(singleResult, 'Saving lead…');
  try {
    const response = await fetch('/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: sourceInput.value, raw_text: rawText.value }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || `Request failed (${response.status}).`);
    latestLeadId = body.lead_id;
    singleViewLeadButton.hidden = false;
    showResult(
      singleResult,
      `${body.duplicate ? 'Existing lead' : 'Saved lead'} ${body.lead_id}. ${extractionLabel(body)} ${enrichmentLabel(body)} ${routingLabel(body)}`,
      body.extraction_state === 'failed' ? 'error' : 'success'
    );
  } catch (error) {
    showResult(singleResult, error.message || 'Could not save this lead.', 'error');
  } finally {
    button.disabled = false;
    form.removeAttribute('aria-busy');
  }
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileName.textContent = file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB` : 'Quoted commas and multiline text are supported.';
  uploadButton.disabled = !file;
});

function renderCsvBatch(batch) {
  const done = Number(batch.completed_rows || 0);
  const total = Number(batch.total_rows || 0);
  bulkProgress.hidden = false;
  bulkProgress.setAttribute('aria-valuemax', String(total));
  bulkProgress.setAttribute('aria-valuenow', String(done));
  bulkProgressFill.style.width = `${total ? Math.min(100, done / total * 100) : 0}%`;
  resultsBody.replaceChildren();
  resultsTable.hidden = true;
  for (const row of batch.rows || []) {
    const tr = document.createElement('tr');
    const line = document.createElement('td'); line.textContent = String(row.csv_line);
    const status = document.createElement('td');
    const statusLabels = { queued: 'Queued', processing: 'Processing', saved: 'Saved', duplicate: 'Duplicate', invalid: 'Invalid', failed: 'Processing failed', interrupted: 'Interrupted' };
    status.textContent = statusLabels[row.status] || row.status;
    const detail = document.createElement('td');
    if (row.lead_id && row.lead) {
      const lead = row.lead;
      detail.textContent = `${row.status === 'duplicate' ? 'Existing lead' : 'Lead'} ${row.lead_id}. ${extractionLabel(lead)} ${enrichmentLabel(lead)} ${routingLabel(lead)}`;
    } else if (row.error) {
      detail.textContent = `${row.error.code?.startsWith('CSV_') || row.status === 'invalid' ? 'CSV validation' : 'Processing'}: ${row.error.message}`;
    } else detail.textContent = row.status === 'queued' ? 'Waiting for a worker.' : row.status === 'processing' ? 'The shared intake pipeline is processing this row.' : 'No lead ID was recorded.';
    tr.append(line, status, detail);
    resultsBody.append(tr);
  }
  resultsTable.hidden = !(batch.rows || []).length;
  const active = ['queued', 'processing'].includes(batch.status);
  const recovery = batch.recovery_message ? ` Parser recovery: ${batch.recovery_message}` : '';
  showResult(bulkSummary,
    `${done} of ${total} rows complete · ${batch.saved_count} saved · ${batch.duplicate_count} duplicate · ${batch.invalid_count} invalid · ${batch.failed_count} processing failure(s)${batch.interrupted_count ? ` · ${batch.interrupted_count} interrupted` : ''}${recovery}${active ? ' · Processing continues in the background.' : ` · Batch ${batch.status}.`}`,
    batch.invalid_count || batch.failed_count || batch.interrupted_count ? 'error' : active ? '' : 'success');
  return active;
}

let pollingBatchId = null;
let batchPollTimer = null;
let batchRequestInFlight = false;
async function pollCsvBatch(batchId) {
  if (pollingBatchId !== batchId) return;
  if (batchRequestInFlight) {
    batchPollTimer = setTimeout(() => { batchPollTimer = null; void pollCsvBatch(batchId); }, 150);
    return;
  }
  batchRequestInFlight = true;
  let nextDelay = null;
  try {
    const response = await fetch(`/api/bulk-ingest/${encodeURIComponent(batchId)}`);
    const body = await response.json();
    if (pollingBatchId !== batchId) return;
    if (response.status === 404) {
      localStorage.removeItem(ACTIVE_CSV_BATCH_KEY);
      showResult(bulkSummary, body.error?.message || 'The saved CSV batch is no longer available.', 'error');
      pollingBatchId = null;
      activeCsvBatchId = null;
      return;
    }
    if (!response.ok) throw new Error(body.error?.message || `Request failed (${response.status}).`);
    const active = renderCsvBatch(body);
    if (!active) {
      pollingBatchId = null;
      activeCsvBatchId = null;
      // Keep the most recent batch ID so the completed row results can be
      // restored after a refresh. A later upload replaces this ID.
      return;
    }
    nextDelay = 800;
  } catch (error) {
    if (pollingBatchId === batchId) {
      showResult(bulkSummary, `${error.message || 'Could not load CSV batch status.'} Retrying…`, 'error');
      nextDelay = 2500;
    }
  } finally {
    batchRequestInFlight = false;
    if (pollingBatchId === batchId && nextDelay !== null) {
      batchPollTimer = setTimeout(() => { batchPollTimer = null; void pollCsvBatch(batchId); }, nextDelay);
    } else if (pollingBatchId && pollingBatchId !== batchId && !batchPollTimer) {
      const nextBatchId = pollingBatchId;
      batchPollTimer = setTimeout(() => { batchPollTimer = null; void pollCsvBatch(nextBatchId); }, 0);
    }
  }
}

function startCsvBatchPolling(batchId) {
  if (!batchId) return;
  if (pollingBatchId === batchId && (batchRequestInFlight || batchPollTimer)) return;
  if (batchPollTimer) clearTimeout(batchPollTimer);
  activeCsvBatchId = batchId;
  pollingBatchId = batchId;
  batchPollTimer = null;
  void pollCsvBatch(batchId);
}

function resumeActiveCsvBatch() {
  const savedBatchId = localStorage.getItem(ACTIVE_CSV_BATCH_KEY);
  if (savedBatchId) startCsvBatchPolling(savedBatchId);
}

uploadButton.addEventListener('click', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  uploadButton.disabled = true;
  showResult(bulkSummary, 'Validating the CSV and creating a batch…');
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('CSV must be 2 MiB or smaller.');
    const response = await fetch('/api/bulk-ingest', {
      method: 'POST', headers: { 'Content-Type': 'text/csv; charset=utf-8' }, body: await file.text(),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || `Request failed (${response.status}).`);
    localStorage.setItem(ACTIVE_CSV_BATCH_KEY, body.batch_id);
    setAddTab('csv');
    startCsvBatchPolling(body.batch_id);
  } catch (error) {
    showResult(bulkSummary, error.message || 'Could not import this CSV.', 'error');
  } finally {
    uploadButton.disabled = !fileInput.files?.length;
  }
});

const savedBatchId = localStorage.getItem(ACTIVE_CSV_BATCH_KEY);
if (savedBatchId) {
  setAddTab('csv');
  setMainView('add');
  startCsvBatchPolling(savedBatchId);
}
