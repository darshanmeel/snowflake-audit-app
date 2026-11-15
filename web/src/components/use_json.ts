// web/src/components/use_json.ts -- a GET hook for the routes that are not check findings (access log, policies).
import React from "react";
import { getJson } from "../api";

/** A GET that keeps only the answer to the last request; loading until the answer for these params is in. */
export function useJson(path: string | null, params: Record<string, any>): { data: any; err: string | null; loading: boolean } {
  const key = path ? `${path}?${JSON.stringify(params)}` : "";
  const [st, setSt] = React.useState<{ key: string; data: any; err: string | null }>({ key: "", data: null, err: null });
  React.useEffect(() => {
    if (!path) return undefined;
    let live = true;
    getJson(path, params).then((d) => { if (live) setSt({ key, data: d, err: null }); })
      .catch((e) => { if (live) setSt({ key, data: null, err: String(e.message || e) }); });
    return () => { live = false; };
  }, [key]);   // eslint-disable-line react-hooks/exhaustive-deps
  // derived, so the first render and a params change read as loading, never as an empty answer
  if (!path || st.key !== key) return { data: null, err: null, loading: !!path };
  return { data: st.data, err: st.err, loading: false };
}
