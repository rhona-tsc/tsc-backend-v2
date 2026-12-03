import crypto from 'node:crypto';
import ActPreSubmission from '../models/ActPreSubmissionModel.js';
import sendEmail from '../utils/sendEmail.js';
import { buildTscEmailFooter, buildTscEmailFooterText, escapeEmailHtml } from '../utils/tscEmailBranding.js';

export const DEFAULT_VIDEO_REVISION_NOTE = 'We couldn’t open one or more of the video links in your pre-submission.';
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const hash = token => crypto.createHash('sha256').update(token).digest('hex');
const validToken = token => /^[a-f0-9]{64}$/.test(String(token || ''));
const currentLinks = row => [row.videoLink1, row.videoLink2, row.videoLink3].map(value => String(value || '').trim()).filter(Boolean);
const recipient = row => {
  const email = [row.bandLeaderEmail, row.musicianEmail].map(value => String(value || '').trim())
    .find(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
  if (!email) fail('No valid band leader or submitter email is recorded. Please update their contact details first.');
  return email;
};
const noteText = note => {
  const value = String(note || DEFAULT_VIDEO_REVISION_NOTE).trim();
  if (!value || value.length > 1000) fail('Please keep the explanation between 1 and 1,000 characters.');
  return value;
};
const summary = row => ({ status: row.videoRevision?.status, requestedAt: row.videoRevision?.requestedAt,
  receivedAt: row.videoRevision?.receivedAt, recipient: row.videoRevision?.recipient, deliveryState: row.videoRevision?.deliveryState,
  note: row.videoRevision?.note });

export function replacementVideoLinks(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 3) fail('Provide between one and three working video links.');
  const links = values.map(value => {
    if (typeof value !== 'string' || value.length > 2048) fail('Each video link must be a complete web address, up to 2,048 characters.');
    try {
      const url = new URL(value.trim());
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error();
      return url.href;
    } catch { fail('Use a complete video link starting with https:// or http://.'); }
  });
  if (new Set(links).size !== links.length) fail('Please remove duplicate video links.');
  return links;
}

export function buildActVideoRevisionMessage(row, note, link = '[Your personal resubmission link]') {
  const name = String(row.bandLeaderName || row.musicianName || 'there').trim();
  const actName = String(row.actName || 'your act').trim();
  const paragraphs = [
    `Hi ${name},`,
    `Thank you for submitting ${actName} to The Supreme Collective.`,
    noteText(note),
    'If you would still like your act to be considered, please send working replacement video links using the link below.',
    'Please check that the videos can be watched without signing in or requesting permission. Public or unlisted YouTube or Vimeo links work well.',
    'Your submission will stay open for consideration. We’ll review it once the updated links come through.',
  ];
  const subject = `New video link needed for ${actName} — The Supreme Collective`.replace(/[\r\n]+/g, ' ').slice(0, 200);
  const text = [...paragraphs, `Send replacement video links:\n${link}`, 'The link is valid for 30 days. If you need help, just reply to this email.',
    'Warmest wishes,\nThe Supreme Collective', buildTscEmailFooterText()].join('\n\n');
  const html = `<div style="background:#f3f4f6;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#111"><div style="max-width:640px;margin:auto;background:#fff;border-radius:18px;overflow:hidden"><div style="background:#111;color:#fff;padding:24px"><p style="color:#ff8585;font-size:12px;letter-spacing:2px">THE SUPREME COLLECTIVE</p><h1 style="font-size:26px">Please update your video link</h1></div><div style="padding:24px">${paragraphs.map(value => `<p style="font-size:15px;line-height:1.7">${escapeEmailHtml(value).replace(/\n/g, '<br>')}</p>`).join('')}<p style="margin:24px 0"><a href="${escapeEmailHtml(link)}" style="display:inline-block;background:#ff6667;color:#111;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Send replacement video links</a></p><p style="font-size:13px;line-height:1.7">The link is valid for 30 days. If you need help, just reply to this email.</p><p>Warmest wishes,<br>The Supreme Collective</p>${buildTscEmailFooter({audience:'musician'})}</div></div></div>`;
  return { to: recipient(row), subject, text, html };
}

export function createActVideoRevisionService({ model = ActPreSubmission, mailer = sendEmail, now = () => new Date(),
  makeToken = () => crypto.randomBytes(32).toString('hex'), adminOrigin = process.env.ADMIN_ORIGIN || 'https://admin.thesupremecollective.co.uk' } = {}) {
  const load = async id => {
    const row = await model.findById(id).select('+videoRevision.tokenHash +videoRevision.expiresAt').lean();
    if (!row) fail('Submission not found.', 404);
    if (row.status !== 'pending') fail('Only an open pre-submission can receive a replacement video request.', 409);
    return row;
  };
  const preview = async (id, note) => {
    const row = await load(id);
    const email = buildActVideoRevisionMessage(row, note);
    return { to: email.to, subject: email.subject, text: email.text };
  };
  const request = async (id, { note, requestId, expectedRecipient }) => {
    if (!/^[a-zA-Z0-9_-]{16,80}$/.test(String(requestId || ''))) fail('A valid email request reference is required. Reopen the email preview and try again.');
    const row = await load(id);
    if (row.videoRevision?.requestId === requestId && row.videoRevision?.deliveryState === 'sent') return { alreadySent: true, videoRevision: summary(row) };
    const emailTo = recipient(row);
    if (expectedRecipient !== emailTo) fail('The recipient has changed. Reopen the email preview before sending.', 409);
    const noteValue = noteText(note);
    const time = now();
    const previous = row.videoRevision;
    if (previous?.requestedAt && time - new Date(previous.requestedAt) < 5 * 60 * 1000
      && ['sending', 'sent'].includes(previous.deliveryState) && previous.status === 'awaiting') {
      fail('A replacement link request was already sent or is sending. Please wait five minutes before sending another.', 409);
    }
    const token = makeToken();
    if (!validToken(token)) throw new Error('Could not create the resubmission link.');
    const revision = { status: 'awaiting', requestId, deliveryState: 'sending', recipient: emailTo, note: noteValue,
      requestedAt: time, expiresAt: new Date(time.getTime() + 30 * 86400000), tokenHash: hash(token),
      requestCount: Number(previous?.requestCount || 0) + 1 };
    const filter = { _id: id, status: 'pending', 'videoRevision.requestId': previous?.requestId || { $exists: false } };
    const claimed = await model.findOneAndUpdate(filter, { $set: { videoRevision: revision } }, { new: true });
    if (!claimed) fail('The submission changed. Refresh it before sending.', 409);
    const link = new URL('/act-video-resubmission', adminOrigin);
    link.searchParams.set('request', token);
    try {
      const email = buildActVideoRevisionMessage(row, noteValue, link.href);
      const result = await mailer({ ...email, from: String(process.env.ACT_SUBMISSIONS_FROM || '').trim() || undefined,
        replyTo: process.env.ACT_SUBMISSIONS_REPLY_TO || process.env.SMTP_REPLY_TO || 'hello@thesupremecollective.co.uk' });
      if (!result?.ok) throw new Error('The email could not be sent. Please try again.');
    } catch (error) {
      // Keep any earlier working request when a resend fails; never erase newly received videos.
      await model.updateOne({ _id: id, 'videoRevision.requestId': requestId, 'videoRevision.status': 'awaiting' }, { $set: {
        videoRevision: { ...(previous || {}), status: previous?.status || 'none', requestId, deliveryState: 'failed', lastError: 'Email delivery failed. Please retry.' },
      } });
      throw Object.assign(new Error('The email could not be sent. Please try again.'), { status: 502 });
    }
    // If recording SMTP success fails, retain the valid link already sent. A retry
    // must never restore an older token after the provider accepted this email.
    await model.updateOne({ _id: id, 'videoRevision.requestId': requestId }, { $set: { 'videoRevision.deliveryState': 'sent', 'videoRevision.lastError': '' } });
    return { videoRevision: { ...summary({videoRevision:revision}), deliveryState: 'sent' } };
  };
  const tokenFilter = token => {
    if (!validToken(token)) fail('This resubmission link is invalid or has expired. Please reply to the email for help.', 410);
    return { status: 'pending', 'videoRevision.status': 'awaiting', 'videoRevision.tokenHash': hash(token), 'videoRevision.expiresAt': { $gt: now() } };
  };
  const get = async token => {
    const row = await model.findOne(tokenFilter(token)).select('actName videoLink1 videoLink2 videoLink3').lean();
    if (!row) fail('This request is closed, completed or expired. Please reply to the email for help.', 410);
    return { actName: row.actName, videoLinks: currentLinks(row) };
  };
  const submit = async (token, values) => {
    const filter = tokenFilter(token);
    const links = replacementVideoLinks(values);
    const row = await model.findOne(filter).select('videoLink1 videoLink2 videoLink3 videoRevision.requestId').lean();
    if (!row) fail('This request is closed, completed or expired. Please reply to the email for help.', 410);
    const oldLinks = currentLinks(row);
    const normalOld = oldLinks.map(value => { try { return new URL(value).href; } catch { return value; } });
    if (JSON.stringify(normalOld) === JSON.stringify(links)) fail('Please replace or remove the link that was not working before resubmitting.');
    const time = now();
    const updated = await model.findOneAndUpdate({ ...filter, 'videoRevision.requestId': row.videoRevision.requestId }, {
      $set: { videoLink1: links[0], videoLink2: links[1] || '', videoLink3: links[2] || '', 'videoRevision.status': 'received', 'videoRevision.receivedAt': time },
      $unset: { 'videoRevision.tokenHash': '', 'videoRevision.expiresAt': '', musicianTransfer: '' },
      $push: { videoLinkHistory: { links: oldLinks, replacedAt: time, requestId: row.videoRevision.requestId } },
    }, { new: true, runValidators: true });
    if (!updated) fail('This request has already been completed or closed. Please reply to the email for help.', 410);
    return { received: true };
  };
  return { preview, request, get, submit };
}
