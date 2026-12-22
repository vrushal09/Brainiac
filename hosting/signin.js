// The Brainiac app opens this page in the browser. After Google (or GitHub) approves, the result is posted back to the
// app's server on this same computer. The address is always localhost: only the port comes from the link.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js';
import {
  getAuth, GithubAuthProvider, GoogleAuthProvider, linkWithPopup, reauthenticateWithPopup, signInWithPopup,
} from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js';

const query = new URLSearchParams(location.search);
const state = query.get('state');
const port = Number(query.get('port'));
const mobile = query.get('platform') === 'mobile';
const github = query.get('provider') === 'github';
const button = document.getElementById('go');
const problem = document.getElementById('problem');

function returnToApp(fields) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = `http://localhost:${port}/local/signin/callback`;
  for (const [name, value] of Object.entries({ state, ...fields })) {
    const input = Object.assign(document.createElement('input'), { type: 'hidden', name, value });
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

function returnToMobile(fields) {
  const hash = new URLSearchParams({ state, ...fields }).toString();
  const deepLink = `brainiac://auth#${hash}`;
  document.getElementById('intro').textContent = 'Signed in! Returning to Brainiac Mobile…';
  button.textContent = 'Open Brainiac Mobile';
  button.disabled = false;
  button.hidden = false;
  button.onclick = () => { location.href = deepLink; };
  location.replace(deepLink);
}

async function githubToken(user) {
  const provider = new GithubAuthProvider();
  provider.addScope('repo');
  const linked = user.providerData.some((p) => p.providerId === GithubAuthProvider.PROVIDER_ID);
  try {
    const result = linked ? await reauthenticateWithPopup(user, provider) : await linkWithPopup(user, provider);
    return GithubAuthProvider.credentialFromResult(result)?.accessToken;
  } catch (error) {
    // The GitHub account already belongs to another Firebase user: its token is still good for GitHub.
    const token = GithubAuthProvider.credentialFromError(error)?.accessToken;
    if (!token) throw error;
    return token;
  }
}

async function start() {
  // The link in an invitation email: there is nothing to do here but say where to go.
  if (query.get('invited')) {
    document.getElementById('intro').textContent = 'You have been invited. Open the Brainiac app and sign in with Google using the address this email came to.';
    return;
  }
  const validMobile = mobile && /^[A-Za-z0-9_-]{16,128}$/.test(state ?? '') && !github;
  const validDesktop = !mobile && !!state && Number.isInteger(port) && port >= 1 && port <= 65535;
  if (!validMobile && !validDesktop) {
    problem.textContent = 'Open this page from the Brainiac app.';
    return;
  }
  // Firebase Hosting serves the project's own settings here.
  const auth = getAuth(initializeApp(await (await fetch('/__/firebase/init.json')).json()));
  await auth.authStateReady();
  const label = () => { button.textContent = github && auth.currentUser ? 'Continue with GitHub' : 'Continue with Google'; };
  label();
  button.hidden = false;
  button.onclick = async () => {
    button.disabled = true;
    problem.textContent = '';
    try {
      // GitHub is linked to the signed-in Google account; each popup needs its own click.
      if (github && auth.currentUser) {
        const token = await githubToken(auth.currentUser);
        if (!token) throw new Error('GitHub did not return a token');
        returnToApp({ idToken: await auth.currentUser.getIdToken(), githubToken: token });
        return;
      }
      const result = await signInWithPopup(auth, new GoogleAuthProvider());
      const { user } = result;
      if (validMobile) {
        const cred = GoogleAuthProvider.credentialFromResult(result);
        if (!cred?.idToken && !cred?.accessToken) throw new Error('Google did not return a sign-in credential');
        returnToMobile({
          ...(cred.idToken ? { googleIdToken: cred.idToken } : {}),
          ...(cred.accessToken ? { googleAccessToken: cred.accessToken } : {}),
        });
        return;
      }
      // The refresh token lets the app on this computer keep working as you (team mode).
      if (!github) returnToApp({ idToken: await user.getIdToken(), refreshToken: user.refreshToken });
    } catch (error) {
      problem.textContent = error.message;
    }
    label();
    button.disabled = false;
  };
}

start().catch((error) => { problem.textContent = error.message; });
