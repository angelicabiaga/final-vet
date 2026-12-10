import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// PawCruz-styled tooltips for every element with a title="..." in the app,
// without touching each page. Same text as before -- only the look changes:
// on hover (mouse) or keyboard focus, the title is moved to data-tip so the
// browser's own grey tooltip doesn't also appear, and this one shows instead.
//
// Skipped: form fields (their title can be part of validation messages),
// SVG/chart elements, iframes, and anything marked data-native-title.

const SHOW_DELAY_MS = 250;
const SKIP_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "IFRAME", "OPTION"]);

function tipTarget(node) {
  let el = node instanceof Element ? node : null;
  while (el && el !== document.body) {
    if (el instanceof HTMLElement && !SKIP_TAGS.has(el.tagName) && !el.hasAttribute("data-native-title")) {
      const title = el.getAttribute("title");
      if (title && title.trim()) return el;
      if (el.dataset.tip) return el;
    }
    el = el.parentElement;
  }
  return null;
}

// Move title -> data-tip (keeps an accessible name for icon-only buttons).
function claimTitle(el) {
  const title = el.getAttribute("title");
  if (title && title.trim()) {
    el.dataset.tip = title;
    el.removeAttribute("title");
    const hasName = el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.textContent.trim();
    if (!hasName) el.setAttribute("aria-label", title);
  }
  return el.dataset.tip || "";
}

export default function TooltipEnhancer() {
  const [tip, setTip] = useState(null); // { text, rect }
  const [pos, setPos] = useState(null);
  const tipRef = useRef(null);
  const timerRef = useRef(0);
  const currentRef = useRef(null);

  useEffect(() => {
    const hide = () => {
      window.clearTimeout(timerRef.current);
      currentRef.current = null;
      setTip(null);
      setPos(null);
    };

    const showFor = (el, immediate = false) => {
      const text = claimTitle(el);
      if (!text) return;
      currentRef.current = el;
      window.clearTimeout(timerRef.current);
      const reveal = () => {
        if (currentRef.current !== el || !el.isConnected) return;
        setTip({ text: el.dataset.tip || text, rect: el.getBoundingClientRect() });
      };
      if (immediate) reveal();
      else timerRef.current = window.setTimeout(reveal, SHOW_DELAY_MS);
    };

    function onPointerOver(event) {
      if (event.pointerType && event.pointerType !== "mouse") return;
      const el = tipTarget(event.target);
      if (!el) { if (currentRef.current) hide(); return; }
      if (el === currentRef.current) return;
      showFor(el);
    }

    function onPointerOut(event) {
      const el = currentRef.current;
      if (!el) return;
      if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return;
      hide();
    }

    function onFocusIn(event) {
      const el = tipTarget(event.target);
      if (!el || el !== event.target) return;
      // Only for keyboard focus, not every mouse click.
      if (typeof el.matches === "function" && !el.matches(":focus-visible")) return;
      showFor(el, true);
    }

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", hide, true);
    document.addEventListener("pointerdown", hide, true);
    const onKey = (event) => { if (event.key === "Escape") hide(); };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.clearTimeout(timerRef.current);
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", hide, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, []);

  // Place above the element (or below if there's no room), kept on screen.
  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return;
    const box = tipRef.current.getBoundingClientRect();
    const { rect } = tip;
    let top = rect.top - box.height - 8;
    let below = false;
    if (top < 8) { top = rect.bottom + 8; below = true; }
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - box.width / 2), window.innerWidth - box.width - 8);
    const arrow = Math.min(Math.max(12, rect.left + rect.width / 2 - left), box.width - 12);
    setPos({ top, left, below, arrow });
  }, [tip]);

  if (!tip) return null;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      className={`uxt-tip${pos?.below ? " below" : ""}`}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, "--uxt-arrow": `${pos?.arrow ?? 0}px`, visibility: pos ? "visible" : "hidden" }}
    >
      {tip.text}
      <style>{`
        .uxt-tip{position:fixed;z-index:2147482800;max-width:260px;padding:7px 11px;border-radius:9px;
          background:#1d3a4a;color:#fff;font-family:inherit;font-size:12.5px;font-weight:600;line-height:1.4;
          box-shadow:0 8px 22px rgba(10,32,46,.25);pointer-events:none;white-space:pre-line;overflow-wrap:anywhere;
          animation:uxt-in .12s ease-out}
        .uxt-tip::after{content:"";position:absolute;left:var(--uxt-arrow);top:100%;transform:translateX(-50%);
          border:6px solid transparent;border-top-color:#1d3a4a}
        .uxt-tip.below::after{top:auto;bottom:100%;border-top-color:transparent;border-bottom-color:#1d3a4a}
        @keyframes uxt-in{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}
      `}</style>
    </div>,
    document.body,
  );
}
