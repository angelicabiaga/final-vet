import { useCallback, useEffect, useRef, useState } from "react";
import { BLACKOUT_REASONS, getMonthAvailability } from "../services/appointmentService";

const TONES = { past: "muted", unreleased: "muted", "no-vet": "off", full: "full" };

export const BOOKING_LEGEND = [
  { label: "Available", tone: "available" },
  { label: "Fully booked", tone: "full" },
  { label: "No vet available", tone: "off" },
  { label: "Not released yet", tone: "muted" },
];

/**
 * Calendar blackout for booking dates. Give the result to <DateInput>:
 *   <DateInput {...blackout} ... />
 * Loads one month at a time (the month on screen) and remembers it.
 * petCount / excludeAppointmentId: see getMonthAvailability.
 */
export default function useBlackoutDates({ petCount = 1, excludeAppointmentId = null, enabled = true } = {}) {
  const [months, setMonths] = useState({}); // "2026-11" -> { "YYYY-MM-DD": status }
  const [loadingKey, setLoadingKey] = useState("");
  const [visible, setVisible] = useState(null); // { year, month }
  const paramsKey = `${Math.max(1, Number(petCount) || 1)}|${excludeAppointmentId || ""}`;
  const paramsRef = useRef(paramsKey);

  // Different pet count / appointment -> availability must be reloaded.
  useEffect(() => {
    paramsRef.current = paramsKey;
    setMonths({});
  }, [paramsKey]);

  useEffect(() => {
    if (!enabled || !visible) return undefined;
    const monthKey = `${visible.year}-${visible.month}`;
    if (months[monthKey]) return undefined;
    let cancelled = false;
    const requestedFor = paramsKey;
    setLoadingKey(monthKey);
    getMonthAvailability(visible.year, visible.month, { petCount, excludeAppointmentId })
      .then((map) => {
        if (cancelled || paramsRef.current !== requestedFor) return;
        setMonths((current) => ({ ...current, [monthKey]: map }));
      })
      .catch((error) => {
        // If availability can't load, don't block anything: the form still
        // checks the chosen date like before.
        console.warn("Unable to load available dates:", error.message);
        if (!cancelled) setMonths((current) => ({ ...current, [monthKey]: {} }));
      })
      .finally(() => { if (!cancelled) setLoadingKey((key) => (key === monthKey ? "" : key)); });
    return () => { cancelled = true; };
  }, [enabled, visible, months, paramsKey, petCount, excludeAppointmentId]);

  const onViewChange = useCallback((year, month) => {
    setVisible((current) => (current && current.year === year && current.month === month ? current : { year, month }));
  }, []);

  const isDateDisabled = useCallback((iso) => {
    const [y, m] = iso.split("-").map(Number);
    const status = months[`${y}-${m - 1}`]?.[iso];
    if (!status || status === "available") return false;
    return { label: BLACKOUT_REASONS[status] || "Not available", tone: TONES[status] || "muted" };
  }, [months]);

  if (!enabled) return {};
  const visibleKey = visible ? `${visible.year}-${visible.month}` : "";
  return {
    isDateDisabled,
    onViewChange,
    blackoutLoading: Boolean(visibleKey) && loadingKey === visibleKey && !months[visibleKey],
    legend: BOOKING_LEGEND,
  };
}
