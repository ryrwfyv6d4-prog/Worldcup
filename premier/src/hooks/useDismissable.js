import { useEffect, useRef } from 'react';

// One history entry for as long as there is somewhere to go back to, owned by
// App: any sheet that is open, or a tab other than the Table.
//
// An entry per overlay doesn't work: closing a match sheet while opening a
// team sheet makes the old one's cleanup call history.back() *after* the new
// one has pushed, which instantly closes the sheet that just opened. So `open`
// is "is there anything to step back from" and `onBack` takes one step. If
// there is still something left after that step, the entry goes back on, so
// the next Back takes the next step instead of leaving the app.
export function useDismissable(open, onBack, onEscape) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!open) return undefined;

    window.history.pushState({ sheet: true }, '');
    const onPop = () => {
      onBack();
      setTimeout(() => {
        if (openRef.current && !window.history.state?.sheet) window.history.pushState({ sheet: true }, '');
      }, 0);
    };
    const onKey = (e) => { if (e.key === 'Escape') onEscape(); };

    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);

    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey);
      // Only consume our entry if a back-navigation hasn't already done it
      // (after popstate the state is the page's, not ours).
      if (window.history.state && window.history.state.sheet) window.history.back();
    };
  }, [open, onBack, onEscape]);
}
