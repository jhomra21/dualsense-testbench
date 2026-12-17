import { useEffect, useReducer, useState } from 'react';
import type { DiagnosticsResult } from '../diagnostics/diagnostics';
import type { Session } from '../io/session';

/** Re-renders the live view per animation frame and recomputes diagnostics on a short trailing throttle. */
export function useSession(session: Session): DiagnosticsResult {
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const [diagnostics, setDiagnostics] = useState(() => session.diagnostics());
  useEffect(() => {
    let raf = 0;
    let timer = 0;
    const off = session.subscribe(() => {
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; repaint(); });
      if (!timer) timer = window.setTimeout(() => { timer = 0; setDiagnostics(session.diagnostics()); }, 150);
    });
    return () => { off(); cancelAnimationFrame(raf); clearTimeout(timer); };
  }, [session]);
  return diagnostics;
}
