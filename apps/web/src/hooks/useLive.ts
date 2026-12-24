import { useEffect, useState } from 'react';
import { onSnapshot, type DocumentReference, type Query } from '@brainiac/localdb/client';

export interface LiveResult<T> {
  data: T;
  loading: boolean;
  error: Error | null;
}

/** Live query. Callers MUST pass bounded queries (limit / narrow filter). */
export function useLiveQuery<T>(q: Query | null, map: (id: string, d: Record<string, unknown>) => T, deps: unknown[]): LiveResult<T[]> {
  const [state, setState] = useState<LiveResult<T[]>>({ data: [], loading: !!q, error: null });
  useEffect(() => {
    if (!q) {
      setState({ data: [], loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true }));
    return onSnapshot(
      q,
      (snap) => setState({ data: snap.docs.map((d) => map(d.id, d.data())), loading: false, error: null }),
      (error) => {
        console.error('Live query failed', error);
        setState({ data: [], loading: false, error });
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}

export function useLiveDoc<T>(ref: DocumentReference | null, map: (id: string, d: Record<string, unknown>) => T, deps: unknown[]): LiveResult<T | null> {
  const [state, setState] = useState<LiveResult<T | null>>({ data: null, loading: !!ref, error: null });
  useEffect(() => {
    if (!ref) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true }));
    return onSnapshot(
      ref,
      (snap) => setState({ data: snap.exists() ? map(snap.id, snap.data()) : null, loading: false, error: null }),
      (error) => setState({ data: null, loading: false, error }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return state;
}
