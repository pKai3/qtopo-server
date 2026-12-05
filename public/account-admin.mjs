const panel = document.querySelector('#admin');
const nav = document.querySelector('#admin-link');
const notice = document.querySelector('#admin-notice');
const inviteBox = document.querySelector('#new-invite');
const inviteLink = document.querySelector('#invite-link');
const manualForm = document.querySelector('#manual-invite');
const lists = ['requests','invites','users'];
let generation = 0, active = false, busy = false, users = [], invites = [];

const announce = (text, error = false) => {
  notice.textContent = text;
  notice.dataset.error = String(error);
};
const list = id => document.querySelector('#admin-' + id);
const clearInvite = () => { inviteBox.hidden = true; inviteLink.value = ''; };
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};
async function request(action = '', body) {
  const resp = await fetch('/api/account/admin' + (action ? '/' + action : ''), body ? {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  } : {cache:'no-store'});
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || 'Could not update accounts.');
  return data;
}
function row(primary, description, actions) {
  const item = element('li', '', 'account-row');
  const label = element('div', '', 'account-person');
  label.append(element('strong', primary), element('small', description));
  const controls = element('div', '', 'account-actions');
  for (const [name, fn, style] of actions) {
    const button = element('button', name, style);
    button.type = 'button';
    button.addEventListener('click', fn);
    controls.append(button);
  }
  item.append(label,controls);
  return item;
}
const render = (id, rows, none) => list(id).replaceChildren(...(rows.length ? rows : [element('li', none)]));
const time = t => new Date(t).toLocaleString(undefined, {dateStyle:'medium',timeStyle:'short'});
async function run(fn) {
  if (!active || busy) return;
  const current = generation;
  const valid = () => active && generation === current;
  busy = true;
  panel.setAttribute('aria-busy','true');
  try { await fn(valid); }
  catch (err) { if (valid()) announce(err.message || 'Could not reach QTopo.', true); }
  finally { if (generation === current) { busy = false; panel.removeAttribute('aria-busy'); } }
}
async function refresh(valid) {
  const data = await request();
  if (!valid()) return;
  users = data.users;
  invites = data.invites;
  render('requests', data.requests.map(r => row(r.username, r.email + ' · ' + time(r.created), [
    [invites.some(i => i.username === r.username) ? 'Replace invite' : 'Create invite', () => issue(r.username)],
    ['Dismiss request', () => change('dismiss', {id:r.id}, 'Request dismissed.'), 'secondary']
  ])), 'No pending signup requests.');
  render('invites', invites.map(i => row(i.username, 'Expires ' + time(i.expires), [
    ['Cancel invite', () => change('cancel', {username:i.username}, 'Invite cancelled.'), 'secondary']
  ])), 'No outstanding invites.');
  render('users', users.map(u => row(u.username, u.admin ? 'Owner' : u.disabled ? 'Disabled' : 'Active',
    u.admin ? [] : [
      [u.disabled ? 'Reinvite' : 'Reset password', () => issue(u.username), 'secondary'],
      ...(!u.disabled ? [['Disable', () => {
        if (window.confirm('Disable ' + u.username + ' and sign them out?'))
          change('revoke', {username:u.username}, 'Account disabled.');
      }, 'danger']] : [])
    ]
  )), 'No accounts yet.');
}
function issue(username) {
  const normalized = username.trim().toLowerCase();
  if (users.some(u=>u.username===normalized && !u.disabled) &&
      !window.confirm('Create a password reset invitation for ' + normalized + '? Share it only with that account holder.')) return;
  if (invites.some(i=>i.username===normalized) &&
      !window.confirm('Replace the outstanding invite for ' + normalized + '? The previous link will stop working.')) return;
  run(async valid => {
    const data = await request('invite',{username:normalized});
    if (!valid()) return;
    inviteLink.value = data.inviteUrl;
    inviteBox.hidden = false;
    inviteLink.focus();
    inviteLink.select();
    announce('Invite created for ' + normalized + '.');
    await refresh(valid);
  });
}
function change(action, body, done) {
  run(async valid => {
    await request(action, body);
    if (!valid()) return;
    clearInvite();
    announce(done);
    await refresh(valid);
  });
}
manualForm.addEventListener('submit',event=>{
  event.preventDefault();
  issue(new FormData(manualForm).get('username'));
});
document.querySelector('#admin-refresh').addEventListener('click',()=>run(async valid=>{
  await refresh(valid);
  if (valid()) announce('');
}));
document.querySelector('#copy-invite').addEventListener('click',async()=>{
  try { await navigator.clipboard.writeText(inviteLink.value); announce('Invite link copied.'); }
  catch { inviteLink.focus(); inviteLink.select(); announce('Link selected. Copy it to share.'); }
});
inviteLink.addEventListener('focus',()=>inviteLink.select());
export function showAccountAdmin(isOwner) {
  generation++;
  active = isOwner;
  busy = false;
  panel.removeAttribute('aria-busy');
  panel.hidden = nav.hidden = !isOwner;
  clearInvite();
  announce('');
  manualForm.reset();
  users = [];
  invites = [];
  for (const id of lists) list(id).replaceChildren();
  if (isOwner) run(refresh);
}
