import type { Book } from "../../shared/types.ts";

export function RatedList({ title, books, onOpen }: { title: string; books: Book[]; onOpen: (book: Book) => void }) {
  if (!books.length) return null;
  return (
    <section className="mb-4">
      <h2 className="mono mb-2 text-xs font-semibold uppercase tracking-[0.06em] text-[#6a584d]">{title}</h2>
      <ol className="space-y-2">
        {books.map((book, index) => {
          const name = book.canonicalTitle ?? book.key;
          return (
            <li key={book.key}>
              <button
                className="row flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left"
                type="button"
                aria-haspopup="dialog"
                onClick={() => onOpen(book)}
              >
                <span><span className="mr-2 text-[#6a584d]">{index + 1}</span>{name}</span>
                <span className="whitespace-nowrap text-sm text-[#6a584d]">{book.avgRating?.toFixed(2) ?? "—"} · {(book.ratingsCount ?? 0).toLocaleString()} ratings</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
