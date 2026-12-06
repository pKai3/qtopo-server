'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createAccountMailer } = require('../lib/account-mail');

const configured = {
  ACCOUNT_SMTP_HOST: 'smtp.example.com',
  ACCOUNT_SMTP_FROM: 'qtopo@example.com',
  ACCOUNT_NOTIFICATION_EMAIL: 'owner@example.com',
};

function setup(overrides = {}, sendMail = async () => ({ accepted: [configured.ACCOUNT_NOTIFICATION_EMAIL], rejected: [] })) {
  const capture = { sent: [] };
  capture.mailer = createAccountMailer({ ...configured, ...overrides }, {
    createTransport(options) {
      capture.options = options;
      return {
        async sendMail(message) {
          capture.sent.push(message);
          return sendMail(message);
        },
      };
    },
  });
  return capture;
}

test('signup notifications are disabled unless an SMTP host is configured', () => {
  assert.equal(createAccountMailer({}, { createTransport: () => assert.fail('unexpected SMTP transport') }), null);
});

test('defaults to certificate-verified implicit TLS and emails only the configured owner', async () => {
  const { mailer, options, sent } = setup();
  assert.equal(options.host, configured.ACCOUNT_SMTP_HOST);
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  assert.equal(options.requireTLS, false);
  assert.deepEqual(options.tls, { rejectUnauthorized: true, minVersion: 'TLSv1.2' });
  assert.equal(options.auth, undefined);
  assert.equal(options.disableFileAccess, true);
  assert.equal(options.disableUrlAccess, true);
  assert.equal(options.logger, false);
  assert.equal(options.debug, false);

  await mailer.sendRequest({ username: 'new_hiker', email: 'hiker@example.org', to: 'attacker@example.org' });
  const [{html,...plain}]=sent;
  assert.match(html,/<h1[^>]*>New signup request<\/h1>/);
  assert.deepEqual([plain], [{
    from: configured.ACCOUNT_SMTP_FROM,
    to: configured.ACCOUNT_NOTIFICATION_EMAIL,
    envelope: { from: configured.ACCOUNT_SMTP_FROM, to: [configured.ACCOUNT_NOTIFICATION_EMAIL] },
    subject: 'QTopo signup request',
    text: 'A signup request is pending review.\n\nUsername: new_hiker\nEmail: hiker@example.org\n\nReview it in the QTopo admin interface.',
  }]);
});

test('requires verified STARTTLS on non-465 ports and supports paired credentials', () => {
  const { options } = setup({
    ACCOUNT_SMTP_PORT: '587',
    ACCOUNT_SMTP_USER: 'username',
    ACCOUNT_SMTP_PASS: ' pass ',
  });
  assert.equal(options.port, 587);
  assert.equal(options.secure, false);
  assert.equal(options.requireTLS, true);
  assert.equal(options.tls.rejectUnauthorized, true);
  assert.deepEqual(options.auth, { user: 'username', pass: ' pass ' });
});

test('rejects invalid SMTP settings without printing their values', () => {
  for (const [overrides, expected] of [
    [{ ACCOUNT_SMTP_HOST: 'smtp://smtp.example.com' }, /ACCOUNT_SMTP_HOST/],
    [{ ACCOUNT_SMTP_PORT: '465xyz' }, /ACCOUNT_SMTP_PORT/],
    [{ ACCOUNT_SMTP_PORT: '65536' }, /ACCOUNT_SMTP_PORT/],
    [{ ACCOUNT_SMTP_USER: 'testuser' }, /ACCOUNT_SMTP_USER/],
    [{ ACCOUNT_SMTP_PASS: 'testpass' }, /ACCOUNT_SMTP_PASS/],
    [{ ACCOUNT_SMTP_FROM: 'From <qtopo@example.com>' }, /ACCOUNT_SMTP_FROM/],
    [{ ACCOUNT_NOTIFICATION_EMAIL: 'owner@example.com,other@example.com' }, /ACCOUNT_NOTIFICATION_EMAIL/],
    [{ ACCOUNT_NOTIFICATION_EMAIL: 'owner@example.com\n' }, /ACCOUNT_NOTIFICATION_EMAIL/],
    [{ ACCOUNT_NOTIFICATION_EMAIL: 'owner@example.com\r\nBcc: other@example.com' }, /ACCOUNT_NOTIFICATION_EMAIL/],
  ]) {
    assert.throws(() => setup(overrides), (error) => {
      assert.match(error.message, expected);
      assert.ok(!error.message.includes('example.com'));
      assert.ok(!error.message.includes('testpass'));
      return true;
    });
  }
});

test('customer verification needs no owner recipient and sends an origin-bound token only to the applicant',async()=>{
  const {mailer,sent}=setup({ACCOUNT_NOTIFICATION_EMAIL:'',PUBLIC_URL:'https://maps.example.test'},async()=>({accepted:['new@example.test']}));
  const token='a'.repeat(43),url='https://maps.example.test/account/#verify='+token;
  assert.equal(mailer.sendRequest,undefined);
  await mailer.sendVerification({email:'new@example.test',token,publicUrl:'https://other.example.test',to:'other@example.test'});
  assert.equal(sent.length,1);
  const msg=sent[0];
  assert.deepEqual(msg.from,{name:'QTopo',address:configured.ACCOUNT_SMTP_FROM});
  assert.deepEqual(msg.envelope.to,['new@example.test']);
  assert.equal(msg.to,'new@example.test');
  assert.equal(msg.subject,'Verify your QTopo email');
  assert.ok(msg.text.includes(url));
  assert.match(msg.html,/<h1[^>]*>Verify your email<\/h1>/);
  assert.ok(msg.html.includes('href="'+url+'"'));
  assert.ok(!msg.html.includes('other.example.test'));
  await assert.rejects(mailer.sendVerification({email:'someone@example.test\r\nbcc:other@example.test',token}),/Invalid verification address/);
  await assert.rejects(mailer.sendVerification({email:'someone@example.test',token:'bad-token'}),/Could not send QTopo verification email/);
  assert.equal(sent.length,1);
});

test('rejects line breaks and malformed applicant data before contacting SMTP', async () => {
  const { mailer, sent } = setup();
  await assert.rejects(mailer.sendRequest({ username: 'user\nX: content', email: 'u@example.com' }), /Invalid signup notification details/);
  await assert.rejects(mailer.sendRequest({ username: 'user', email: 'u@example.com,bcc@example.com' }), /Invalid signup notification details/);
  await assert.rejects(mailer.sendRequest({ username: 'user', email: 'u@example.com\n' }), /Invalid signup notification details/);
  assert.equal(sent.length, 0);
});

test('does not expose underlying errors, rejections or credentials', async () => {
  for (const sendMail of [
    async () => { throw new Error('SMTP credentials here should not be logged'); },
    async () => ({ accepted: [], rejected: [configured.ACCOUNT_NOTIFICATION_EMAIL] }),
  ]) {
    const { mailer } = setup({}, sendMail);
    await assert.rejects(mailer.sendRequest({ username: 'user', email: 'u@example.com' }), {
      message: 'Could not send signup notification',
    });
  }
  assert.throws(() => createAccountMailer(configured, {
    createTransport: () => { throw new Error('do not log'); },
  }), { message: 'Could not configure signup notification transport' });
});

test('signup HTML escapes the applicant and links only to the configured HTTPS account page',()=>{
  const {signupMessage}=require('../lib/account-mail');
  const opts={username:'<b>A & B</b>',email:'owner@example.com'};
  const msg=signupMessage({...opts,publicUrl:'https://maps.example'});
  assert.match(msg.html,/href="https:\/\/maps\.example\/account\/"/);
  assert.match(msg.html,/&lt;b&gt;A &amp; B&lt;\/b&gt;/);
  assert.ok(!msg.html.includes('<b>A'));
  assert.match(msg.text,/https:\/\/maps\.example\/account\//);
  assert.ok(!signupMessage({...opts,publicUrl:'http://127.0.0.1:8797'}).html.includes('href='));
});

test('administrator invitation uses the configured QTopo origin and the invited address only',async()=>{
  const {mailer,sent}=setup({PUBLIC_URL:'https://maps.example.test'},async()=>({accepted:['invitee@example.test']}));
  const token='b'.repeat(43);
  await mailer.sendInvitation({email:'invitee@example.test',token,publicUrl:'https://other.example.test'});
  const msg=sent[0],url='https://maps.example.test/account/#verify='+token;
  assert.deepEqual(msg.envelope.to,['invitee@example.test']);
  assert.match(msg.subject,/invited to QTopo/);
  assert.match(msg.text,/48 hours/);
  assert.ok(msg.text.includes(url));
  assert.ok(msg.html.includes('href="'+url+'"'));
  assert.match(msg.html,/>Accept invitation<\/a>/);
  assert.ok(!msg.html.includes('other.example.test'));
});
