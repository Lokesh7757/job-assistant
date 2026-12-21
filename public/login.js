(async () => {
  const form = document.getElementById('loginForm');
  const errorBox = document.getElementById('loginError');
  const submitBtn = document.getElementById('loginSubmitBtn');

  try {
    const check = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (check.ok) {
      window.location.replace('/');
      return;
    }
  } catch {}

  form?.addEventListener('submit', async event => {
    event.preventDefault();
    errorBox.classList.add('hidden');
    errorBox.textContent = '';

    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;
    if (!username || !password) {
      errorBox.textContent = 'Enter both username and password.';
      errorBox.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in…';
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errorBox.textContent = data.error || 'Invalid username or password.';
        errorBox.classList.remove('hidden');
        return;
      }
      window.location.replace('/');
    } catch {
      errorBox.textContent = 'Unable to sign in right now. Please try again.';
      errorBox.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In';
    }
  });
})();
