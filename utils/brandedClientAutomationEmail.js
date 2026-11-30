import { automationBodyToHtml } from './automationEmailTemplate.js';
import { buildTscEmailFooter, buildTscEmailFooterText } from './tscEmailBranding.js';

// Keep the sender and review previews on the same branded email builder.
export function brandedClientAutomationEmail(email) {
  return {
    ...email,
    text: `${email.text}\n\n${buildTscEmailFooterText()}`,
    html: `<div style="margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111;"><div style="max-width:720px;margin:0;background:#fff;padding:0;"><p style="margin:0 0 20px;font-size:16px;line-height:1.7;">${automationBodyToHtml(email.text)}</p>${buildTscEmailFooter()}</div></div>`,
  };
}
