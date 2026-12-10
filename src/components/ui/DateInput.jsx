import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";

// PawCruz-styled date field, used instead of <input type="date">.
// Same props the pages already pass (value "YYYY-MM-DD", onChange, min, max,
// required, disabled, className, ref ...). onChange receives an event-like
// object, so existing handlers that read event.target.value keep working.
//
// Blackout (optional): isDateDisabled(iso) returns false, or { label, tone }
// to grey out a day the user can't pick (e.g. "Fully booked"). The label
// shows on hover. onViewChange(year, monthIndex) tells the caller which
// month is on screen so it can load that month; blackoutLoading dims the
// days meanwhile; legend = [{ label, tone }] is shown under the calendar.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

const pad = (n) => String(n).padStart(2, "0");
const toIso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
function parseIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]) - 1, d: Number(match[3]) };
}
function todayIso() {
  const now = new Date();
  return toIso(now.getFullYear(), now.getMonth(), now.getDate());
}
export function formatDisplayDate(value) {
  const parts = parseIso(value);
  if (!parts) return "";
  return `${MONTHS[parts.m].slice(0, 3)} ${parts.d}, ${parts.y}`;
}
function addDaysIso(iso, days) {
  const p = parseIso(iso);
  const date = new Date(p.y, p.m, p.d + days);
  return toIso(date.getFullYear(), date.getMonth(), date.getDate());
}
function addMonthsIso(iso, months) {
  const p = parseIso(iso);
  const target = new Date(p.y, p.m + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return toIso(target.getFullYear(), target.getMonth(), Math.min(p.d, lastDay));
}

const DateInput = forwardRef(function DateInput(
  {
    value = "", onChange, min, max, name, id, className = "", disabled = false, required = false, placeholder = "Select date",
    isDateDisabled, onViewChange, blackoutLoading = false, legend, ...rest
  },
  ref,
) {
  const inputRef = useRef(null);
  const popupRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState("days"); // days | months | years
  const [cursor, setCursor] = useState(() => value || todayIso()); // highlighted day
  const [rect, setRect] = useState(null);

  useImperativeHandle(ref, () => inputRef.current);

  const minIso = parseIso(min) ? min : "";
  const maxIso = parseIso(max) ? max : "";
  const outOfRange = useCallback((iso) => (minIso && iso < minIso) || (maxIso && iso > maxIso), [minIso, maxIso]);
  const blackout = useCallback((iso) => (isDateDisabled ? isDateDisabled(iso) || false : false), [isDateDisabled]);
  const unpickable = useCallback((iso) => Boolean(outOfRange(iso) || blackoutLoading || blackout(iso)), [outOfRange, blackoutLoading, blackout]);

  const clampToRange = useCallback((iso) => {
    if (minIso && iso < minIso) return minIso;
    if (maxIso && iso > maxIso) return maxIso;
    return iso;
  }, [minIso, maxIso]);

  const openPicker = useCallback(() => {
    if (disabled) return;
    setCursor(clampToRange(parseIso(value) ? value : todayIso()));
    setView("days");
    setRect(inputRef.current?.getBoundingClientRect() || null);
    setOpen(true);
  }, [disabled, value, clampToRange]);

  const closePicker = useCallback(() => setOpen(false), []);

  const emit = useCallback((next) => {
    const target = { value: next, name: name || "", id: id || "" };
    onChange?.({ target, currentTarget: target, preventDefault() {}, stopPropagation() {} });
  }, [onChange, name, id]);

  const pick = (iso) => {
    if (unpickable(iso)) return;
    emit(iso);
    setOpen(false);
    inputRef.current?.focus({ preventScroll: true });
  };

  const viewYear = (parseIso(cursor) || parseIso(todayIso())).y;
  const viewMonth = (parseIso(cursor) || parseIso(todayIso())).m;
  useEffect(() => {
    if (open && onViewChange) onViewChange(viewYear, viewMonth);
  }, [open, viewYear, viewMonth, onViewChange]);

  // Follow the field while scrolling; close on outside click.
  useEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const el = inputRef.current;
      if (!el?.isConnected || el.disabled) { setOpen(false); return; }
      setRect(el.getBoundingClientRect());
    };
    const outside = (event) => {
      if (popupRef.current?.contains(event.target) || inputRef.current === event.target) return;
      setOpen(false);
    };
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("touchstart", outside, true);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
      document.removeEventListener("mousedown", outside, true);
      document.removeEventListener("touchstart", outside, true);
    };
  }, [open]);

  function onKeyDown(event) {
    if (!open) {
      if (["Enter", " ", "ArrowDown"].includes(event.key)) { event.preventDefault(); openPicker(); return; }
      if ((event.key === "Backspace" || event.key === "Delete") && !required && value) { event.preventDefault(); emit(""); return; }
      if (event.key !== "Tab") event.preventDefault();
      return;
    }
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key === "Escape") { event.preventDefault(); closePicker(); return; }
    if (event.key === "Tab") { closePicker(); return; }
    if (view !== "days") { if (event.key !== "Tab") event.preventDefault(); return; }
    if (moves[event.key]) { event.preventDefault(); setCursor((iso) => addDaysIso(iso, moves[event.key])); return; }
    if (event.key === "PageUp") { event.preventDefault(); setCursor((iso) => addMonthsIso(iso, -1)); return; }
    if (event.key === "PageDown") { event.preventDefault(); setCursor((iso) => addMonthsIso(iso, 1)); return; }
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(cursor); return; }
    event.preventDefault();
  }

  const c = parseIso(cursor) || parseIso(todayIso());
  const today = todayIso();

  function renderDays() {
    const first = new Date(c.y, c.m, 1).getDay();
    const daysInMonth = new Date(c.y, c.m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < first; i += 1) cells.push(null);
    for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);
    while (cells.length % 7) cells.push(null);
    return (
      <div className="uxd-grid">
        {WEEKDAYS.map((day) => <span key={day} className="uxd-wd">{day}</span>)}
        {cells.map((day, index) => {
          if (!day) return <span key={`e${index}`} />;
          const iso = toIso(c.y, c.m, day);
          const blocked = outOfRange(iso);
          const black = !blocked && blackout(iso);
          const loadingDay = !blocked && !black && blackoutLoading;
          const classes = [
            "uxd-day", iso === value && "selected", iso === today && "today", iso === cursor && "cursor",
            blocked && "blocked", black && `blackout tone-${black.tone || "muted"}`, loadingDay && "loading",
          ].filter(Boolean).join(" ");
          return (
            <button
              key={iso}
              type="button"
              tabIndex={-1}
              className={classes}
              disabled={blocked}
              aria-disabled={black || loadingDay ? "true" : undefined}
              title={black ? black.label : undefined}
              onClick={() => pick(iso)}
            >
              {day}
            </button>
          );
        })}
      </div>
    );
  }

  function renderMonths() {
    return (
      <div className="uxd-grid3">
        {MONTHS.map((label, index) => {
          const lastDay = toIso(c.y, index, new Date(c.y, index + 1, 0).getDate());
          const blocked = (minIso && lastDay < minIso) || (maxIso && toIso(c.y, index, 1) > maxIso);
          return (
            <button key={label} type="button" tabIndex={-1} disabled={blocked} className={`uxd-cell${index === c.m ? " selected" : ""}`}
              onClick={() => { setCursor(clampToRange(toIso(c.y, index, Math.min(c.d, new Date(c.y, index + 1, 0).getDate())))); setView("days"); }}>
              {label.slice(0, 3)}
            </button>
          );
        })}
      </div>
    );
  }

  function renderYears() {
    const start = c.y - (c.y % 12);
    return (
      <div className="uxd-grid3">
        {Array.from({ length: 12 }, (_, i) => start + i).map((year) => {
          const blocked = (minIso && `${year}-12-31` < minIso) || (maxIso && `${year}-01-01` > maxIso);
          return (
            <button key={year} type="button" tabIndex={-1} disabled={blocked} className={`uxd-cell${year === c.y ? " selected" : ""}`}
              onClick={() => { setCursor(clampToRange(toIso(year, c.m, Math.min(c.d, new Date(year, c.m + 1, 0).getDate())))); setView("months"); }}>
              {year}
            </button>
          );
        })}
      </div>
    );
  }

  const step = (dir) => {
    if (view === "days") setCursor((iso) => addMonthsIso(iso, dir));
    else if (view === "months") setCursor((iso) => addMonthsIso(iso, dir * 12));
    else setCursor((iso) => addMonthsIso(iso, dir * 144));
  };
  const title = view === "days" ? `${MONTHS[c.m]} ${c.y}` : view === "months" ? String(c.y) : `${c.y - (c.y % 12)} – ${c.y - (c.y % 12) + 11}`;

  let popup = null;
  if (open && rect) {
    const width = 300;
    const height = 360;
    const below = window.innerHeight - rect.bottom;
    const placeAbove = below < height && rect.top > below;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    const style = { left, width, ...(placeAbove ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }) };
    popup = createPortal(
      <div ref={popupRef} className="uxd-pop" style={style} role="dialog" aria-label="Choose date" onMouseDown={(event) => event.preventDefault()}>
        <div className="uxd-head">
          <button type="button" tabIndex={-1} className="uxd-nav" onClick={() => step(-1)} aria-label="Previous"><ChevronLeft size={18} /></button>
          <button type="button" tabIndex={-1} className="uxd-title" onClick={() => setView(view === "days" ? "months" : "years")}>{title}</button>
          <button type="button" tabIndex={-1} className="uxd-nav" onClick={() => step(1)} aria-label="Next"><ChevronRight size={18} /></button>
        </div>
        {view === "days" ? renderDays() : view === "months" ? renderMonths() : renderYears()}
        {view === "days" && (blackoutLoading || legend?.length) ? (
          <div className="uxd-legend">
            {blackoutLoading ? <span className="uxd-legend-loading">Checking available dates…</span> : legend.map((item) => (
              <span key={item.label}><i className={`tone-${item.tone || "muted"}`} />{item.label}</span>
            ))}
          </div>
        ) : null}
        <div className="uxd-foot">
          {!required && value ? <button type="button" tabIndex={-1} className="uxd-link muted" onClick={() => { emit(""); setOpen(false); }}>Clear</button> : <span />}
          <button type="button" tabIndex={-1} className="uxd-link" disabled={unpickable(today)} onClick={() => pick(today)}>Today</button>
        </div>
      </div>,
      document.body,
    );
  }

  return (
    <>
      <input
        {...rest}
        ref={inputRef}
        type="text"
        id={id}
        name={name}
        className={`ux-date-input ${className}`.trim()}
        value={formatDisplayDate(value)}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        inputMode="none"
        autoComplete="off"
        aria-haspopup="dialog"
        onChange={() => {}}
        onPaste={(event) => event.preventDefault()}
        onClick={() => (open ? closePicker() : openPicker())}
        onKeyDown={onKeyDown}
      />
      {popup}
      <style>{`
        .uxd-pop{padding:12px}
        .uxd-head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px}
        .uxd-title{flex:1;border:0;background:transparent;font:inherit;font-size:15px;font-weight:800;color:#1d3a4a;padding:7px;border-radius:9px;cursor:pointer}
        .uxd-title:hover,.uxd-nav:hover{background:#eef7fb}
        .uxd-nav{width:34px;height:34px;display:grid;place-items:center;border:0;background:transparent;color:#2c7fb8;border-radius:9px;cursor:pointer}
        .uxd-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px}
        .uxd-wd{text-align:center;font-size:11.5px;font-weight:800;color:#8aa0ab;padding:4px 0}
        .uxd-day{height:36px;border:0;border-radius:10px;background:transparent;font:inherit;font-size:14px;font-weight:600;color:#1d3a4a;cursor:pointer}
        .uxd-day:hover:not(:disabled){background:#eaf5fb}
        .uxd-day.today{box-shadow:inset 0 0 0 1.5px #4da8da;color:#1f6d93}
        .uxd-day.cursor:not(.selected){background:#eaf5fb}
        .uxd-day.selected{background:#2c7fb8;color:#fff}
        .uxd-day.blocked{color:#c3cfd5;cursor:not-allowed;text-decoration:line-through}
        .uxd-day.blackout{cursor:not-allowed;text-decoration:line-through;font-weight:500}
        .uxd-day.blackout:hover{background:transparent}
        .uxd-day.blackout.tone-muted{color:#b7c5cc}
        .uxd-day.blackout.tone-full{color:#d08a84;background:#fdf1f0}
        .uxd-day.blackout.tone-off{color:#c2a36b;background:#fdf8ec}
        .uxd-day.loading{color:#c3cfd5;cursor:wait}
        .uxd-legend{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:8px;font-size:11.5px;font-weight:600;color:#6f8793}
        .uxd-legend span{display:inline-flex;align-items:center;gap:5px}
        .uxd-legend i{width:10px;height:10px;border-radius:3px;display:inline-block}
        .uxd-legend i.tone-available{background:#fff;box-shadow:inset 0 0 0 1.5px #2c7fb8}
        .uxd-legend i.tone-muted{background:#e9eff2}
        .uxd-legend i.tone-full{background:#f6d4d1}
        .uxd-legend i.tone-off{background:#f3e3bd}
        .uxd-legend-loading{color:#2c7fb8}
        .uxd-grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:4px 0}
        .uxd-cell{height:44px;border:0;border-radius:10px;background:#f6fbfd;font:inherit;font-size:14px;font-weight:700;color:#1d3a4a;cursor:pointer}
        .uxd-cell:hover:not(:disabled){background:#eaf5fb}
        .uxd-cell.selected{background:#2c7fb8;color:#fff}
        .uxd-cell:disabled{color:#c3cfd5;cursor:not-allowed}
        .uxd-foot{display:flex;justify-content:space-between;align-items:center;margin-top:8px;padding-top:8px;border-top:1px solid #e6f0f4}
        .uxd-link{border:0;background:transparent;font:inherit;font-size:13.5px;font-weight:800;color:#2c7fb8;padding:6px 10px;border-radius:8px;cursor:pointer}
        .uxd-link:hover:not(:disabled){background:#eef7fb}
        .uxd-link.muted{color:#7b909b}
        .uxd-link:disabled{color:#c3cfd5;cursor:not-allowed}
      `}</style>
    </>
  );
});

export default DateInput;
