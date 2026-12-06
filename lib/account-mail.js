'use strict';

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const LOCAL_PART = /^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+\/=?^_`{|}~-]+)*$/i;

function isAddress(address) {
  if (typeof address !== 'string' || address.length > 254) return false;
  const parts = address.split('@');
  return parts.length === 2 && parts[0].length <= 64 && LOCAL_PART.test(parts[0]) &&
    parts[1].includes('.') && HOSTNAME.test(parts[1]);
}

const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function reviewLink(publicUrl){
  if(!publicUrl)return null;
  try{
    const url=new URL(publicUrl);
    return url.protocol==='https:'&&url.origin===publicUrl?new URL('/account/',url).href:null;
  }catch{return null;}
}
function signupMessage({username,email,publicUrl}){
  const link=reviewLink(publicUrl);
  const text=`A signup request is pending review.\n\nUsername: ${username}\nEmail: ${email}\n\nReview it in the QTopo admin interface.${link?'\n'+link:''}`;
  const html=`<!doctype html><html lang="en"><body style="margin:0;background:#f3f5f0;color:#173329;font-family:Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f0"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fff;border:1px solid #dce5dc;border-radius:12px">
  <tr><td style="padding:23px 28px;border-bottom:1px solid #e6ece6;color:#235b45;font-weight:bold;font-size:18px">QTopo</td></tr>
  <tr><td style="padding:26px 28px"><h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;color:#173329">New signup request</h1>
  <p style="margin:0 0 20px;line-height:1.5">Someone has requested a QTopo account. The request is waiting for your review.</p>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f7f3;border-radius:8px">
  <tr><td style="padding:13px 14px 5px"><strong>Username:</strong> ${escapeHtml(username)}</td></tr>
  <tr><td style="padding:5px 14px 13px;word-break:break-word"><strong>Email:</strong> ${escapeHtml(email)}</td></tr></table>
  ${link?`<p style="margin:22px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#235b45;color:#fff;text-decoration:none;border-radius:7px;padding:12px 17px;font-weight:bold">Review request</a></p>`:'<p style="margin:22px 0 0">Review it in the QTopo admin interface.</p>'}</td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #e6ece6;color:#53685e;font-size:12px">QTopo account notifications</td></tr>
  </table></td></tr></table></body></html>`;
  return {subject:'QTopo signup request',text,html};
}

function verificationMessage({token,publicUrl,invitation=false,reset=false,owner=false}){
  const origin=new URL(publicUrl);
  const loopback=['127.0.0.1','localhost','[::1]'].includes(origin.hostname);
  if(origin.origin!==publicUrl||(origin.protocol!=='https:'&&!(loopback&&origin.protocol==='http:'))||
    typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))throw new Error('Invalid verification link');
  const link=new URL('/account/#'+(owner?'recovery':reset?'reset':'verify')+'='+token,origin).href;
  const subject=owner?'Verify your QTopo recovery email':reset?'Reset your QTopo password':invitation?'You’re invited to QTopo':'Verify your QTopo email';
  const heading=owner?'Verify your recovery email':reset?'Reset your password':invitation?'You’re invited to QTopo':'Verify your email';
  const button=reset?'Reset password':invitation?'Accept invitation':'Verify email';
  const intro=owner?'The QTopo administrator requested to use this address for account recovery.':reset?'Someone requested a password reset for your QTopo account.':invitation
    ?'A QTopo administrator invited you to create an account. Use it to save your routes, waypoints and routing studies.'
    :'Finish creating your QTopo account to save your routes, waypoints and routing studies.';
  const expiry=invitation?'48 hours':'one hour';
  const ignore=owner?'If you didn’t request this, ignore this email. The recovery address won’t change.':reset?'If you didn’t request this change, ignore this email. Your password has not changed.':invitation?'If you weren’t expecting this invitation, you can ignore this email.':'If you didn’t request a QTopo account, you can ignore this email.';
  const nextStep=owner?'Open the link while signed in as administrator and confirm the address.':reset?'Open the link to choose a new password.':'Once you open the link, choose a username and password.';
  const text=`${intro}

${link}

${nextStep} The link expires in ${expiry} and works only once.

${ignore}`;
  const target=escapeHtml(link);
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${subject}</title></head>
  <body style="margin:0;background:#eef4ef;color:#18382c;font-family:Arial,sans-serif">
  <div style="display:none;max-height:0;overflow:hidden">${owner?'Confirm your QTopo recovery email.':reset?'A link to choose a new password.':'One step to save and revisit your QTopo routes, waypoints and studies.'}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef4ef"><tr><td align="center" style="padding:30px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fff;border:1px solid #dce5dc;border-radius:14px">
  <tr><td style="background:#204c39;color:#fff;padding:24px 28px;border-radius:14px 14px 0 0"><strong style="font-size:23px;letter-spacing:.02em">QTopo</strong><br><span style="display:inline-block;margin-top:6px;font-size:12px;letter-spacing:.1em;color:#e0efe4">MAPS &amp; ROUTING</span></td></tr>
  <tr><td style="padding:28px"><h1 style="margin:0 0 12px;font-size:25px;line-height:1.3;color:#18382c">${heading}</h1>
  <p style="margin:0 0 20px;font-size:16px;line-height:1.5">${intro} ${nextStep}</p>
  <p style="margin:0 0 18px"><a href="${target}" style="display:inline-block;background:#235b45;color:#fff;text-decoration:none;border-radius:8px;padding:13px 19px;font-weight:bold">${button}</a></p>
  <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#435d51">This link expires in ${expiry} and works only once.</p>
  <p style="margin:0;font-size:13px;line-height:1.5;color:#435d51">Button not working? Copy this address into your browser:<br><a href="${target}" style="color:#235b45;word-break:break-all">${target}</a></p></td></tr>
  <tr><td style="padding:17px 28px;border-top:1px solid #e6ece6;font-size:13px;line-height:1.5;color:#435d51">${ignore}</td></tr>
  </table></td></tr></table></body></html>`;
  return {subject,text,html};
}

function createAccountMailer(env = process.env, { createTransport, publicUrl = env.PUBLIC_URL } = {}) {
  const host = env.ACCOUNT_SMTP_HOST;
  if (!host) return null;
  if (host.length > 253 || !HOSTNAME.test(host)) {
    throw new Error('ACCOUNT_SMTP_HOST must be a hostname');
  }

  const portValue = env.ACCOUNT_SMTP_PORT || '465';
  const port = Number(portValue);
  if (!/^\d+$/.test(portValue) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('ACCOUNT_SMTP_PORT must be a valid port number');
  }

  const user = env.ACCOUNT_SMTP_USER;
  const pass = env.ACCOUNT_SMTP_PASS;
  if (Boolean(user) !== Boolean(pass)) {
    throw new Error('ACCOUNT_SMTP_USER and ACCOUNT_SMTP_PASS must be set together');
  }

  const from = env.ACCOUNT_SMTP_FROM;
  const to = env.ACCOUNT_NOTIFICATION_EMAIL;
  if (!isAddress(from)) throw new Error('ACCOUNT_SMTP_FROM must be a single email address');
  if (to && !isAddress(to)) throw new Error('ACCOUNT_NOTIFICATION_EMAIL must be a single email address');

  const secure = port === 465;
  let transport;
  try {
    const factory = createTransport || require('nodemailer').createTransport;
    transport = factory({
      host,
      port,
      secure,
      requireTLS: !secure,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      ...(user ? { auth: { user, pass } } : {}),
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      disableFileAccess: true,
      disableUrlAccess: true,
      logger: false,
      debug: false,
    });
  } catch {
    throw new Error('Could not configure signup notification transport');
  }

  async function sendAccountLink({email,token},{invitation=false,reset=false,owner=false}={}){
    if(!isAddress(email))throw new Error('Invalid verification address');
    try{
      const info=await transport.sendMail({
        from:{name:'QTopo',address:from},
        to:email,
        envelope:{from,to:[email]},
        ...verificationMessage({token,publicUrl,invitation,reset,owner}),
      });
      if(!info?.accepted?.length||info.rejected?.length)throw new Error();
    }catch{throw new Error(reset?'Could not send QTopo password reset email':invitation?'Could not send QTopo invitation email':'Could not send QTopo verification email');}
  }

  return {
    ...(to ? {async sendRequest({ username, email }) {
      if (typeof username !== 'string' || !username.trim() || username.length > 100 ||
          /[\p{C}\p{Zl}\p{Zp}]/u.test(username) || !isAddress(email)) {
        throw new Error('Invalid signup notification details');
      }
      try {
        const info = await transport.sendMail({
          from,
          to,
          envelope: { from, to: [to] },
          ...signupMessage({username,email,publicUrl}),
        });
        if (!info?.accepted?.length || info.rejected?.length) throw new Error();
      } catch {
        throw new Error('Could not send signup notification');
      }
    }} : {}),
    sendVerification(details){return sendAccountLink(details);},
    sendInvitation(details){return sendAccountLink(details,{invitation:true});},
    sendOwnerVerification(details){return sendAccountLink(details,{owner:true});},
    sendPasswordReset(details){return sendAccountLink(details,{reset:true});},
  };
}

module.exports = { createAccountMailer, signupMessage, verificationMessage, isAddress };
