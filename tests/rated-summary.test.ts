import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Book } from "../shared/types.ts";
import { RatedList } from "../web/src/RatedList.tsx";
import { BookSummary, bookSummary, needsSummaryFetch, summaryCopy } from "../web/src/summary.tsx";

function book(partial: Partial<Book> & Pick<Book, "key">): Book {
  return {
    detections: [],
    status: "done",
    canonicalTitle: partial.key,
    authors: ["Author"],
    firstPublishedYear: null,
    primaryGenre: null,
    secondaryGenres: [],
    summary: null,
    avgRating: 4.2,
    ratingsCount: 1200,
    ratingSource: "goodreads",
    ratingUrl: null,
    isbn13: null,
    flags: [],
    score: 4.1,
    mark: "",
    box: null,
    ...partial,
  };
}

describe("book summary", () => {
  it("uses the summary the scan already stored", () => {
    const view = bookSummary(book({ key: "knife", canonicalTitle: "Knife Creek", summary: "A ranger searches a river town." }));
    expect(view).toEqual({ state: "ready", text: "A ranger searches a river town." });
    expect(summaryCopy(view)).toBe("A ranger searches a river town.");
  });

  it("treats a blank summary as missing once enrichment has finished", () => {
    expect(bookSummary(book({ key: "blank", summary: "  ", status: "done" })).state).toBe("missing");
    expect(bookSummary(book({ key: "none", summary: null, status: "unmatched" })).state).toBe("missing");
    expect(summaryCopy({ state: "missing" })).toBe("No summary for this book.");
  });

  it("says when the summary is still on the way, or the lookup failed", () => {
    expect(bookSummary(book({ key: "wait", summary: null, status: "queued" })).state).toBe("pending");
    expect(bookSummary(book({ key: "busy", summary: null, status: "enriching" })).state).toBe("pending");
    expect(summaryCopy({ state: "pending" })).toBe("Looking up the summary…");
    expect(bookSummary(book({ key: "fail", summary: null, status: "error" })).state).toBe("failed");
    expect(summaryCopy({ state: "failed" })).toBe("Couldn't load the summary.");
  });

  it("fetches only a queued book whose scan lookup has stopped", () => {
    const queued = book({ key: "queued", summary: null, status: "queued" });
    expect(needsSummaryFetch(queued, true)).toBe(false);
    expect(needsSummaryFetch(queued, false)).toBe(true);
    expect(needsSummaryFetch(book({ key: "busy", summary: null, status: "enriching" }), false)).toBe(false);
    expect(needsSummaryFetch(book({ key: "fail", summary: null, status: "error" }), false)).toBe(false);
    expect(needsSummaryFetch(book({ key: "done", summary: null, status: "done" }), false)).toBe(false);
    expect(needsSummaryFetch(book({ key: "ready", summary: "A ranger searches a river town.", status: "queued" }), false)).toBe(false);
  });

  it("renders the summary, and a quiet line when there is nothing to show", () => {
    const ready = renderToStaticMarkup(createElement(BookSummary, { book: book({ key: "knife", summary: "A ranger searches a river town." }) }));
    expect(ready).toContain("A ranger searches a river town.");
    expect(ready).not.toContain("No summary");
    const missing = renderToStaticMarkup(createElement(BookSummary, { book: book({ key: "knife", summary: null, status: "done" }) }));
    expect(missing).toContain("No summary for this book.");
    const failed = renderToStaticMarkup(createElement(BookSummary, { book: book({ key: "knife", summary: null, status: "error" }) }));
    expect(failed).toContain("Couldn&#x27;t load the summary.");
  });
});

describe("top rated list", () => {
  it("makes each book a button that can open its summary", () => {
    const opened: string[] = [];
    const html = renderToStaticMarkup(createElement(RatedList, {
      title: "Goodreads",
      books: [
        book({ key: "knife", canonicalTitle: "Knife Creek", avgRating: 4.05, ratingsCount: 1800 }),
        book({ key: "other", canonicalTitle: "Other", avgRating: null, ratingsCount: null }),
      ],
      onOpen: (item) => opened.push(item.key),
    }));
    expect(html).toContain(">Goodreads</h2>");
    expect(html).toContain("Knife Creek");
    expect(html).toContain("4.05");
    expect(html).toContain("aria-haspopup=\"dialog\"");
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(html).toContain("— · 0 ratings");
  });

  it("renders nothing for an empty group", () => {
    const html = renderToStaticMarkup(createElement(RatedList, { title: "Rated elsewhere", books: [], onOpen: () => undefined }));
    expect(html).toBe("");
  });
});
