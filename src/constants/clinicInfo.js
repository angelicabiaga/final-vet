// Cruz Veterinary Clinic's published details: the single source for the
// landing page and the Pet Care Assistant. The assistant may only quote what
// is listed here, so update this file whenever any of it changes.
// Plain data only (shared by the web and mobile apps).

const ADDRESS = "2189 Stall G, Felimarc Pet Center, A. Luna St, Pasay City";

export const CLINIC_INFO = {
  name: "Cruz Veterinary Clinic",
  appName: "PawCruz",
  address: ADDRESS,
  // What to look for on arrival, as stated in the address above.
  building: "Felimarc Pet Center",
  unit: "Stall G",
  // "Get directions" opens Google Maps searching for the address. If the
  // clinic has its own Google Maps pin, paste its share link here instead.
  mapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ADDRESS)}`,
  phones: ["09338537649", "09328901662"],
  timeZone: "Asia/Manila",
  hours: {
    days: "Monday–Sunday",
    open: "9:00 AM",
    close: "7:00 PM",
    // 24-hour clock, for working out whether the clinic is open right now.
    openHour: 9,
    closeHour: 19,
  },
  appointmentInterval: "10-minute appointment intervals",
  queueLanes: "Two veterinarian queue lanes",
};

export const CLINIC_PHONES_TEXT = CLINIC_INFO.phones.join(" or ");
export const CLINIC_HOURS_TEXT = `${CLINIC_INFO.hours.days}, ${CLINIC_INFO.hours.open}–${CLINIC_INFO.hours.close}`;
