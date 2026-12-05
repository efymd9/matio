import { isValidElement, type ReactElement, type ReactNode } from "react";

// Test support for server pages (#512): resolve a React Server Component
// tree in node the way the RSC renderer would — every function component,
// sync or async, is CALLED with its props and its output expanded in place —
// so a test can assert on the text and props the admin actually gets, not on
// an opaque <KpiTile> element. Components in `stop` (client components that
// need hooks, next/link) stay as elements with their props expanded, so a
// test can still read what was passed to them. Not shipped: only tests
// import this module.

export type AnyElement = ReactElement<Record<string, unknown>>;

export async function expandTree(
  node: ReactNode | Promise<ReactNode>,
  stop: ReadonlySet<unknown> = new Set(),
): Promise<ReactNode> {
  const value = await node;
  if (Array.isArray(value)) {
    return Promise.all(value.map((n: ReactNode) => expandTree(n, stop)));
  }
  if (!isValidElement(value)) return value;
  const el = value as AnyElement;
  if (typeof el.type === "function" && !stop.has(el.type)) {
    const render = el.type as (props: unknown) => ReactNode | Promise<ReactNode>;
    return expandTree(render(el.props), stop);
  }
  const props: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(el.props)) {
    props[k] =
      k === "children" || isValidElement(v) || Array.isArray(v)
        ? await expandTree(v as ReactNode, stop)
        : v;
  }
  return { ...el, props } as AnyElement;
}

/** Every element in an (expanded) tree, depth-first. */
export function elements(node: ReactNode): AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as AnyElement;
  const nested = Object.values(el.props).flatMap((v) =>
    Array.isArray(v) || isValidElement(v) ? elements(v as ReactNode) : [],
  );
  return [el, ...nested];
}

/** The visible text of an (expanded) tree — `children` only, one string per
 *  text node (attributes such as className or aria-label are not text). */
export function texts(node: ReactNode): string[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (!isValidElement(node)) return [];
  return texts((node as AnyElement).props.children as ReactNode);
}

/** The names of an element's props whose value is a function. A server
 *  component may hand a client component a server action and nothing else
 *  callable — Next refuses the render otherwise ("Functions cannot be passed
 *  directly to Client Components"), and a test that only inspects the tree
 *  never sees that refusal. So a page test asserts this list for the client
 *  components it renders. */
export function functionProps(el: AnyElement): string[] {
  return Object.entries(el.props)
    .filter(([, v]) => typeof v === "function")
    .map(([k]) => k);
}
