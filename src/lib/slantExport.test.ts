import { describe, expect, it } from "vitest";
import { buildDemoSnapshot } from "./data/demoSeed";
import { buildSlantExport, splitPeople, type SlantSheet } from "./slantExport";
import type { Client, ContactEvent, DataSnapshot, Prospect } from "../types";

const base = buildDemoSnapshot("2026-06-11");

const client = (id: string, householdName: string, over: Partial<Client> = {}): Client => ({
  ...base.clients[0],
  id, householdName, assignedAdvisor: "matt", tier: "B", active: true, phone: null, revenue: null,
  heldAway: false, heldAwayNote: null, familyId: null, familyRole: null, tags: [], ...over,
});
const touch = (id: string, clientId: string, over: Partial<ContactEvent> = {}): ContactEvent => ({
  id, clientId, advisor: "matt", type: "meeting", eventDate: "2026-03-14", durationMinutes: 45,
  notes: "Annual review", groupId: null, createdAt: "2026-03-14T16:00:00.000Z", ...over,
});
const book = (over: Partial<DataSnapshot>): DataSnapshot => ({
  ...base, clients: [], contactEvents: [], prospects: [], prospectEvents: [], families: [], ...over,
});
const records = (s: SlantSheet) =>
  s.rows.map((r) => Object.fromEntries(s.headers.map((h, i) => [h, r[i]])));
const names = (name: string) => splitPeople(name).people.map((p) => [p.first, p.last]);

describe("splitPeople", () => {
  it.each([
    ["Whitfield, Daniel & Mara", [["Daniel", "Whitfield"], ["Mara", "Whitfield"]]],
    ["Whitfield, Daniel and Mara", [["Daniel", "Whitfield"], ["Mara", "Whitfield"]]],
    ["Daniel & Mara Whitfield", [["Daniel", "Whitfield"], ["Mara", "Whitfield"]]],
    ["Whitfield, Daniel & Jones, Mara", [["Daniel", "Whitfield"], ["Mara", "Jones"]]],
    ["Park, Henry & Soo-Jin", [["Henry", "Park"], ["Soo-Jin", "Park"]]],
    ["Abernathy, Gordon", [["Gordon", "Abernathy"]]],
    ["Gordon Abernathy", [["Gordon", "Abernathy"]]],
    ["Anderson, Sandy", [["Sandy", "Anderson"]]],
  ])("reads %s", (name, expected) => {
    expect(names(name)).toEqual(expected);
    expect(splitPeople(name).sure).toBe(true);
  });

  it("pulls out middle initials and suffixes", () => {
    for (const n of ["Smith, John Q. Jr.", "John Q. Smith, Jr."]) {
      expect(splitPeople(n).people[0]).toMatchObject({
        first: "John", middle: "Q.", last: "Smith", suffix: "Jr.", full: "John Q. Smith Jr.",
      });
    }
  });

  it("keeps a name whole, and says so, when it isn't clearly people", () => {
    for (const n of ["Castellanos Family", "Ramaswamy Family Trust", "Smith and Sons LLC", "Cher", "&", ","]) {
      const { people, sure } = splitPeople(n);
      expect(people.map((p) => p.full)).toEqual([n]);
      expect(sure).toBe(false);
    }
  });

  it("flags readings that could be wrong", () => {
    for (const n of ["Whitfield, Daniel & Mara Jones", "Mary Ann & Bob Smith", "Whitfield, Daniel (Dan)"]) {
      expect(splitPeople(n).sure).toBe(false);
    }
  });
});

describe("buildSlantExport", () => {
  it("writes one row per person, with household data repeated and money only once", () => {
    const { clients } = buildSlantExport(book({
      clients: [client("c1", "Whitfield, Daniel & Mara", {
        phone: "419.555.0182", revenue: 250000, tags: ["roth_ira", "rmd"], nextMeetingDate: "2026-07-04",
      })],
    }));
    const [daniel, mara] = records(clients);
    expect(daniel).toMatchObject({
      "Household ID": "c1", "Household Role": "Head of Household", Tier: "B",
      "Mobile Phone": "+1 (419) 555-0182", "Managed Assets": 250000, "Next Meeting Date": "07/04/2026",
      Tags: "Roth IRA, RMD", Advisor: "Matt",
    });
    expect(mara).toMatchObject({
      "Household ID": "c1", "Household Role": "Spouse", "First name": "Mara", Tags: "Roth IRA, RMD",
      "Managed Assets": "", "Mobile Phone": "",
    });
  });

  it("makes a family one household: one head, one tier, nobody listed twice", () => {
    const { clients } = buildSlantExport(book({
      families: [{ id: "f1", name: "Whitfield Family", createdAt: "" }],
      clients: [
        client("c2", "Whitfield, Mara", { familyId: "f1", familyRole: "spouse", tier: "S", tags: ["rmd"] }),
        client("c1", "Whitfield, Daniel & Mara", { familyId: "f1", familyRole: "head" }),
        client("c3", "Whitfield, Jake", { familyId: "f1", familyRole: "child", active: false }),
        client("c4", "Whitfield, Ruth", { familyId: "f1", familyRole: "head" }),
      ],
    }));
    const rows = records(clients);
    expect(rows.map((r) => [r["Full name"], r["Household Role"], r["Individual Tier"]])).toEqual([
      ["Daniel Whitfield", "Head of Household", "B"],
      ["Mara Whitfield", "Spouse", "S"],
      ["Jake Whitfield", "Dependent child", "B"],
      ["Ruth Whitfield", "Other adult", "B"],
    ]);
    expect(new Set(rows.map((r) => `${r["Household ID"]}|${r["Household Name"]}|${r.Tier}|${r.Tags}`)))
      .toEqual(new Set(["f1|Whitfield Family|S|RMD"]));
    expect(rows[2]["Client Status"]).toBe("Inactive");
  });

  it("gives same-named households different names so notes can't cross over", () => {
    const { notes } = buildSlantExport(book({
      clients: [client("c1", "Nguyen, Lin"), client("c2", "Nguyen, Lin", { assignedAdvisor: "advisor_b" })],
      contactEvents: [touch("e1", "c1", { notes: "one" }), touch("e2", "c2", { notes: "two" })],
    }));
    expect(notes.rows).toEqual([
      ["Nguyen, Lin", "Client", "03/14/2026", "Meeting on 03/14/2026 · Matt · 45 min — one"],
      ["Nguyen, Lin (2)", "Client", "03/14/2026", "Meeting on 03/14/2026 · Matt · 45 min — two"],
    ]);
  });

  it("writes a joint meeting once, but keeps copies whose notes differ", () => {
    const clients = [
      client("c1", "Whitfield, Daniel", { familyId: "f1", familyRole: "head" }),
      client("c2", "Whitfield, Mara", { familyId: "f1", familyRole: "spouse" }),
    ];
    const run = (secondNotes: string) => buildSlantExport(book({
      clients,
      families: [{ id: "f1", name: "Whitfield Family", createdAt: "" }],
      contactEvents: [
        touch("e1", "c1", { groupId: "g" }),
        touch("e2", "c2", { groupId: "g", notes: secondNotes }),
      ],
    })).notes.rows;
    expect(run("Annual review").map((r) => r[3])).toEqual([
      "Meeting on 03/14/2026 · Matt · 45 min · Whitfield, Daniel; Whitfield, Mara — Annual review",
    ]);
    expect(run("Mara's own follow-up")).toHaveLength(2);
  });

  it("files a converted prospect's notes under the client it became", () => {
    const prospect: Prospect = { ...base.prospects[0], id: "p1", name: "Sandoval, Marcus", status: "converted", notes: "Referral" };
    const converted = buildSlantExport(book({ clients: [client("c1", "Sandoval, Marcus")], prospects: [prospect] }));
    expect(converted.prospects.rows).toHaveLength(0);
    expect(converted.notes.rows[0].slice(0, 2)).toEqual(["Sandoval, Marcus", "Client"]);
    // The client was since renamed or deleted: the prospect must not vanish.
    const orphan = buildSlantExport(book({ prospects: [prospect] }));
    expect(orphan.prospects.rows).toHaveLength(1);
    expect(orphan.notes.rows[0].slice(0, 2)).toEqual(["Sandoval, Marcus", "Prospect"]);
  });

  describe("one book at a time", () => {
    const data = book({
      families: [{ id: "f1", name: "Whitfield Family", createdAt: "" }],
      clients: [
        client("c1", "Whitfield, Daniel & Mara", { familyId: "f1", familyRole: "head" }),
        client("c2", "Whitfield, Jake", { familyId: "f1", familyRole: "child", assignedAdvisor: "advisor_b" }),
        client("c3", "Nguyen, Lin"),
        client("c4", "Nguyen, Lin", { assignedAdvisor: "advisor_b" }),
        client("c5", "Castellanos Family", { assignedAdvisor: "joint" }),
        client("c6", "Sandoval, Marcus", { assignedAdvisor: "joint" }),
      ],
      contactEvents: ["c1", "c2", "c3", "c4", "c5"].map((id) => touch(`e-${id}`, id, { notes: id })),
      prospects: [
        // Converted out of Matt's pipeline into a joint client: notes follow the client.
        { ...base.prospects[0], id: "p1", name: "Sandoval, Marcus", status: "converted", notes: "Referral" },
        { ...base.prospects[0], id: "p2", name: "Greenfield, Tara", assignedAdvisor: "advisor_b", notes: "Lead" },
      ],
    });

    it.each([false, true])("splits everything three ways, nothing lost or repeated (redtail: %s)", (viaRedtail) => {
      const all = buildSlantExport(data, viaRedtail);
      const books = (["matt", "joint", "advisor_b"] as const).map((b) => buildSlantExport(data, viaRedtail, b));
      const sorted = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
      for (const sheet of ["clients", "prospects", "notes", "meetingDates"] as const) {
        expect(sorted(books.flatMap((b) => b[sheet].rows))).toEqual(sorted(all[sheet].rows));
      }
      expect(sorted(books.flatMap((b) => b.review))).toEqual(sorted(all.review));
    });

    it("keeps a family together and same-named clients apart", () => {
      const names = (b: "matt" | "advisor_b") =>
        records(buildSlantExport(data, false, b).clients).map((r) => [r["Full name"], r["Household Name"], r.Advisor]);
      expect(names("matt")).toEqual([
        ["Daniel Whitfield", "Whitfield Family", "Matt"],
        ["Mara Whitfield", "Whitfield Family", "Matt"],
        ["Jake Whitfield", "Whitfield Family", "Beau"],
        ["Lin Nguyen", "Nguyen, Lin", "Matt"],
      ]);
      expect(names("advisor_b")).toEqual([["Lin Nguyen", "Nguyen, Lin (2)", "Beau"]]);
    });
  });

  describe("when the clients come from a Redtail backup", () => {
    const run = (over: Partial<DataSnapshot>) => buildSlantExport(book(over), true);

    it("addresses notes to the person and adds one summary per client", () => {
      const { notes } = run({
        clients: [client("c1", "Whitfield, Daniel Q. & Mara", { tier: "S", revenue: 250000, tags: ["rmd"] })],
        contactEvents: [touch("e1", "c1")],
      });
      expect(notes.rows).toEqual([
        ["Daniel Whitfield", "Client", "", "Relationship Hub record — Advisor: Matt; Client Status: Active; Individual Tier: S; Managed Assets: 250000; Redtail ID: 48200; Original Household Name: Whitfield, Daniel Q. & Mara; Tags: RMD"],
        ["Daniel Whitfield", "Client", "03/14/2026", "Meeting on 03/14/2026 · Matt · 45 min — Annual review"],
      ]);
    });

    it("gives each family member their own copy of a joint meeting", () => {
      const { notes } = run({
        families: [{ id: "f1", name: "Whitfield Family", createdAt: "" }],
        clients: [
          client("c1", "Whitfield, Daniel", { familyId: "f1", familyRole: "head" }),
          client("c2", "Whitfield, Mara", { familyId: "f1", familyRole: "spouse" }),
        ],
        contactEvents: [touch("e1", "c1", { groupId: "g" }), touch("e2", "c2", { groupId: "g" })],
      });
      expect(notes.rows.filter((r) => r[2]).map((r) => r[0])).toEqual(["Daniel Whitfield", "Mara Whitfield"]);
    });

    it("never addresses a note to a name two households share", () => {
      const { notes, review } = run({
        clients: [client("c1", "Smith, John & Mary"), client("c2", "Smith, Mary"), client("c3", "Smith, John")],
        contactEvents: [touch("e1", "c1"), touch("e2", "c2"), touch("e3", "c3")],
      });
      expect(new Set(notes.rows.map((r) => r[0]))).toEqual(new Set([
        "Smith, John & Mary (add by hand)", "Smith, Mary (add by hand)", "Smith, John (add by hand)",
      ]));
      expect(review.map((r) => r.id)).toEqual(["c1", "c2", "c3"]);
    });
  });

  it("puts every stored client detail and every written note in its place", () => {
    const data = {
      ...base,
      clients: base.clients.map((c) => ({ ...c, nextMeetingDate: "2026-07-04", nextMeetingNote: `Agenda ${c.id}` })),
    };
    const out = buildSlantExport(data);
    const rows = records(out.clients);
    for (const c of data.clients) {
      const row = rows.find((r) => r["Original Household Name"] === c.householdName);
      expect(row).toMatchObject({
        "Individual Tier": c.tier, "Managed Assets": c.revenue, "Redtail ID": c.redtailId,
        "Mobile Phone": `+1 ${c.phone}`, "Money to Capture": c.heldAway ? "Yes" : "",
        "Money to Capture Note": c.heldAwayNote ?? "", "Next Meeting Date": "07/04/2026",
        "Next Meeting Note": `Agenda ${c.id}`,
      });
      for (const t of c.tags) {
        expect(row!.Tags).toContain(data.clientTags.find((d) => d.id === t)!.label);
      }
    }
    const count = (texts: string[]) => {
      const m = new Map<string, number>();
      for (const t of texts) m.set(t, (m.get(t) ?? 0) + 1);
      return m;
    };
    const written = [...data.contactEvents, ...data.prospectEvents].flatMap((e) => e.notes ?? []);
    const exported = out.notes.rows.flatMap((r) => String(r[3]).split(" — ").slice(1).join(" — ") || []);
    expect(count(exported)).toEqual(count(written));
  });

  it("has a dated note for every meeting, written up or not", () => {
    const meetings = base.contactEvents.filter((e) => e.type === "meeting");
    expect(meetings.some((e) => !e.notes)).toBe(true);
    const notes = buildSlantExport(base).notes.rows.filter(
      (r) => r[1] === "Client" && String(r[3]).startsWith(`Meeting on ${r[2]}`),
    );
    expect(notes).toHaveLength(meetings.length);
  });

  it("lists meeting dates alone, one note per client under the same names", () => {
    const { meetingDates } = buildSlantExport(book({
      clients: [client("c1", "Whitfield, Daniel"), client("c2", "Vogel, Peter")],
      contactEvents: [
        touch("e1", "c1", { eventDate: "2025-12-01", notes: null }),
        touch("e2", "c1", { eventDate: "2026-03-14", advisor: "advisor_b" }),
        touch("e3", "c1", { type: "call", eventDate: "2026-04-01" }),
        touch("e4", "c2", { type: "call" }),
      ],
    }));
    expect(meetingDates.rows).toEqual([
      ["Whitfield, Daniel", "Client", "", "Meeting dates, newest first: 03/14/2026 (Beau); 12/01/2025 (Matt)"],
    ]);

    const all = buildSlantExport(base);
    const noteNames = new Set(all.notes.rows.map((r) => r[0]));
    expect(all.meetingDates.rows.every((r) => noteNames.has(r[0]))).toBe(true);
    const text = all.meetingDates.rows.map((r) => r[3]).join();
    for (const e of base.contactEvents.filter((x) => x.type === "meeting")) {
      expect(text).toContain(e.eventDate.replace(/(\d+)-(\d+)-(\d+)/, "$2/$3/$1"));
    }
  });

  it("carries the whole demo book, every note matching an exported household", () => {
    const out = buildSlantExport(base);
    const ids = new Set(records(out.clients).map((r) => r["Household ID"]));
    expect(ids.size).toBe(base.clients.length - 1); // two are linked as one family
    expect(out.notes.rows).toHaveLength(base.contactEvents.length + base.prospectEvents.length);
    const known = new Set([
      ...records(out.clients).map((r) => `Client|${r["Household Name"]}`),
      ...records(out.prospects).map((r) => `Prospect|${r["Household Name"]}`),
    ]);
    for (const [name, type, date, content] of out.notes.rows) {
      expect(known).toContain(`${type}|${name}`);
      expect(date).toMatch(/^\d\d\/\d\d\/\d{4}$/);
      expect(content).toContain(` on ${date} · `);
    }
  });
});
