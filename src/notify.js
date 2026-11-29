// Email alerts through Resend (https://resend.com). Needs RESEND_API_KEY; NOTIFY_FROM is the sender
// (default: Resend's test sender, which can only mail the Resend account's own address).
export const notifyConfigured = () => Boolean(process.env.RESEND_API_KEY);

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export async function sendEmail(to, subject, lines, link) {
  if (!notifyConfigured()) throw new Error('Email alerts are off: add RESEND_API_KEY in Vercel settings.');
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1c1a18">
    ${lines.map((l) => `<p style="margin:0 0 10px">${esc(l)}</p>`).join('')}
    ${link ? `<p style="margin:18px 0 0"><a href="${esc(link)}" style="background:#8b5cf6;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none;font-weight:600">Open One Upload</a></p>` : ''}
    <p style="margin:22px 0 0;color:#888;font-size:12px">One Upload alerts · turn them off on the Channels page.</p></div>`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.NOTIFY_FROM || 'One Upload <onboarding@resend.dev>', to: [to], subject, html, text: lines.join('\n') }),
  });
  if (!res.ok) throw new Error(`Email could not be sent (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// A full HTML email (used for the monthly client report).
export async function sendHtmlEmail(to, subject, html, text) {
  if (!notifyConfigured()) throw new Error('Email is not set up: add RESEND_API_KEY in Vercel settings.');
  const list = (Array.isArray(to) ? to : [to]).filter(Boolean);
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.NOTIFY_FROM || 'One Upload <onboarding@resend.dev>', to: list, subject, html, text }),
  });
  if (!res.ok) throw new Error(`Email could not be sent (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.json();
}
