import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Search } from "lucide-react";

// PawCruz-styled dropdowns for EVERY <select> in the app, without touching
// each page: the page keeps its own <select> (same value, onChange, ref,
// validation and CSS), but its native popup is blocked and this list opens
// instead. Picking an option sets the select's value and fires a normal
// "change" event, so React's onChange runs exactly as before.
//
// Skipped: <select multiple>, <select size="..">, disabled selects, and any
// select marked data-native="true".

const SEARCH_THRESHOLD = 8;
const LIST_MAX_HEIGHT = 300;
const setSelectValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;

function enhanceable(select) {
  return select instanceof HTMLSelectElement
    && !select.multiple
    && !select.hasAttribute("size")
    && !select.disabled
    && select.dataset.native !== "true";
}

function readOptions(select) {
  const rows = [];
  Array.from(select.children).forEach((child) => {
    if (child instanceof HTMLOptGroupElement) {
      rows.push({ group: child.label });
      Array.from(child.children).forEach((option) => rows.push({
        value: option.value, label: option.textContent, disabled: option.disabled || child.disabled, hidden: option.hidden,
      }));
    } else if (child instanceof HTMLOptionElement) {
      rows.push({ value: child.value, label: child.textContent, disabled: child.disabled, hidden: child.hidden });
    }
  });
  return rows.filter((row) => !row.hidden);
}

export default function SelectEnhancer() {
  const [select, setSelect] = useState(null);
  const [options, setOptions] = useState([]);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [rect, setRect] = useState(null);
  const popupRef = useRef(null);
  const listRef = useRef(null);
  const searchRef = useRef(null);
  const selectRef = useRef(null);
  selectRef.current = select;

  const close = useCallback((refocus = true) => {
    const current = selectRef.current;
    setSelect(null);
    setQuery("");
    setActive(-1);
    if (refocus && current?.isConnected) current.focus({ preventScroll: true });
  }, []);

  const open = useCallback((target) => {
    const rows = readOptions(target);
    setOptions(rows);
    setQuery("");
    const selectedIndex = rows.findIndex((row) => !row.group && row.value === target.value);
    setActive(selectedIndex);
    setRect(target.getBoundingClientRect());
    setSelect(target);
  }, []);

  const choose = useCallback((row) => {
    const target = selectRef.current;
    if (!target || !row || row.group || row.disabled) return;
    if (target.value !== row.value) {
      setSelectValue.call(target, row.value);
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    }
    close(true);
  }, [close]);

  const visible = query
    ? options.filter((row) => !row.group && row.label.toLowerCase().includes(query.toLowerCase()))
    : options;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const activeRef = useRef(active);
  activeRef.current = active;

  // Block the native popup and open ours instead.
  useEffect(() => {
    function onPointerDown(event) {
      if (event.type === "mousedown" && event.button !== 0) return;
      const target = event.target instanceof Element ? event.target.closest("select") : null;
      if (target && enhanceable(target)) {
        event.preventDefault();
        target.focus({ preventScroll: true });
        if (selectRef.current === target) close(false);
        else open(target);
        return;
      }
      // Click outside the open list closes it.
      if (selectRef.current && !popupRef.current?.contains(event.target)) close(false);
    }

    function onKeyDown(event) {
      const current = selectRef.current;
      if (!current) {
        const target = event.target;
        if (!(target instanceof HTMLSelectElement) || !enhanceable(target)) return;
        const opens = ["ArrowDown", "ArrowUp", "Enter", " ", "F4"].includes(event.key) || (event.altKey && event.key === "ArrowDown");
        if (opens) {
          event.preventDefault();
          open(target);
        }
        return;
      }

      const rows = visibleRef.current;
      const move = (from, step) => {
        let index = from;
        for (let tries = 0; tries < rows.length; tries += 1) {
          index += step;
          if (index < 0 || index >= rows.length) return from;
          if (!rows[index].group && !rows[index].disabled) return index;
        }
        return from;
      };

      if (event.key === "Escape") { event.preventDefault(); close(true); return; }
      if (event.key === "Tab") { close(false); return; }
      if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => move(index, 1)); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => move(index, -1)); return; }
      if (event.key === "Home") { event.preventDefault(); setActive(move(-1, 1)); return; }
      if (event.key === "End") { event.preventDefault(); setActive(move(rows.length, -1)); return; }
      if (event.key === "Enter" || (event.key === " " && event.target !== searchRef.current)) {
        event.preventDefault();
        choose(rows[activeRef.current]);
        return;
      }
      // Without a search box, typing a letter jumps to the first match.
      if (!searchRef.current && event.key.length === 1 && /\S/.test(event.key)) {
        const letter = event.key.toLowerCase();
        const index = rows.findIndex((row) => !row.group && !row.disabled && row.label.trim().toLowerCase().startsWith(letter));
        if (index >= 0) setActive(index);
      }
    }

    function onTouchStart(event) { onPointerDown(event); }

    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("touchstart", onTouchStart, { capture: true });
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, close, choose]);

  // Keep the list under its select while the page scrolls; close it if the
  // select disappears or gets disabled.
  useEffect(() => {
    if (!select) return undefined;
    const update = () => {
      if (!select.isConnected || select.disabled) { close(false); return; }
      setRect(select.getBoundingClientRect());
    };
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    const timer = window.setInterval(update, 300);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      window.clearInterval(timer);
    };
  }, [select, close]);

  useEffect(() => {
    if (select && options.filter((row) => !row.group).length > SEARCH_THRESHOLD) {
      window.setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 0);
    }
  }, [select, options]);

  // Scroll the highlighted option into view.
  useLayoutEffect(() => {
    const item = listRef.current?.querySelector(`[data-index="${active}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [active, query]);

  if (!select || !rect) return null;

  const showSearch = options.filter((row) => !row.group).length > SEARCH_THRESHOLD;
  const spaceBelow = window.innerHeight - rect.bottom;
  const listHeight = Math.min(LIST_MAX_HEIGHT + (showSearch ? 52 : 0), Math.max(spaceBelow, rect.top) - 12);
  const placeAbove = spaceBelow < Math.min(240, listHeight) && rect.top > spaceBelow;
  const width = Math.max(rect.width, 180);
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  const style = {
    left,
    width,
    maxHeight: listHeight,
    ...(placeAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
  };

  return createPortal(
    <div
      ref={popupRef}
      className={`uxs-pop${placeAbove ? " above" : ""}`}
      style={style}
      onMouseDown={(event) => { if (event.target !== searchRef.current) event.preventDefault(); }}
    >
      {showSearch && (
        <div className="uxs-search">
          <Search size={15} />
          <input
            ref={searchRef}
            value={query}
            placeholder="Search…"
            onChange={(event) => {
              const next = event.target.value;
              setQuery(next);
              const rows = next
                ? options.filter((row) => !row.group && row.label.toLowerCase().includes(next.toLowerCase()))
                : options;
              setActive(rows.findIndex((row) => !row.group && !row.disabled));
            }}
          />
        </div>
      )}
      <div ref={listRef} className="uxs-list" role="listbox">
        {visible.length === 0 && <div className="uxs-empty">No matches</div>}
        {visible.map((row, index) => (row.group ? (
          <div key={`g-${row.group}-${index}`} className="uxs-group">{row.group}</div>
        ) : (
          <div
            key={`${row.value}-${index}`}
            data-index={index}
            role="option"
            aria-selected={row.value === select.value}
            aria-disabled={row.disabled || undefined}
            className={`uxs-opt${index === active ? " active" : ""}${row.value === select.value ? " selected" : ""}${row.disabled ? " disabled" : ""}`}
            onMouseEnter={() => !row.disabled && setActive(index)}
            onClick={() => choose(row)}
          >
            <span>{row.label || " "}</span>
            {row.value === select.value && <Check size={15} />}
          </div>
        )))}
      </div>
    </div>,
    document.body,
  );
}

const CHEVRON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%232c7fb8' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E";
const CALENDAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%232c7fb8' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='18' rx='2'/%3E%3Cpath d='M16 2v4M8 2v4M3 10h18'/%3E%3C/svg%3E";

const CHECK = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23ffffff' stroke-width='3.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 12.5l4.5 4.5L19 7.5'/%3E%3C/svg%3E";
const CLEAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%237b909b' stroke-width='2.5' stroke-linecap='round'%3E%3Cpath d='M6 6l12 12M18 6L6 18'/%3E%3C/svg%3E";

/**
 * Design-only overrides for the remaining browser-drawn ("native") parts:
 * checkboxes, radios, file buttons, search clear, scrollbars, autofill,
 * Edge's extra password eye, focus ring and text highlight. CSS only --
 * nothing here changes what any control does.
 */
const NATIVE_LOOK_CSS = `
  input[type="checkbox"]:not([data-native="true"]),
  input[type="radio"]:not([data-native="true"]){
    -webkit-appearance:none;-moz-appearance:none;appearance:none;
    width:18px!important;height:18px!important;min-width:18px;min-height:18px;
    padding:0!important;margin:0;flex:none;display:inline-block;vertical-align:middle;
    border:1.6px solid #9cc7da;background-color:#fff;
    background-repeat:no-repeat;background-position:center;
    cursor:pointer;transition:background-color .15s ease,border-color .15s ease,box-shadow .15s ease
  }
  input[type="checkbox"]:not([data-native="true"]){border-radius:5px!important;background-size:13px}
  input[type="radio"]:not([data-native="true"]){border-radius:50%!important}
  input[type="checkbox"]:not([data-native="true"]):hover:not(:disabled),
  input[type="radio"]:not([data-native="true"]):hover:not(:disabled){border-color:#4da8da!important}
  input[type="checkbox"]:not([data-native="true"]):checked{
    background-color:#2c7fb8!important;border-color:#2c7fb8!important;background-image:url("${CHECK}")!important
  }
  input[type="radio"]:not([data-native="true"]):checked{
    border-color:#2c7fb8!important;background-color:#fff!important;
    background-image:radial-gradient(circle,#2c7fb8 0 4px,transparent 4.5px)!important
  }
  input[type="checkbox"]:not([data-native="true"]):focus-visible,
  input[type="radio"]:not([data-native="true"]):focus-visible{outline:0;box-shadow:0 0 0 3px rgba(77,168,218,.28)!important}
  input[type="checkbox"]:disabled,input[type="radio"]:disabled{opacity:.5;cursor:not-allowed}

  input[type="file"]::file-selector-button{
    border:1px solid #c5e8f5;background:#e7f6fc;color:#267fa9;font:inherit;font-weight:700;font-size:13.5px;
    padding:8px 14px;margin-right:10px;border-radius:10px;cursor:pointer;transition:background .15s ease
  }
  input[type="file"]::file-selector-button:hover{background:#d8f0fa}

  input[type="search"]::-webkit-search-cancel-button{
    -webkit-appearance:none;appearance:none;width:14px;height:14px;cursor:pointer;
    background:url("${CLEAR}") center/14px no-repeat
  }

  input::-ms-reveal,input::-ms-clear{display:none}

  input:-webkit-autofill,input:-webkit-autofill:hover,input:-webkit-autofill:focus,
  textarea:-webkit-autofill,select:-webkit-autofill{
    -webkit-text-fill-color:#1d3a4a;caret-color:#1d3a4a;
    -webkit-box-shadow:0 0 0 1000px #fbfeff inset!important;box-shadow:0 0 0 1000px #fbfeff inset!important;
    transition:background-color 9999s ease 0s
  }

  ::selection{background:#cfe9f6;color:#1d3a4a}

  a:focus-visible,button:focus-visible,[role="button"]:focus-visible,[tabindex]:focus-visible{
    outline:2px solid rgba(77,168,218,.65);outline-offset:2px
  }

  ::-webkit-scrollbar{width:10px;height:10px}
  ::-webkit-scrollbar-track{background:transparent}
  ::-webkit-scrollbar-thumb{background:#c3dde9;border-radius:999px;border:2px solid transparent;background-clip:content-box}
  ::-webkit-scrollbar-thumb:hover{background:#8fc0d8;background-clip:content-box}
  ::-webkit-scrollbar-corner{background:transparent}
  @-moz-document url-prefix(){html{scrollbar-color:#c3dde9 transparent;scrollbar-width:thin}}
`;

/** Shared look for the closed dropdowns/date fields and for both popups. */
export function FormControlStyles() {
  return (
    <style>{`
      select:not([multiple]):not([size]):not([data-native="true"]){
        -webkit-appearance:none;-moz-appearance:none;appearance:none;
        background-image:url("${CHEVRON}")!important;background-repeat:no-repeat!important;
        background-position:right 11px center!important;background-size:15px!important;
        padding-right:32px!important;cursor:pointer;text-overflow:ellipsis
      }
      select::-ms-expand{display:none}
      select:disabled{cursor:not-allowed}
      .ux-date-input{
        background-image:url("${CALENDAR}")!important;background-repeat:no-repeat!important;
        background-position:right 12px center!important;background-size:16px!important;
        padding-right:38px!important;cursor:pointer;caret-color:transparent;
        max-width:100%;min-width:0;box-sizing:border-box;text-overflow:ellipsis
      }
      .ux-date-input:disabled{cursor:not-allowed}
      ${NATIVE_LOOK_CSS}

      .uxs-pop,.uxd-pop{position:fixed;z-index:2147482500;background:#fff;border:1px solid #d3e7f0;border-radius:14px;
        box-shadow:0 18px 44px rgba(16,50,67,.20);font-family:inherit;animation:ux-pop-in .14s ease-out;color:#1d3a4a}
      .uxs-pop{display:flex;flex-direction:column;overflow:hidden}
      @keyframes ux-pop-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
      .uxs-pop.above{animation-name:ux-pop-up}
      @keyframes ux-pop-up{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
      .uxs-search{display:flex;align-items:center;gap:8px;margin:8px 8px 4px;padding:0 10px;border:1px solid #d8e8ef;border-radius:10px;background:#f6fbfd;color:#7b909b}
      .uxs-search input{flex:1;min-width:0;border:0!important;outline:0;background:transparent!important;padding:9px 0!important;font:inherit;font-size:14px;color:#1d3a4a;box-shadow:none!important}
      .uxs-list{overflow-y:auto;padding:5px;overscroll-behavior:contain}
      .uxs-opt{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 11px;border-radius:9px;font-size:14px;font-weight:500;cursor:pointer;line-height:1.35}
      .uxs-opt span{overflow-wrap:anywhere}
      .uxs-opt svg{flex-shrink:0;color:#2c7fb8}
      .uxs-opt.active{background:#eaf5fb}
      .uxs-opt.selected{color:#1f6d93;font-weight:700}
      .uxs-opt.disabled{color:#a9b8c0;cursor:not-allowed;background:transparent}
      .uxs-group{padding:9px 11px 4px;font-size:11.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:#7b909b}
      .uxs-empty{padding:12px;text-align:center;color:#7b909b;font-size:13.5px}
    `}</style>
  );
}
