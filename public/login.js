const $ = (s) => document.getElementById(s);
const t = window.t || ((ml, en) => en);
const form = $('loginForm');
const err = $('err');
const go = $('go');

let inviteNeeded = false;
const mode = () => document.querySelector('input[name=authMode]:checked').value;

function applyMode() {
  const register = mode() === 'register';
  $('name').hidden = !register;
  $('invite').hidden = !register || !inviteNeeded;
  $('planPick').hidden = !register;
  $('forgot').hidden = register;
  $('password').autocomplete = register ? 'new-password' : 'current-password';
  $('password').placeholder = register ? t('Password (8+ അക്ഷരം)', 'Password (8+ characters)') : 'Password';
  go.textContent = register ? 'Create account' : 'Login';
  $('hint').hidden = !register || !$('hint').textContent;
  err.textContent = '';
}

document.querySelectorAll('input[name=authMode]').forEach((r) => r.addEventListener('change', applyMode));

// First visit ever: nobody has an account yet, so start on "Create account".
fetch('/api/auth-info')
  .then((r) => r.json())
  .then((info) => {
    inviteNeeded = Boolean(info.inviteRequired);
    $('hint').textContent = info.firstUser
      ? t('ആദ്യത്തെ account ആണ് (owner). പഴയ app-ലെ channels-ഉം posts-ഉം ഇതിലേക്ക് മാറും.', 'This is the first account (owner). Channels and posts from the old app move here.')
      : inviteNeeded
        ? t('Team-ലെ ആളുകൾക്ക് owner തരുന്ന invite code വേണം.', 'New accounts need the invite code from the owner.')
        : '';
    // Links from the home page: /login.html?mode=register&plan=pro
    const q = new URLSearchParams(location.search);
    if (info.firstUser || q.get('mode') === 'register') {
      document.querySelector('input[name=authMode][value=register]').checked = true;
    }
    const wanted = document.querySelector(`input[name=plan][value="${CSS.escape(q.get('plan') || '')}"]`);
    if (wanted) wanted.checked = true;
    applyMode();
  })
  .catch(applyMode);

$('toggle').addEventListener('click', () => {
  $('password').type = $('password').type === 'password' ? 'text' : 'password';
  $('password').focus();
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  err.textContent = '';
  const register = mode() === 'register';
  const label = go.textContent;
  go.disabled = true;
  go.textContent = register ? 'Creating…' : 'Checking…';
  try {
    const body = { email: $('email').value.trim(), password: $('password').value };
    const plan = document.querySelector('input[name=plan]:checked')?.value || 'trial';
    if (register) Object.assign(body, { name: $('name').value.trim(), invite: $('invite').value, plan });
    const res = await fetch(register ? '/api/register' : '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Something went wrong');
    go.textContent = 'Welcome ✓';
    const next = new URLSearchParams(location.search).get('next');
    // A paid plan chosen at sign-up opens the Plan page to pay; the trial goes straight to channels.
    location.replace(next && next.startsWith('/') && !next.startsWith('//') ? next : register ? (plan !== 'trial' ? `/#plan/${plan}` : '/#channels') : '/');
  } catch (ex) {
    err.textContent = ex.message;
    form.classList.remove('shake');
    void form.offsetWidth;
    form.classList.add('shake');
    go.disabled = false;
    go.textContent = label;
  }
});
