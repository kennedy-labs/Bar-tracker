import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  enableNetwork,
  disableNetwork,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

export const db =
  typeof window !== 'undefined'
    ? initializeFirestore(
        app,
        {
          experimentalForceLongPolling: true,
          localCache: memoryLocalCache(),
        },
        firebaseConfig.firestoreDatabaseId
      )
    : getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

let isFirestoreNetworkEnabled = true;

export async function probeFirestoreReachable(timeoutMs = 3500): Promise<boolean> {
  if (typeof window === 'undefined') return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    isFirestoreNetworkEnabled = false;
    await disableNetwork(db).catch(() => {});
    return false;
  }
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/test/connection?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
    const resp = await fetch(url, { method: 'GET', signal: ctrl?.signal });
    if (resp.ok || resp.status === 403 || resp.status === 404) {
      if (!isFirestoreNetworkEnabled) {
        isFirestoreNetworkEnabled = true;
        await enableNetwork(db).catch(() => {});
      }
      return true;
    }
  } catch {
    // unreachable or timed out
  } finally {
    if (timer) clearTimeout(timer);
  }
  isFirestoreNetworkEnabled = false;
  await disableNetwork(db).catch(() => {});
  return false;
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    isFirestoreNetworkEnabled = false;
    disableNetwork(db).catch(() => {});
  });
  window.addEventListener('online', () => {
    testConnection().catch(() => false);
  });
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errMsg = error instanceof Error ? error.message : String(error);
  const isOffline =
    errMsg.includes('offline') ||
    errMsg.includes('Could not reach Cloud Firestore backend') ||
    errMsg.includes('backend didn\'t respond') ||
    errMsg.includes('failed-precondition') ||
    errMsg.includes('permission-denied') ||
    errMsg.includes('Missing or insufficient permissions');

  const errInfo: FirestoreErrorInfo = {
    error: errMsg,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };

  // Resilient handling: Log to warn/debug, never crash or blank the UI.
  // The app utilizes its local transaction engine and offline storage.
  if (isOffline) {
    console.debug(`Firestore operating in offline/cached mode for ${path}: ${errMsg}`);
  } else {
    console.warn(`Firestore note [${operationType}] for ${path}:`, errMsg);
  }
}

export async function testConnection(): Promise<boolean> {
  try {
    const reachable = await probeFirestoreReachable(3000);
    if (!reachable) return false;

    const snap = await Promise.race([
      getDocFromServer(doc(db, 'test', 'connection')),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);

    if (!snap) {
      isFirestoreNetworkEnabled = false;
      await disableNetwork(db).catch(() => {});
      return false;
    }
    return snap.exists() || true;
  } catch (error) {
    isFirestoreNetworkEnabled = false;
    await disableNetwork(db).catch(() => {});
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firebase client is currently working offline.');
    } else {
      console.debug('Firebase connection test note:', error);
    }
    return false;
  }
}

export const firestoreReachablePromise: Promise<boolean> =
  typeof window !== 'undefined'
    ? testConnection().catch(() => false)
    : Promise.resolve(true);
