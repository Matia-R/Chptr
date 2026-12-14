"use client";

import { motion } from "framer-motion";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { SAVE_FEEDBACK_CONTENT_TRANSITION } from "~/app/_components/save-feedback-label";
import { useAccountSettingsStore } from "~/hooks/use-account-settings";

const BIO_EASE = SAVE_FEEDBACK_CONTENT_TRANSITION.ease;
const BIO_MOTION_S = 0.28;
const BIO_MOTION_MS = BIO_MOTION_S * 1000;
const BIO_EASE_CSS = `cubic-bezier(${BIO_EASE.join(", ")})`;

/** Dialog close is `duration-200`. The mobile drawer uses Vaul's 500ms. */
function editorCloseDelay() {
  return window.matchMedia("(max-width: 767px)").matches ? 500 : 200;
}

function usePrefersReducedMotion() {
  const [reduce, setReduce] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduce(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  return reduce;
}

/**
 * Public author bio. Stays mounted so a later add, edit, or remove can ease
 * the height — and the Writing section below it — instead of popping.
 * The first paint uses the server value with no intro.
 * A change that lands while Edit profile is open waits until that surface
 * has closed, so the motion plays on the page rather than under the scrim.
 */
export function AuthorBio({ text }: { text: string | null }) {
  const reduceMotion = usePrefersReducedMotion();
  const dialogOpen = useAccountSettingsStore((state) => state.isOpen);
  const [visibleText, setVisibleText] = useState(text);
  const [open, setOpen] = useState(Boolean(text));
  const [slideIn, setSlideIn] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [motionOn, setMotionOn] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(Boolean(text));
  const editorWasOpen = useRef(false);
  /** Epoch ms when a close-triggered update may apply. Survives effect restarts. */
  const closeReadyAt = useRef<number | null>(null);
  const motionOnRef = useRef(false);
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;

  const measure = () => {
    const el = contentRef.current;
    if (!el) return 0;
    return Math.round(el.getBoundingClientRect().height * 100) / 100;
  };

  useLayoutEffect(() => {
    if (motionOnRef.current) return;
    setHeight(open ? measure() : 0);
  }, [open, visibleText]);

  useEffect(() => {
    motionOnRef.current = true;
    const id = window.requestAnimationFrame(() => setMotionOn(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    if (!motionOnRef.current) return;
    setHeight(open ? measure() : 0);
  }, [open, visibleText]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    let skip = true;
    const observer = new ResizeObserver(() => {
      if (skip) {
        skip = false;
        return;
      }
      if (!motionOnRef.current || !openRef.current) return;
      const next = Math.round(el.getBoundingClientRect().height * 100) / 100;
      setHeight((current) =>
        current !== null && Math.abs(current - next) < 0.5 ? current : next,
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (dialogOpen) {
      editorWasOpen.current = true;
      closeReadyAt.current = null;
      return;
    }

    if (editorWasOpen.current) {
      closeReadyAt.current = Date.now() + editorCloseDelay();
      editorWasOpen.current = false;
    }

    const readyAt = closeReadyAt.current;
    const delay = readyAt == null ? 0 : Math.max(0, readyAt - Date.now());

    const id = window.setTimeout(() => {
      closeReadyAt.current = null;
      const nextOpen = Boolean(text);
      setSlideIn(!openRef.current && nextOpen && !reduceRef.current);
      if (text) setVisibleText(text);
      openRef.current = nextOpen;
      setOpen(nextOpen);
    }, delay);

    return () => window.clearTimeout(id);
  }, [dialogOpen, text]);

  useEffect(() => {
    if (open || !visibleText) return;

    const id = window.setTimeout(
      () => setVisibleText(null),
      reduceMotion || !motionOn ? 0 : BIO_MOTION_MS,
    );
    return () => window.clearTimeout(id);
  }, [open, visibleText, reduceMotion, motionOn]);

  const expanded = open && (height === null || height > 0);
  const shellHeight = height === null ? (open ? "auto" : 0) : open ? height : 0;

  return (
    <div
      className="overflow-hidden"
      style={{
        height: shellHeight,
        opacity: expanded ? 1 : 0,
        transition:
          motionOn && !reduceMotion
            ? `height ${BIO_MOTION_MS}ms ${BIO_EASE_CSS}, opacity ${BIO_MOTION_MS}ms ${BIO_EASE_CSS}`
            : "none",
      }}
      aria-hidden={open ? undefined : true}
    >
      <div ref={contentRef}>
        {visibleText ? (
          <motion.p
            initial={slideIn ? { y: -6 } : false}
            animate={{ y: 0 }}
            transition={
              reduceMotion || !slideIn
                ? { duration: 0 }
                : { duration: BIO_MOTION_S, ease: BIO_EASE }
            }
            className="whitespace-pre-wrap break-words pt-4 font-sans text-[15px] font-normal leading-normal text-muted-foreground"
          >
            {visibleText}
          </motion.p>
        ) : null}
      </div>
    </div>
  );
}
