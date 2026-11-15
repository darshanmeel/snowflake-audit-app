import { renderHook, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import { useJson } from "../components/use_json";

vi.mock("../api", () => ({ getJson: vi.fn((_p: string, params: any) => Promise.resolve({ n: params.n })) }));

test("reads as loading on the first render and after a params change, never as an empty answer", async () => {
  const { result, rerender } = renderHook(({ n }) => useJson("/api/x", { n }), { initialProps: { n: 1 } });
  expect(result.current).toEqual({ data: null, err: null, loading: true });
  await waitFor(() => expect(result.current.data).toEqual({ n: 1 }));
  rerender({ n: 2 });
  expect(result.current).toEqual({ data: null, err: null, loading: true });
  await waitFor(() => expect(result.current.data).toEqual({ n: 2 }));
});

test("no path: not loading, no data", () => {
  const { result } = renderHook(() => useJson(null, {}));
  expect(result.current).toEqual({ data: null, err: null, loading: false });
});
