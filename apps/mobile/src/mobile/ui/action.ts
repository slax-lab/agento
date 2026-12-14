import { useCallback, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { errorMessage } from '@agento/transport/protocol';
import { warning } from './haptics';

// Runs one user action at a time and reports failures in a system alert.
export function useAction() {
  const [busy, setBusy] = useState(''), pending = useRef(false);
  const run = useCallback(async (name: string, action: () => Promise<unknown>, title = '操作未完成') => {
    if (pending.current) return false;
    pending.current = true; setBusy(name);
    try { await action(); return true; }
    catch (e) { warning(); Alert.alert(title, errorMessage(e)); return false; }
    finally { pending.current = false; setBusy(''); }
  }, []);
  return { busy, run };
}
