import { useCallback, useSyncExternalStore } from "react";

// The open ticket (?t=QA-0019), the view (?v=commands) and the board search (?q=NaN) live in the URL so a
// reload keeps them.
const EVENT = "fieldtest-url";

function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(EVENT, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(EVENT, listener);
  };
}

// replace: rewrite the current history entry instead of adding one, for values that change per keystroke.
export function useUrlParam(
  name: string,
  { replace = false }: { replace?: boolean } = {},
): [string | null, (value: string | null) => void] {
  const value = useSyncExternalStore(subscribe, () =>
    new URLSearchParams(window.location.search).get(name),
  );
  const set = useCallback(
    (next: string | null) => {
      const params = new URLSearchParams(window.location.search);
      if (params.get(name) === next) return;
      if (next === null) params.delete(name);
      else params.set(name, next);
      const search = params.toString();
      const url = `${window.location.pathname}${search ? `?${search}` : ""}`;
      if (replace) window.history.replaceState(null, "", url);
      else window.history.pushState(null, "", url);
      window.dispatchEvent(new Event(EVENT));
    },
    [name, replace],
  );
  return [value, set];
}

export function useOpenTicket() {
  return useUrlParam("t");
}
