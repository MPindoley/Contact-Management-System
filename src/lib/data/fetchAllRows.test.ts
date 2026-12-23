import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { fetchAllRows } from "./supabaseAdapter";

/** A table that, like Supabase, never returns more than `cap` rows at once. */
function fakeDb(total: number, cap: number) {
  const table = Array.from({ length: total }, (_, i) => i);
  const query = {
    select: () => query,
    order: () => query,
    range: async (from: number, to: number) => ({
      data: table.slice(from, Math.min(to + 1, from + cap)), count: total, error: null,
    }),
  };
  return { from: () => query } as unknown as SupabaseClient;
}

describe("fetchAllRows", () => {
  it.each([[0, 1000], [1000, 1000], [2345, 1000], [2345, 400]])(
    "returns all %i rows when the server sends %i at a time",
    async (total, cap) => {
      const rows = await fetchAllRows<number>(fakeDb(total, cap), "contact_events", "Loading", "id");
      expect(rows).toEqual(Array.from({ length: total }, (_, i) => i));
    },
  );
});
