import { describe, expect, it } from "vitest";

import { elements, expandTree, functionProps, texts, type AnyElement } from "./server-tree";

// The helper every admin page test stands on (#512). If it expanded a tree
// wrongly, forty page tests would assert against something the admin never
// sees — so its own contract is pinned once, here.

function Row({ label }: { label: string }) {
  return <li data-row>{label}</li>;
}
async function List({ rows }: { rows: string[] }) {
  return (
    <ul>
      {rows.map((r) => (
        <Row key={r} label={r} />
      ))}
    </ul>
  );
}
function ClientBox(props: { onPick?: () => void; label: string; children?: React.ReactNode }) {
  return <div>{props.children}</div>;
}

describe("expandTree", () => {
  it("calls sync and async components and leaves the 'stop' ones as elements", async () => {
    const tree = await expandTree(
      <section>
        <List rows={["one", "two"]} />
        <ClientBox label="search">
          <Row label="inside" />
        </ClientBox>
      </section>,
      new Set([ClientBox]),
    );

    expect(texts(tree)).toEqual(["one", "two", "inside"]);
    const all = elements(tree);
    // The client component is still there to read its props from…
    const box = all.find((el) => el.type === ClientBox)!;
    expect(box.props.label).toBe("search");
    // …and what was inside it has been expanded too.
    expect(all.filter((el) => el.props["data-row"] === true)).toHaveLength(3);
    expect(all.some((el) => el.type === List || el.type === Row)).toBe(false);
  });
});

describe("functionProps", () => {
  it("names every prop that is a function, and nothing else", () => {
    const el = (<ClientBox label="x" onPick={() => {}} />) as AnyElement;
    expect(functionProps(el)).toEqual(["onPick"]);
    expect(functionProps((<ClientBox label="x" />) as AnyElement)).toEqual([]);
  });
});
