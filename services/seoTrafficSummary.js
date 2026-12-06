// Property totals and page totals use their own Search Console requests. Never
// derive either from query rows, which omit anonymised and lower-volume queries.
export const trafficMetric = (row = {}) => ({
  clicks: Number(row.clicks || 0), impressions: Number(row.impressions || 0),
  ctr: Number(row.ctr || 0), position: row.position == null ? null : Number(row.position),
});
export const buildLandingPageRows = (current = [], previous = []) => {
  const before = new Map(previous.map(row => [row.keys?.[0], row]));
  const urls = [...new Set([...current, ...previous].map(row => row.keys?.[0]).filter(Boolean))];
  const now = new Map(current.map(row => [row.keys?.[0], row]));
  return urls.filter(value => {
    try { const url = new URL(value); return url.hostname === 'thesupremecollective.co.uk' && !url.search && /^\/(?:wedding-bands-|act\/|blog\/|funk-soul-wedding-bands|uk-garage-wedding-bands)/.test(url.pathname); }
    catch { return false; }
  }).map(url => ({ url, ...trafficMetric(now.get(url)), previous: trafficMetric(before.get(url)) }))
    .sort((a,b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 25);
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const metricRows = (now, before, includePosition = true) => [
  ['Clicks', now.clicks, before?.clicks], ['Impressions', now.impressions, before?.impressions],
  ['CTR', `${(now.ctr*100).toFixed(1)}%`, before ? `${(before.ctr*100).toFixed(1)}%` : null],
  ...(includePosition ? [['Average position', now.position?.toFixed(1) ?? '—', before?.position?.toFixed(1) ?? '—']] : []),
].map(([label, value, old]) => `<tr><th style="text-align:left;padding:6px">${label}</th><td>${escape(old ?? '—')}</td><td>${escape(value)}</td></tr>`).join('');
export const renderTrafficSummary = snapshot => {
  const report = snapshot.organicSummary;
  const googleAi = snapshot.googleAiTraffic;
  const property = encodeURIComponent(snapshot.propertyUrl);
  let html = '<h2>Whole-property Google search</h2>';
  if (report?.status === 'complete') html += `<table style="width:100%;text-align:left"><thead><tr><th>Measure</th><th>Previous month</th><th>Reporting month</th></tr></thead><tbody>${metricRows(report.current,report.previous)}</tbody></table><p>Whole-property web totals include brand searches, legacy URLs and musician/admin destinations. They are not bookings or a sum of the keyword watchlist. Months may contain different numbers of days.</p>`;
  else html += '<p>Whole-property totals unavailable for this snapshot; no zero traffic has been inferred.</p>';
  html += '<h2>Landing-page progress</h2>';
  if (report?.status === 'complete') html += `<p>Up to 25 artist, county, genre and article URLs, ordered by clicks then impressions. Each URL is reported separately; historical slash variants may both appear.</p><table style="width:100%;text-align:left"><thead><tr><th>Page</th><th>Clicks previous → current</th><th>Impressions previous → current</th></tr></thead><tbody>${(report.pages||[]).map(row => `<tr><td style="padding:6px"><a href="${escape(row.url)}">${escape(new URL(row.url).pathname)}</a></td><td>${row.previous.clicks} → ${row.clicks}</td><td>${row.previous.impressions} → ${row.impressions}</td></tr>`).join('')}</tbody></table>`;
  else html += '<p>Page-level results unavailable for this snapshot.</p>';
  html += '<h2>Measured Google generative-AI traffic</h2>';
  if (googleAi?.current) html += `<table style="width:100%;text-align:left"><thead><tr><th>Measure</th><th>Previous month</th><th>Reporting month</th></tr></thead><tbody>${metricRows(googleAi.current,googleAi.previous,false)}</tbody></table><p>Source: verified monthly Search Console generative-AI report, imported ${escape(googleAi.importedAt ? new Date(googleAi.importedAt).toISOString().slice(0,10) : 'date unavailable')}. These are Google clicks and impressions, separate from sampled answers and ChatGPT. Do not add them to web totals or treat them as conversions.</p>`;
  else html += `<p>Awaiting this month's verified Search Console generative-AI report. No zero traffic has been inferred. Google's documented Search Analytics API does not currently expose a dedicated generative-AI report type; these figures require a verified monthly import.</p>`;
  return html + `<p><a href="https://search.google.com/search-console/performance/search-analytics/ai?resource_id=${property}">Open Google's measured AI traffic report</a></p><p>Enquiries and bookings are not inferred from clicks or mentions. Use verified enquiry attribution for conversion reporting.</p>`;
};
