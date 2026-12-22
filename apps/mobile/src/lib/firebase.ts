import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { initializeApp, type FirebaseOptions } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  signInWithCredential,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  initializeFirestore,
  persistentLocalCache,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { isNative } from './native';

/** Brainiac's built-in Firebase project (mirrors server/src/cloud/config.ts). */
export const BUILT_IN_FIREBASE = {
  apiKey: 'AIzaSyCVHYZQiGSwC5LepSrNa50HKhV6TBWMaOM',
  authDomain: 'lockify-72a3a.firebaseapp.com',
  projectId: 'lockify-72a3a',
  appId: '1:998917943156:web:f7797e5ac163c0084f0621',
} as const satisfies FirebaseOptions;

const CUSTOM_FIREBASE_KEY = 'yg.mobile.firebase';
const OAUTH_STATE_KEY = 'yg.mobile.oauth_state';

export interface CustomFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
}

export function readCustomFirebaseConfig(): CustomFirebaseConfig | null {
  try {
    const raw = localStorage.getItem(CUSTOM_FIREBASE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CustomFirebaseConfig>;
    // A saved copy of the project built in before gives way to the built-in one.
    if (parsed.apiKey && parsed.authDomain && parsed.projectId && parsed.appId && parsed.projectId !== 'datacomb-test-01') {
      return {
        apiKey: parsed.apiKey.trim(),
        authDomain: parsed.authDomain.trim(),
        projectId: parsed.projectId.trim(),
        appId: parsed.appId.trim(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCustomFirebaseConfig(cfg: CustomFirebaseConfig | null) {
  if (!cfg) localStorage.removeItem(CUSTOM_FIREBASE_KEY);
  else localStorage.setItem(CUSTOM_FIREBASE_KEY, JSON.stringify(cfg));
  window.location.reload();
}

export const activeFirebaseConfig: CustomFirebaseConfig = readCustomFirebaseConfig() ?? BUILT_IN_FIREBASE;

export const firebaseApp = initializeApp(activeFirebaseConfig);

export const auth = (() => {
  try {
    return initializeAuth(firebaseApp, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    });
  } catch {
    return getAuth(firebaseApp);
  }
})();

export const db = initializeFirestore(firebaseApp, {
  localCache: persistentLocalCache(),
});

/** Ensures the signed-in person's profile record exists in Firestore (matches firestore.rules /users/{uid}). */
export async function syncUserProfileRecord(user: User) {
  const ref = doc(db, 'users', user.uid);
  const displayName = (user.displayName ?? user.email ?? 'Brainiac User').slice(0, 120);
  const photoURL = user.photoURL && user.photoURL.length <= 2048 ? user.photoURL : null;
  const now = Date.now();
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, { displayName, photoURL, updatedAt: now });
    } else if (user.email) {
      await setDoc(ref, {
        id: user.uid,
        displayName,
        email: user.email,
        photoURL,
        createdAt: now,
        updatedAt: now,
        defaultWorkspaceId: null,
      });
    }
  } catch {
    // Offline or rule mismatch: non-fatal, real-time queries still proceed
  }
}

function generateOAuthState(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

let pendingNativeSignIn: {
  resolve: (user: User) => void;
  reject: (err: Error) => void;
} | null = null;

let deepLinkInstalled = false;

export function installAuthDeepLinkListener(onError?: (msg: string) => void) {
  if (!isNative() || deepLinkInstalled) return;
  deepLinkInstalled = true;

  void CapApp.addListener('appUrlOpen', async ({ url }) => {
    if (!url.startsWith('brainiac://auth')) return;
    await Browser.close().catch(() => undefined);

    try {
      const hashIndex = url.indexOf('#');
      const queryIndex = url.indexOf('?');
      const rawParams =
        hashIndex >= 0 ? url.slice(hashIndex + 1) : queryIndex >= 0 ? url.slice(queryIndex + 1) : '';
      const params = new URLSearchParams(rawParams);
      const state = params.get('state');
      const expected = localStorage.getItem(OAUTH_STATE_KEY);
      localStorage.removeItem(OAUTH_STATE_KEY);

      if (!state || !expected || state !== expected) {
        throw new Error('Sign-in state mismatch. Please try signing in again.');
      }

      const idToken = params.get('googleIdToken');
      const accessToken = params.get('googleAccessToken');
      if (!idToken && !accessToken) {
        throw new Error('Google did not return a credential.');
      }

      const credential = GoogleAuthProvider.credential(idToken ?? null, accessToken ?? undefined);
      const res = await signInWithCredential(auth, credential);
      await syncUserProfileRecord(res.user);
      pendingNativeSignIn?.resolve(res.user);
      pendingNativeSignIn = null;
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Sign-in failed');
      onError?.(error.message);
      pendingNativeSignIn?.reject(error);
      pendingNativeSignIn = null;
    }
  });
}

export async function signInWithGoogleMobile(): Promise<User> {
  if (isNative()) {
    const state = generateOAuthState();
    localStorage.setItem(OAUTH_STATE_KEY, state);
    const hostedUrl = `https://${activeFirebaseConfig.projectId}.web.app/?${new URLSearchParams({
      platform: 'mobile',
      state,
    }).toString()}`;

    return new Promise<User>((resolve, reject) => {
      pendingNativeSignIn = { resolve, reject };
      Browser.open({ url: hostedUrl, presentationStyle: 'popover' }).catch((err: unknown) => {
        pendingNativeSignIn = null;
        reject(err instanceof Error ? err : new Error('Could not open browser for Google sign-in'));
      });
    });
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await signInWithPopup(auth, provider);
  await syncUserProfileRecord(result.user);
  return result.user;
}

export async function signOutMobile(): Promise<void> {
  pendingNativeSignIn = null;
  await firebaseSignOut(auth);
}
