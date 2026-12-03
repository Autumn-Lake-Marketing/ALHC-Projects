"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { registerPopover } from "@/components/overlay-registry";
import { LAYER } from "@/lib/layers";

// Dec 3 batch 47 (note 1): a small (i) that holds the details a card doesn't need to say out loud. It
// opens on hover (after a short pause; a mouse or pen only), and stays open when clicked, tapped, or
// opened with Enter / Space; Esc (or a click outside, or a second click) closes it and puts the focus back
// on the (i). One at a time with every other popover (overlay registry), so the task pane's own Esc never
// closes the pane under it. Works at 390 px (the panel is at most the screen's width less 16 px).

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 120;
const PANEL_WIDTH = 288;

export function InfoHint({
  label,
  children,
  align = "end",
  className = "",
}: {
  // What it explains ("Approval details"): the (i)'s accessible name and the panel's.
  label: string;
  children: ReactNode;
  // Which edge of the (i) the panel lines up with.
  align?: "start" | "end";
  className?: string;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const panelId = useId();

  const clearTimers = () => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  };

  const close = useCallback((refocus = false) => {
    clearTimers();
    setOpen(false);
    setPinned(false);
    if (refocus) buttonRef.current?.focus();
  }, []);

  // Where it opens: under the (i), lined up with the chosen edge, kept 8 px inside the window.
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
    const wanted = align === "end" ? rect.right - width : rect.left;
    const left = Math.min(Math.max(8, wanted), Math.max(8, window.innerWidth - width - 8));
    setPosition({ top: rect.bottom + 6, left });
  }, [open, align]);

  // Flip above the (i) when it would run off the bottom.
  useLayoutEffect(() => {
    if (!open || !position || !panelRef.current || !buttonRef.current) return;
    const panel = panelRef.current.getBoundingClientRect();
    if (panel.bottom > window.innerHeight - 8) {
      const rect = buttonRef.current.getBoundingClientRect();
      const top = Math.max(8, rect.top - panel.height - 6);
      if (top !== position.top) setPosition({ ...position, top });
    }
  }, [open, position]);

  // While it's open it's one of the app's popovers: opening another (or a modal) closes it.
  useEffect(() => {
    if (!open) return;
    return registerPopover(
      {
        close: () => close(),
        contains: (node) => Boolean(buttonRef.current?.contains(node) || panelRef.current?.contains(node)),
      },
      buttonRef.current,
    );
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Ours, not the pane's: the pane (and the Review tab) skip a handled Escape.
      e.preventDefault();
      close(true);
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      close();
    };
    const onScroll = (e: Event) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      close();
    };
    const onResize = () => close();
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close]);

  useEffect(() => clearTimers, []);

  const enter = (pointerType: string) => {
    if (pointerType === "touch") return;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    if (open) return;
    openTimer.current = setTimeout(() => setOpen(true), OPEN_DELAY_MS);
  };
  const leave = (pointerType: string) => {
    if (pointerType === "touch" || pinned) return;
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
    closeTimer.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-info-hint=""
        onPointerEnter={(e) => enter(e.pointerType)}
        onPointerLeave={(e) => leave(e.pointerType)}
        onClick={(e) => {
          // A click, tap, Enter, or Space pins it open; again closes it.
          e.stopPropagation();
          clearTimers();
          if (open && pinned) close();
          else {
            setPinned(true);
            setOpen(true);
          }
        }}
        className={`btn-icon size-6 shrink-0 text-zinc-400 hover:text-zinc-700 aria-expanded:text-zinc-700 ${className}`}
      >
        <Info className="size-3.5" aria-hidden />
      </button>
      {open && position && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role="dialog"
              aria-label={label}
              data-info-hint-panel=""
              onPointerEnter={(e) => enter(e.pointerType)}
              onPointerLeave={(e) => leave(e.pointerType)}
              onClick={(e) => e.stopPropagation()}
              style={{ position: "fixed", top: position.top, left: position.left }}
              className={`${LAYER.floating} w-72 max-w-[calc(100vw-16px)] rounded-lg border border-zinc-200 bg-white p-3 text-left text-xs leading-[17px] text-zinc-700 shadow-lg`}
            >
              {children}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

// The usual body of an InfoHint: label / value rows.
export function InfoRows({ rows }: { rows: readonly { label: string; value: ReactNode; tone?: "danger" | "muted" }[] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5" data-info-rows="">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-zinc-500">{row.label}</dt>
          <dd className={`min-w-0 ${row.tone === "danger" ? "font-medium text-red-700" : row.tone === "muted" ? "text-zinc-500" : "text-zinc-800"}`}>
            {row.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
