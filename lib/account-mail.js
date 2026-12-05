'use strict';

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const LOCAL_PART = /^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+\/=?^_`{|}~-]+)*$/i;

function isAddress(address) {
  if (typeof address !== 'string' || address.length > 254) return false;
  const parts = address.split('@');
  return parts.length === 2 && parts[0].length <= 64 && LOCAL_PART.test(parts[0]) &&
    parts[1].includes('.') && HOSTNAME.test(parts[1]);
}

function createAccountMailer(env = process.env, { createTransport } = {}) {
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
  if (!isAddress(to)) throw new Error('ACCOUNT_NOTIFICATION_EMAIL must be a single email address');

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

  return {
    async sendRequest({ username, email }) {
      if (typeof username !== 'string' || !username.trim() || username.length > 100 ||
          /[\p{C}\p{Zl}\p{Zp}]/u.test(username) || !isAddress(email)) {
        throw new Error('Invalid signup notification details');
      }
      try {
        const info = await transport.sendMail({
          from,
          to,
          envelope: { from, to: [to] },
          subject: 'QTopo signup request',
          text: `A signup request is pending review.\n\nUsername: ${username}\nEmail: ${email}\n\nReview it in the QTopo admin interface.`,
        });
        if (!info?.accepted?.length || info.rejected?.length) throw new Error();
      } catch {
        throw new Error('Could not send signup notification');
      }
    },
  };
}

module.exports = { createAccountMailer };
