import type { Book } from "../../shared/types.ts";

export type SummaryView =
  | { state: "ready"; text: string }
  | { state: "pending" }
  | { state: "failed" }
  | { state: "missing" };

/** What the book card should say about the summary. A blank string counts as no summary. */
export function bookSummary(book: Pick<Book, "summary" | "status">): SummaryView {
  const text = book.summary?.trim() ?? "";
  if (text) return { state: "ready", text };
  if (book.status === "queued" || book.status === "enriching") return { state: "pending" };
  if (book.status === "error") return { state: "failed" };
  return { state: "missing" };
}

export function summaryCopy(view: SummaryView): string {
  switch (view.state) {
    case "ready":
      return view.text;
    case "pending":
      return "Looking up the summary…";
    case "failed":
      return "Couldn't load the summary.";
    case "missing":
      return "No summary for this book.";
  }
}

/**
 * A rating can arrive from the quick lookup before enrichment writes a summary, and a saved
 * shelf can still be queued after that lookup has stopped. Opening the card then has to ask.
 * A book already enriching, or one enrichment already finished, is left alone.
 */
export function needsSummaryFetch(book: Pick<Book, "summary" | "status">, lookupInProgress: boolean): boolean {
  if (book.summary?.trim()) return false;
  return book.status === "queued" && !lookupInProgress;
}

export function BookSummary({ book }: { book: Pick<Book, "summary" | "status"> }) {
  const view = bookSummary(book);
  return (
    <p className={view.state === "ready" ? "mt-2 text-sm leading-6" : "mt-2 text-sm leading-6 text-[#6a584d]"} aria-live="polite">
      {summaryCopy(view)}
    </p>
  );
}
