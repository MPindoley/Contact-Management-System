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
      ["Nguyen, Lin", "Client", "03/14/2026", "Meeting · Matt · 45 min — one"],
      ["Nguyen, Lin (2)", "Client", "03/14/2026", "Meeting · Matt · 45 min — two"],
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
      "Meeting · Matt · 45 min · Whitfield, Daniel; Whitfield, Mara — Annual review",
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
      expect(content).toBeTruthy();
    }
  });
});
