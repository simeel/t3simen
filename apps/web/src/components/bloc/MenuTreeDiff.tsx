import { T, Var, useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { menuItems, menuTree, type MenuItem } from "./data";

type Mark = "added" | "removed" | "renamed" | "moved" | "same";

const MARK_CLASS: Record<Mark, string> = {
  added: "text-success-foreground",
  removed: "text-destructive-foreground line-through",
  renamed: "text-warning-foreground",
  moved: "text-info-foreground",
  same: "text-foreground",
};
const MARK_GLYPH: Record<Mark, string> = {
  added: "+",
  removed: "−",
  renamed: "~",
  moved: "↕",
  same: "",
};

function diff(before: ReadonlyArray<MenuItem>, after: ReadonlyArray<MenuItem>) {
  const old = new Map(
    before.filter((item) => item.id).map((item, index) => [item.id, { item, index }]),
  );
  const keep = new Set<string>();
  const rows = menuTree(after).map((item, index) => {
    const previous = item.id ? old.get(item.id) : undefined;
    if (previous) keep.add(item.id);
    const mark: Mark = !previous
      ? "added"
      : previous.item.title !== item.title
        ? "renamed"
        : previous.item.parentId !== item.parentId || previous.index !== index
          ? "moved"
          : "same";
    return { item, mark, oldTitle: previous?.item.title ?? "" };
  });
  const removed = menuTree(before).filter((item) => !item.id || !keep.has(item.id));
  return {
    rows: [...rows, ...removed.map((item) => ({ item, mark: "removed" as Mark, oldTitle: "" }))],
    counts: {
      added: rows.filter((row) => row.mark === "added").length,
      removed: removed.length,
      renamed: rows.filter((row) => row.mark === "renamed").length,
      moved: rows.filter((row) => row.mark === "moved").length,
    },
  };
}

/** One merged tree: the proposed menu with its changes marked, removed items at the end. */
export function MenuTreeDiff({ before, after }: { before: unknown; after: unknown }) {
  const gt = useGT();
  const { rows, counts } = diff(menuItems(before), menuItems(after));
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-xs">
        <T>
          <Var>{counts.added}</Var> added · <Var>{counts.removed}</Var> removed ·{" "}
          <Var>{counts.renamed}</Var> renamed · <Var>{counts.moved}</Var> moved
        </T>
      </p>
      <ul
        aria-label={gt`Proposed menu`}
        className="flex flex-col rounded-lg border bg-muted/40 py-1 font-mono text-xs"
      >
        {rows.map(({ item, mark, oldTitle }, index) => (
          <li
            key={`${mark}:${item.id || index}`}
            className={cn("flex min-w-0 items-baseline gap-2 px-2 py-0.5", MARK_CLASS[mark])}
            style={{ paddingInlineStart: `${0.5 + item.depth * 0.875}rem` }}
          >
            <span aria-hidden className="w-3 shrink-0 text-center">
              {MARK_GLYPH[mark]}
            </span>
            <span className="truncate">{item.title || item.url}</span>
            {mark === "renamed" && (
              <span className="truncate text-muted-foreground line-through">{oldTitle}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The current menu, read-only. */
export function MenuTree({ items }: { items: unknown }) {
  const gt = useGT();
  return (
    <ul
      aria-label={gt`Current menu`}
      className="flex flex-col rounded-lg border bg-muted/40 py-1 font-mono text-xs"
    >
      {menuTree(menuItems(items)).map((item, index) => (
        <li
          key={item.id || index}
          className="truncate px-2 py-0.5"
          style={{ paddingInlineStart: `${0.5 + item.depth * 0.875}rem` }}
        >
          {item.title || item.url}
        </li>
      ))}
    </ul>
  );
}
