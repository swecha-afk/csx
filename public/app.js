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
const webhookEndpoint = `${window.location.origin}/api/ingest`;
const webhookUrl = document.querySelector('#webhook-url');
const webhookCommand = document.querySelector('#webhook-command');
const copyWebhookButton = document.querySelector('#copy-webhook-command');
const copyStatus = document.querySelector('#copy-status');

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
  const status = ['REJECTED', 'NEEDS_REVIEW', 'AUTO_QUALIFIED'].includes(body.status)
    ? body.status : body.routing_status;
  return `Routing: ${status || 'NEEDS_REVIEW'} (${body.routing_reason || 'no_reason'}).`;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  showResult(singleResult, 'Saving lead…');
  try {
    const response = await fetch('/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: sourceInput.value, raw_text: rawText.value }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || `Request failed (${response.status}).`);
    showResult(
      singleResult,
      `${body.duplicate ? 'Existing lead' : 'Saved lead'} ${body.lead_id}. ${extractionLabel(body)} ${enrichmentLabel(body)} ${routingLabel(body)}`,
      body.extraction_state === 'failed' ? 'error' : 'success'
    );
  } catch (error) {
    showResult(singleResult, error.message || 'Could not save this lead.', 'error');
  } finally {
    button.disabled = false;
  }
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileName.textContent = file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB` : 'Quoted commas and multiline text are supported.';
  uploadButton.disabled = !file;
  bulkSummary.textContent = '';
});

uploadButton.addEventListener('click', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  uploadButton.disabled = true;
  showResult(bulkSummary, 'Reading and saving rows sequentially…');
  resultsBody.replaceChildren();
  resultsTable.hidden = true;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('CSV must be 2 MB or smaller.');
    const response = await fetch('/api/bulk-ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
      body: await file.text(),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || `Request failed (${response.status}).`);
    for (const row of body.results) {
      const tr = document.createElement('tr');
      const line = document.createElement('td'); line.textContent = String(row.line);
      const status = document.createElement('td');
      status.textContent = row.status === 'duplicate' ? 'Duplicate' : row.status === 'saved' ? 'Saved' : 'Error';
      const detail = document.createElement('td');
      detail.textContent = row.lead_id
        ? `${row.duplicate ? 'Existing lead' : 'Lead'} ${row.lead_id}. ${extractionLabel(row)} ${enrichmentLabel(row)} ${routingLabel(row)}`
        : row.error?.message || 'Not recoverable';
      tr.append(line, status, detail);
      resultsBody.append(tr);
    }
    resultsTable.hidden = false;
    const recovery = body.recovery ? ` ${body.recovery}` : '';
    showResult(
      bulkSummary,
      `${body.saved_count} saved · ${body.duplicate_count || 0} duplicate · ${body.error_count} error(s).${recovery}`,
      body.error_count ? 'error' : 'success'
    );
  } catch (error) {
    showResult(bulkSummary, error.message || 'Could not import this CSV.', 'error');
  } finally {
    uploadButton.disabled = !fileInput.files?.length;
  }
});
