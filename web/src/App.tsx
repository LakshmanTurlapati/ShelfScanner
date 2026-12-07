import { App as NativeApp } from "@capacitor/app";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Book } from "../../shared/types.ts";
import { GENRE_LABELS } from "../../shared/types.ts";
import { nearest } from "./pipeline/graph";
import { genreSections, topRated, withScores } from "./pipeline/score";
import { RatedList } from "./RatedList";
import { enrichOne, scanPhotos } from "./scan";
import { currentSession, useShelf } from "./store";
import { BookSummary, needsSummaryFetch } from "./summary";
import { CameraScan } from "./CameraScan";
import { bookTitle, CoverGrid } from "./CoverGrid";
import { CoverFace } from "./CoverFace";
import { ShelfChat } from "./ShelfChat";
import { MapView } from "./MapView";
import { popBack } from "./back-stack";
import { DataNotice } from "./DataNotice";
import { acceptNotice, noticeAccepted, PRIVACY_URL } from "./legal";
import { isNativeApp, ShelfNative } from "./native";
import { loadProfile, type Profile } from "./profile";
import { ProfileGate } from "./ProfileGate";
import { SPLASH_MS, Splash } from "./Splash";
import { StillCallouts } from "./StillCallouts";
import { activeWalk, endWalk } from "./walk";

// One fetch per book per launch. Retry on the card is the way to ask again after a failure.
const summaryFetches = new Set<string>();

// Edge-to-edge WebViews draw under the system bars, so dialogs keep clear of both.
const DIALOG_INSETS = {
  paddingTop: "calc(1rem + env(safe-area-inset-top, 0px))",
  paddingBottom: "calc(1rem + env(safe-area-inset-bottom, 0px))",
} as const;

const TABS = [
  ["shelf", "Shelf"],
  ["rated", "Top Rated"],
  ["genres", "Genres"],
  ["map", "Map"],
] as const;

export function App() {
  const shelf = useShelf();
  const session = currentSession(shelf);
  const books = useMemo(() => withScores(session?.books ?? []), [session?.books]);
  const [drawer, setDrawer] = useState(false);
  const [editing, setEditing] = useState<Book | null>(null);
  const [detail, setDetail] = useState<Book | null>(null);
  const [rawOrder, setRawOrder] = useState(false);
  const [notice, setNotice] = useState("");
  const [live, setLive] = useState(true);
  const [splash, setSplash] = useState(true);
  const [dataNotice, setDataNotice] = useState(false);
  // The camera waits until the saved profile is known, so the quiz is never opened under its prompt.
  const [profileReady, setProfileReady] = useState(false);
  const [profileGate, setProfileGate] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [offline, setOffline] = useState(typeof navigator !== "undefined" && navigator.onLine === false);
  const [stillPhoto, setStillPhoto] = useState<{ url: string; captureId: string } | null>(null);
  const latestUpload = useRef<string | null>(null);

  const backRef = useRef({ splash, dataNotice, detail: false, editing: false, drawer, profileGate, live });
  backRef.current = { splash, dataNotice, detail: Boolean(detail), editing: Boolean(editing), drawer, profileGate, live };

  useEffect(() => {
    void shelf.hydrate();
  }, [shelf.hydrate]);

  useEffect(() => {
    const refresh = () => {
      if (!isNativeApp()) {
        setOffline(navigator.onLine === false);
        return;
      }
      void ShelfNative.isOnline().then((status) => setOffline(!status.online)).catch(() => setOffline(navigator.onLine === false));
    };
    const online = () => refresh();
    const gone = () => setOffline(true);
    window.addEventListener("online", online);
    window.addEventListener("offline", gone);
    refresh();
    const subscription = isNativeApp() ? NativeApp.addListener("appStateChange", ({ isActive }) => { if (isActive) refresh(); }) : null;
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", gone);
      if (subscription) void subscription.then((handle) => handle.remove());
    };
  }, []);

  useEffect(() => {
    if (!isNativeApp()) return;
    const subscription = NativeApp.addListener("backButton", () => {
      const state = backRef.current;
      if (state.splash) return;
      // Leaving is not agreeing; the notice is there again on return.
      if (state.dataNotice) {
        void NativeApp.minimizeApp();
        return;
      }
      if (state.editing) {
        setEditing(null);
        return;
      }
      if (state.detail) {
        setDetail(null);
        return;
      }
      if (state.drawer) {
        setDrawer(false);
        return;
      }
      // Back hides the quiz for this launch only. Skip inside the quiz is the lasting choice.
      if (state.profileGate) {
        setProfileGate(false);
        return;
      }
      if (popBack()) return;
      if (!state.live) {
        setLive(true);
        return;
      }
      // Minimizing keeps the walk session; exiting would end it.
      void NativeApp.minimizeApp();
    });
    return () => {
      void subscription.then((handle) => handle.remove());
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setSplash(false), SPLASH_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!splash && !noticeAccepted()) setDataNotice(true);
  }, [splash]);

  useEffect(() => {
    if (splash || dataNotice || !noticeAccepted()) return;
    let cancelled = false;
    void loadProfile().catch(() => null).then((loaded) => {
      if (cancelled) return;
      setProfile(loaded);
      if (!loaded) setProfileGate(true);
      setProfileReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [splash, dataNotice]);

  useEffect(() => () => {
    if (stillPhoto) URL.revokeObjectURL(stillPhoto.url);
  }, [stillPhoto]);

  // The scan sheet reads book.summary. A top-rated row opens the same card. If the rating
  // landed before enrichment, and that lookup is no longer running, ask for the summary now.
  useEffect(() => {
    if (!detail) return;
    const book = books.find((item) => item.key === detail.key) ?? detail;
    if (!needsSummaryFetch(book, Boolean(shelf.progress))) return;
    if (summaryFetches.has(book.key)) return;
    summaryFetches.add(book.key);
    void enrichOne(
      book.key,
      book.detections[0]?.title ?? book.canonicalTitle ?? book.key,
      book.detections[0]?.author ?? null,
    );
  }, [books, detail, shelf.progress]);

  async function onFiles(list: FileList | File[]) {
    const files = [...list].filter((file) => file.type.startsWith("image/") || /\.(jpe?g|png|heic|webp)$/i.test(file.name));
    if (!files.length) return;
    const captureId = crypto.randomUUID();
    latestUpload.current = captureId;
    setStillPhoto((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return files.length === 1 ? { url: URL.createObjectURL(files[0]), captureId } : null;
    });
    setLive(false);
    setNotice("");
    try {
      await scanPhotos(files, { captureId });
    } catch (err) {
      setStillPhoto((current) => {
        if (current?.captureId === captureId) URL.revokeObjectURL(current.url);
        return current?.captureId === captureId ? null : current;
      });
      if (latestUpload.current === captureId) setNotice(err instanceof Error ? err.message : "The scan failed.");
    }
  }

  const rated = topRated(rawOrder ? books.map((book) => ({ ...book, score: book.avgRating })) : books);
  const sections = genreSections(books);
  const strong = sections.filter((section) => section.ratedCount >= 2);
  const also = sections.filter((section) => section.ratedCount < 2);

  return (
    <div className="mx-auto min-h-dvh max-w-3xl px-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))] pt-[calc(1.25rem+env(safe-area-inset-top,0px))]">
      <header className="mb-4 flex items-end justify-between gap-3">
        <div>
          <p className="mono text-xs uppercase tracking-[0.14em] text-[#6a584d]">Library shelf</p>
          <h1 className="display whitespace-nowrap text-[30px] leading-none">Shelf Scanner</h1>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          {/* Over the camera the toggle floats top right; on the page it sits above Sessions instead of covering it. */}
          <button
            className={`whitespace-nowrap rounded-full bg-[#1f1a17] px-3 py-1 text-sm text-[#fffaf6] ${live ? "fixed right-4 z-50" : ""}`}
            style={live ? { top: "calc(env(safe-area-inset-top, 0px) + 1rem)" } : undefined}
            type="button"
            aria-pressed={live}
            onClick={() => setLive((on) => !on)}
          >
            {live ? "Open Shelf" : "Back to Live View"}
          </button>
          <button className="whitespace-nowrap rounded-full border border-[#1f1a17] px-3 py-1 text-sm" type="button" onClick={() => setDrawer(true)}>
            Sessions
          </button>
        </div>
      </header>

      {!session && (
        <Capture notice={notice} onFiles={onFiles} />
      )}

      {session && (
        <>
          <ShelfChat key={session.id} books={books} walkId={session.mode === "walk" ? session.id : null} />
          {shelf.progress && <p className="mb-3 text-sm text-[#6a584d]">{shelf.progress}</p>}
          <div className="mb-3">
            <Capture notice={notice} compact onFiles={onFiles} />
          </div>

          {shelf.tab === "shelf" && stillPhoto?.captureId === session.id && <StillCallouts url={stillPhoto.url} books={books} captureId={session.id} />}

          {shelf.tab === "shelf" && <CoverGrid books={books} profile={profile} onOpen={setDetail} />}

          {shelf.tab === "rated" && (
            <section>
              <label className="mb-3 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={rawOrder} onChange={(event) => setRawOrder(event.target.checked)} />
                Raw average instead of weighted rating
              </label>
              <RatedList title="Goodreads" books={rated.goodreads} onOpen={setDetail} />
              <RatedList title="Rated elsewhere" books={rated.elsewhere} onOpen={setDetail} />
              <RatedList title="No rating found" books={rated.unrated} onOpen={setDetail} />
            </section>
          )}

          {shelf.tab === "genres" && (
            <section className="space-y-4">
              <h2 className="display text-xl">Strongest genres on this shelf</h2>
              {strong.map((section) => (
                <GenreBlock key={section.genre} genre={GENRE_LABELS[section.genre]} books={section.books} best={section.best} />
              ))}
              {also.length > 0 && (
                <div>
                  <h3 className="mono mb-2 text-xs uppercase tracking-[0.06em] text-[#6a584d]">Also on this shelf</h3>
                  <ul className="space-y-1 text-sm">
                    {also.flatMap((section) => section.books).map((book) => (
                      <li key={book.key}>{book.canonicalTitle ?? book.key}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          {shelf.tab === "map" && <MapView books={books} />}
        </>
      )}

      {offline && (
        <p className="pointer-events-none fixed inset-x-4 z-[75] rounded-xl bg-[#1f1a17] px-3 py-2 text-center text-sm text-[#fffaf6]" style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 5rem)" }} role="status">
          You are offline. Shelf reads need a connection.
        </p>
      )}
      <nav className="fixed inset-x-0 bottom-0 border-t border-[#ede6df] bg-[#fffaf6]/90 px-3 py-2 backdrop-blur-md" style={{ paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom, 0px))" }}>
        <div className="mx-auto grid max-w-3xl grid-cols-4 gap-1" role="tablist">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={shelf.tab === id}
              className={`whitespace-nowrap rounded-full p-2 text-sm ${shelf.tab === id ? "bg-[#1f1a17] text-[#fffaf6]" : "text-[#1f1a17]"}`}
              type="button"
              onClick={() => shelf.setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </nav>

      {drawer && (
        <aside className="fixed inset-0 z-20 bg-black/30" onClick={() => setDrawer(false)}>
          <div
            className="ml-auto flex h-full w-80 flex-col overflow-auto bg-[#f8f4ef] p-4"
            style={{ paddingTop: "calc(1rem + env(safe-area-inset-top, 0px))", paddingBottom: "calc(1rem + env(safe-area-inset-bottom, 0px))" }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h2 className="display text-2xl">Sessions</h2>
              <button type="button" onClick={() => setDrawer(false)}>Close</button>
            </div>
            <ul className="space-y-2">
              {shelf.sessions.map((item) => (
                <li key={item.id}>
                  <button className="row w-full px-3 py-2 text-left" type="button" onClick={() => { shelf.openSession(item.id); setDrawer(false); }}>
                    {new Date(item.createdAt).toLocaleString()} · {item.books.length} books
                  </button>
                </li>
              ))}
            </ul>
            {activeWalk() && (
              <button
                className="mt-4 self-start text-sm underline"
                type="button"
                onClick={() => {
                  endWalk();
                  setDrawer(false);
                  setLive(true);
                }}
              >
                New walk
              </button>
            )}
            <button
              className="mt-4 self-start text-sm underline"
              type="button"
              onClick={() => {
                if (!window.confirm("Clear every saved shelf on this phone? This cannot be undone.")) return;
                shelf.clearLocal();
                setStillPhoto(null);
                setDrawer(false);
              }}
            >
              Clear
            </button>
            <a className="mt-auto pt-6 text-sm text-[#6a584d] underline" href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">
              Privacy policy
            </a>
          </div>
        </aside>
      )}

      {/* Mounted for the whole app run, so a walk's tracking and the places it remembers survive opening the Shelf. */}
      <CameraScan hidden={!live} onClose={() => setLive(false)} paused={!live || splash || dataNotice || !noticeAccepted() || !profileReady || profileGate} profile={profile} />

      {splash && <Splash />}

      {dataNotice && (
        <DataNotice onAgree={() => {
          acceptNotice();
          setDataNotice(false);
        }} />
      )}

      {profileGate && (
        <ProfileGate onDone={() => {
          void loadProfile().then((loaded) => {
            setProfile(loaded);
            setProfileGate(false);
          });
        }} />
      )}

      {detail && (
        <CoverDetail
          book={books.find((book) => book.key === detail.key) ?? detail}
          onClose={() => setDetail(null)}
          onEdit={() => {
            setEditing(books.find((book) => book.key === detail.key) ?? detail);
            setDetail(null);
          }}
          onRetry={() => {
            const book = books.find((item) => item.key === detail.key) ?? detail;
            void enrichOne(book.key, book.detections[0]?.title ?? book.key, book.detections[0]?.author ?? null);
          }}
        />
      )}

      {editing && (
        <EditDialog
          book={editing}
          onClose={() => setEditing(null)}
          onSave={async (title, author) => {
            setEditing(null);
            await enrichOne(editing.key, title, author);
          }}
        />
      )}
    </div>
  );
}

function Capture({ onFiles, notice, compact = false }: { onFiles: (files: FileList | File[]) => void; notice: string; compact?: boolean }) {
  return (
    <div
      className={`rounded-[18px] border border-dashed border-[#cdbfb2] bg-white/70 p-4 ${compact ? "" : "py-10 text-center"}`}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onFiles(event.dataTransfer.files);
      }}
    >
      <span className="display block text-lg font-normal">{compact ? "Add another photo" : "Photograph a shelf"}</span>
      <span className="mt-1 block text-sm text-[#6a584d]">Straight on, one or two rows, no glare.</span>
      <label className="mt-3 block text-sm">
        Shelf photo
        <input
          aria-label="Shelf photo"
          className="mt-1 block w-full"
          type="file"
          accept="image/*"
          // A capture input asks for the camera on Android and opens nothing when it is denied,
          // which is exactly when this fallback is needed. The system picker needs no permission.
          capture={isNativeApp() ? undefined : "environment"}
          multiple
          onChange={(event) => event.target.files && onFiles(event.target.files)}
        />
      </label>
      {notice && <p className="mt-2 text-sm text-[#dc2626]">{notice}</p>}
    </div>
  );
}

function CoverDetail({ book, onClose, onEdit, onRetry }: { book: Book; onClose: () => void; onEdit: () => void; onRetry: () => void }) {
  const title = bookTitle(book);
  return (
    <div className="fixed inset-0 z-30 grid place-items-end bg-black/30 p-4 sm:place-items-center" style={DIALOG_INSETS} role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[80dvh] w-full max-w-md overflow-auto rounded-[18px] bg-[#f8f4ef] p-4">
        <button className="float-right text-sm underline" type="button" onClick={onClose}>Close</button>
        <CoverFace book={book} className="mb-3 h-40 w-28 rounded-lg object-cover" />
        <BookCard book={book} onEdit={onEdit} onRetry={onRetry} />
      </div>
    </div>
  );
}

function BookCard({ book, onEdit, onRetry }: { book: Book; onEdit: () => void; onRetry: () => void }) {
  const title = book.canonicalTitle ?? book.detections[0]?.title ?? "Unread spine";
  const spine = book.detections[0]?.spineText;
  return (
    <div className="card p-4 shadow-[0_8px_24px_rgba(22,15,11,0.06)]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="display text-xl leading-tight">{book.mark ? `${book.mark} ` : ""}{title}</h2>
          <p className="text-sm text-[#6a584d]">{book.authors.join(", ") || (book.status === "enriching" ? "Looking it up" : "Author unknown")}</p>
        </div>
        {book.avgRating != null && <span className="text-sm">{book.avgRating.toFixed(2)}</span>}
      </div>
      <BookSummary book={book} />
      <div className="mt-2 flex flex-wrap gap-2 text-xs">
        {book.status === "unmatched" && <span>Couldn&apos;t verify</span>}
        {book.status === "error" && <button type="button" onClick={onRetry}>Retry</button>}
        {book.flags.includes("unverified_rating") && <span className="rounded-full bg-[#f1ebe4] px-2 py-1">Unverified rating</span>}
        {book.flags.includes("possible_mismatch") && (
          <button className="rounded-full bg-[#ffe1d4] px-2 py-1" type="button" onClick={onEdit}>
            Spine: {spine}
          </button>
        )}
        {(book.status === "unmatched" || book.flags.includes("possible_mismatch")) && (
          <button className="underline" type="button" onClick={onEdit}>Edit</button>
        )}
      </div>
    </div>
  );
}

function GenreBlock({ genre, books, best }: { genre: string; books: Book[]; best: Book | null }) {
  return (
    <article className="card p-4">
      <h3 className="display text-lg">{genre}</h3>
      {best && <p className="mt-1">Best: {best.canonicalTitle ?? best.key}</p>}
      <ul className="mt-2 space-y-1 text-sm text-[#6a584d]">
        {books.filter((book) => book.key !== best?.key).map((book) => (
          <li key={book.key}>{book.canonicalTitle ?? book.key}</li>
        ))}
      </ul>
    </article>
  );
}

function EditDialog({ book, onClose, onSave }: { book: Book; onClose: () => void; onSave: (title: string, author: string | null) => Promise<void> }) {
  const [title, setTitle] = useState(book.canonicalTitle ?? book.detections[0]?.title ?? "");
  const [author, setAuthor] = useState(book.authors[0] ?? book.detections[0]?.author ?? "");
  return (
    <div className="fixed inset-0 z-30 grid place-items-end bg-black/30 p-4 sm:place-items-center" style={DIALOG_INSETS} role="dialog" aria-modal="true">
      <form
        className="w-full max-w-md rounded-[18px] bg-[#f8f4ef] p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave(title, author || null);
        }}
      >
        <h2 className="display text-2xl">Edit this reading</h2>
        <p className="mt-2 text-sm text-[#6a584d]">{book.detections[0]?.spineText || "No spine text was captured."}</p>
        <label className="mt-3 block text-sm">
          Title
          <input className="row mt-1 w-full px-3 py-2" value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="mt-3 block text-sm">
          Author
          <input className="row mt-1 w-full px-3 py-2" value={author} onChange={(event) => setAuthor(event.target.value)} />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="rounded-full bg-[#1f1a17] px-3 py-1 text-[#fffaf6]" type="submit">Save</button>
        </div>
      </form>
    </div>
  );
}
