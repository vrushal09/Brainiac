import { getDatabase } from '@brainiac/localdb/admin';

export { auth } from '../platform/auth.js';
export const db = getDatabase();
export const collectionRef = (path: string) => db.collection(path);
export const REGION = 'local';
export const now = (): number => Date.now();
