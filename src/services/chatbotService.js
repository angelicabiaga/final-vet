import { supabase } from "../config/supabaseClient";
import { CLINIC_HOURS_TEXT, CLINIC_INFO, CLINIC_PHONES_TEXT } from "../constants/clinicInfo";
import { withDrTitle } from "../utils/vetName";
import { GROQ_AUTH_KEY, GROQ_ENDPOINT } from "./groqProxy";

// PawCruz Pet Care Assistant. Answers come from Groq (same groq-chat Edge
// Function and model as the medical-record and inventory AI features).
//
// Accuracy safeguards, in order:
// 1. Questions about the clinic itself (address, phone, hours, email or
//    website, prices, booking, app pages) are answered straight from
//    constants/clinicInfo.js, without the AI.
// 2. The AI is given only verified clinic facts plus live app data (current
//    clinic time, active veterinarians, the owner's registered pets), and is
//    told never to invent clinic details, links or contacts.
// 3. Every AI reply is checked for URLs, email addresses, phone numbers and
//    street addresses that aren't the clinic's. If one slips in, the AI is
//    asked once to rewrite without it; failing that, the sentences holding it
//    are removed and the real contact details are added.
// If the AI can't be reached the owner sees a "try again" error, never a
// canned answer, except for emergency wording, which always gets the
// emergency advice below.

const GROQ_MODEL = "openai/gpt-oss-20b";

const ACTIONS = ["emergency_vet", "contact_clinic", "book_appointment", "none"];

// Concern level (chosen by the AI) -> what the chat shows under the reply.
// Only "concerning" shows the same-day notice and only "emergency" the
// emergency notice, so ordinary questions get a plain answer.
const CONCERN_LEVELS = {
  info: { urgency: "routine", actions: ["none", "book_appointment"] },
  mild: { urgency: "routine", actions: ["none", "book_appointment"] },
  concerning: { urgency: "same_day", actions: ["contact_clinic"] },
  emergency: { urgency: "emergency", actions: ["emergency_vet"] },
  unclear: { urgency: "unknown", actions: ["none"] }
};
const LEGACY_URGENCY = { emergency: "emergency", same_day: "concerning", routine: "mild", unknown: "unclear" };

const { name: CLINIC_NAME, address: CLINIC_ADDRESS, hours: HOURS } = CLINIC_INFO;

const SYSTEM_PROMPT = `You are the PawCruz Pet Care Assistant for ${CLINIC_NAME} (PawCruz), chatting with a pet owner in the PawCruz web app.

Verified clinic facts. These are the ONLY clinic details you may state:
- Name: ${CLINIC_NAME} (PawCruz).
- Address: ${CLINIC_ADDRESS}. On arrival, look for ${CLINIC_INFO.building}; the clinic is ${CLINIC_INFO.unit}.
- Directions: whenever your reply mentions the address, the app shows a "Get directions" button under it that opens Google Maps with directions from the owner's location.
- Phone: ${CLINIC_PHONES_TEXT}.
- Hours: open every day, ${CLINIC_HOURS_TEXT}.
- Appointments: General Consultation, booked in 10-minute slots on the Book Appointment page (choose the pet, veterinarian, date and an available time).
- App pages, by their menu names: Dashboard; Animal Patients (each pet's profile, medical records and vaccinations); Book Appointment; Appointments (the owner's bookings); Queue (their queue number on the visit day); Messages (chat with the veterinarian assigned to a confirmed appointment); Notifications; Profile.

Accuracy rules (most important):
- For anything about the clinic, use only the verified facts above and the app information given to you in this conversation. Never invent or guess an address, branch, landmark, route, commute or travel time, phone number, email, website, social media page, link or URL, price or fee, promo, service, staff or veterinarian name, schedule, or holiday hours.
- Never write a URL, web link or email address. Refer to app pages by their menu name, for example "the Book Appointment page".
- Location or directions questions ("where are you?", "how do I get there?"): give the full address, say to look for ${CLINIC_INFO.building} (the clinic is ${CLINIC_INFO.unit}), tell them to tap "Get directions" below your message for directions from where they are, and offer the phone numbers in case they can't find it. Don't describe routes, transport or nearby places yourself.
- If the owner asks for a clinic detail that is not listed (prices, email, website, Facebook page, parking, holiday hours, whether a particular service, test or vaccine is offered), say you don't have that information and suggest calling the clinic at ${CLINIC_PHONES_TEXT}.
- Never stop at "I don't have that". Always add the most useful next step you can verify: the address and "Get directions" button, the phone numbers, whether the clinic is open right now, or the right app page.
- You cannot see the owner's appointments, queue status, payments, messages or medical records, and you cannot book, cancel or change anything. Point them to the right app page instead.
- For emergencies, tell them to go to the nearest emergency veterinary clinic. Do not name, locate or recommend any other clinic, hospital, pharmacy, pet shop, product or brand.
- For pet health, give well-established, mainstream veterinary guidance only. Don't cite studies, statistics or sources, and don't present a guess as a fact. If you are not sure, say so and suggest asking a veterinarian.

How to answer:
1. First work out exactly what the owner is asking: the animal (dog, cat, rabbit, hamster, bird, fish, turtle or other pet), the specific concern, and what was already said earlier in this conversation. Read past spelling mistakes and informal English, Tagalog or Taglish ("why cats vomit hair" = why cats throw up hairballs; "ayaw kumain ng aso ko" = my dog won't eat).
2. Answer THAT question directly in the first sentence, then give the most useful guidance for that exact situation. Different questions need different answers.
   - A question that mentions hair or fur being vomited is about HAIRBALLS: cats swallow loose fur while grooming, it collects in the stomach and comes back up; brushing helps; see a vet if vomiting is frequent, the cat stops eating, is constipated, or retches without bringing anything up. Do not reply with general vomiting advice.
   - "Why is my dog not eating?" covers common appetite causes in dogs and the warning signs to watch.
   - "Can dogs eat chocolate?" starts with a clear "No" and explains why, plus: contact a vet immediately if it was eaten.
3. Follow-ups use the conversation. "How can I prevent it?", "is that normal?", "what about kittens?" refer to the topic just discussed; answer about that topic. Never ask again for something the owner already told you, and treat short replies ("3 times today", "oo", "2 years old") as answers to your last question.
4. Ask a follow-up question only when the answer truly depends on it (at most one or two, at the end). Purely informational questions need no follow-up.
5. If the message is unclear, gibberish, or too short to understand, ask briefly what they mean instead of guessing. If it is not about pets or the clinic, politely say you can only help with pet care and PawCruz.
6. All pet topics are welcome: symptoms, illnesses, nutrition and toxic foods, behavior and training, grooming, vaccinations, deworming, fleas/ticks, medicines in general terms, puppy/kitten and senior care.
7. Reply in the owner's language (English, Tagalog or Taglish), simple and friendly.

Safety:
- You are not a veterinarian and cannot examine the pet. Never give a definite diagnosis; use "possible causes include".
- Never name medicines with doses, never invent dosages, never suggest human medicines (paracetamol, ibuprofen, aspirin are dangerous for pets).
- Emergencies (trouble breathing, seizures, collapse, suspected poisoning or a toxic food actually eaten, heavy bleeding, bloated hard belly, straining to urinate with nothing coming out, heat stroke, hit by a vehicle): say clearly to go to the nearest emergency veterinary clinic now, with one or two safe first steps.

Format: at most about 130 words, short paragraphs, "- " for lists. Plain text only: no markdown, no asterisks, no headings, no links.

Choose "concern" from what the owner describes, not from the topic:
- "info": a general question with no sick pet described ("Why do cats get hairballs?", "How often should I bathe my dog?", "Can dogs eat chocolate?").
- "mild": a symptom that can be watched at home for now ("my cat vomited once but is acting normal", one hairball, mild itching). Explain what to monitor and when to see a vet.
- "concerning": symptoms that need a vet soon, today ("keeps vomiting and can't keep water down", blood in stool, not eating for over a day, very weak).
- "emergency": an emergency sign above is happening now.
- "unclear": you had to ask what they mean, or it is not a pet question.

suggestedAction: "emergency_vet" only for emergency; "contact_clinic" only for concerning; "book_appointment" when a regular check-up would genuinely help; otherwise "none".

Respond with ONLY a JSON object, no other text:
{"reply": "<your message to the owner>", "concern": "info" | "mild" | "concerning" | "emergency" | "unclear", "suggestedAction": "emergency_vet" | "contact_clinic" | "book_appointment" | "none"}`;

function createError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Urgent signs in English, Tagalog and Taglish. Poison only counts when the
// pet actually ate or was exposed to something, so "Is chocolate toxic?" is
// not treated as an emergency.
const EMERGENCY_PATTERNS = [
  /(?:can'?t|cannot|can not|hard|difficult(?:y)?|trouble|struggling|not)\s*(?:to\s*)?breath/,
  /hirap (?:huminga|sa paghinga)|hindi (?:maka|makapag)hinga|gasping|blue (?:gums|tongue)/,
  /seizure|convuls|kombulsyon|nangingisay/,
  /collapsed?|unconscious|passed out|nahimatay|walang malay/,
  /poisoned|nalason|(?:ate|eaten|swallowed|ingested|licked|kinain|nakain|nakakain|nalunok)\b.{0,40}(?:poison|rat bait|lason|pesticide|antifreeze|bleach|xylitol|chocolate|tsokolate|grapes|ubas|paracetamol|ibuprofen|lily|lilies)/,
  /severe bleeding|bleeding (?:a lot|heavily|won'?t stop|nonstop)|maraming dugo|hindi tumitigil (?:ang )?(?:pagdurugo|dugo)/,
  /bloated (?:abdomen|belly|stomach)|hard (?:belly|stomach)|lumaki (?:ang )?tiyan/,
  /(?:straining|can'?t|cannot|unable) to (?:urinate|pee)|hindi (?:maka-?ihi|makaihi)/,
  /hit by a (?:car|vehicle|motorcycle)|nabangga|nasagasaan/,
  /heat ?stroke/
];

const isEmergencyText = text => EMERGENCY_PATTERNS.some(pattern => pattern.test(String(text || "").toLowerCase()));

// Used only when the AI is unreachable and the owner describes an emergency,
// so urgent advice is never lost to an outage.
const EMERGENCY_REPLY = {
  reply:
    "This may be an emergency. Please bring your pet to the nearest emergency veterinary clinic now. Keep them calm and still, do not give food, water or medicine unless a veterinarian tells you to, and bring any packaging of what they may have eaten.",
  urgency: "emergency",
  suggestedAction: "emergency_vet"
};

// ---------------------------------------------------------------------------
// Clinic time
// ---------------------------------------------------------------------------

// The clinic's local date and time, whatever the owner's device is set to.
function clinicNow(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: CLINIC_INFO.timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(date).map(part => [part.type, part.value])
  );
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  const hour12 = hour % 12 || 12;
  return {
    hour,
    isOpen: hour >= HOURS.openHour && hour < HOURS.closeHour,
    label: `${parts.weekday}, ${parts.month} ${parts.day}, ${parts.year}, ${hour12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`
  };
}

function openNowSentence(now) {
  if (now.isOpen) return `We're open right now, until ${HOURS.close} today.`;
  return `We're closed right now and open again at ${HOURS.open}${now.hour >= HOURS.closeHour ? " tomorrow" : ""}.`;
}

// ---------------------------------------------------------------------------
// Instant answers from the verified clinic facts
// ---------------------------------------------------------------------------

const SERVICE_WORDS = "consult|consultation|check-?up|vaccin|vaccine|bakuna|deworm|spay|neuter|kapon|groom|surgery|operation|x-?ray|ultrasound|lab|test|confine|service|visit|appointment";

const CALL_SENTENCE = `You can call ${CLINIC_NAME} at ${CLINIC_PHONES_TEXT}; tap a number below to call.`;
const MESSAGES_SENTENCE = "Once you have a confirmed appointment, you can also message your veterinarian from Messages.";
const FIND_US_SENTENCE = `When you arrive, look for ${CLINIC_INFO.building}; the clinic is ${CLINIC_INFO.unit}.`;
const paragraphs = (...parts) => parts.filter(Boolean).join("\n\n");

// Each answer ends with something the owner can act on: a number to call,
// the "Get directions" button, whether the clinic is open now, or a page.
const INSTANT_REPLIES = [
  {
    // Prices aren't published, so they're never quoted.
    patterns: [
      /\bmagkano\b/,
      /\bhow much\b.{0,60}\b(?:cost|charge|pay|price|fee)/,
      new RegExp(`\\bhow much (?:is|are|does|do|for|ang|po)\\b.{0,40}\\b(?:${SERVICE_WORDS})`),
      new RegExp(`\\b(?:price|prices|pricing|fee|fees|rates?|cost)\\b.{0,40}\\b(?:${SERVICE_WORDS})`),
      new RegExp(`\\b(?:${SERVICE_WORDS})\\w*\\b.{0,40}\\b(?:price|prices|pricing|fee|fees|rates?|cost)\\b`)
    ],
    reply: () => paragraphs(
      "I don't have the clinic's current prices, so I can't quote a fee.",
      `${CALL_SENTENCE} The staff can tell you the price of a consultation, vaccination or other service. ${openNowSentence(clinicNow())}`
    ),
    suggestedAction: "contact_clinic"
  },
  {
    patterns: [
      /\b(?:your|the clinic'?s?|pawcruz'?s?|cruz'?s?)\s+(?:email|e-mail|website|web ?site|facebook|fb|instagram|tiktok|social media|page)\b/,
      /\bdo you have (?:an? )?(?:email|e-mail|website|web ?site|facebook|fb page|instagram|tiktok|social media)\b/,
      /\b(?:email|e-mail|website|facebook|fb page|instagram)\b.{0,20}\b(?:nyo|niyo|ninyo|ng clinic|of the clinic|of pawcruz)\b/
    ],
    reply: () => paragraphs(
      "I don't have an email address, website or social media page for the clinic, so I won't guess one.",
      `${CALL_SENTENCE} ${MESSAGES_SENTENCE}`
    ),
    suggestedAction: "contact_clinic"
  },
  {
    // Where the clinic is and how to get there.
    patterns: [
      /\b(?:clinic|your|pawcruz|cruz)'?s? (?:address|location)\b/,
      /\b(?:address|location) (?:of|ng) (?:the |your )?(?:clinic|vet|pawcruz|cruz)\b/,
      /\bwhat(?:'s| is) (?:the|your) (?:address|location)\b/,
      /\b(?:what|which) (?:location|place|area|city|street)\b.{0,25}\b(?:clinic|pawcruz|cruz|you)\b/,
      /\bwhere(?:'s| is| are) (?:the clinic|you|pawcruz|cruz|your clinic|the vet clinic)\b/,
      /\bwhere (?:is|are) (?:it|you|the clinic) located\b/,
      /\bhow (?:to|do i|can i|do we|can we) (?:get|go|commute|travel) (?:there|to (?:the clinic|your clinic|pawcruz|cruz|you))\b/,
      /\b(?:directions?|route|commute)\b.{0,30}\b(?:clinic|pawcruz|cruz|there|you)\b/,
      /\b(?:google maps|waze)\b/,
      /\b(?:map|pin|landmark)\b.{0,20}\b(?:clinic|pawcruz|cruz|you|location|nyo|niyo)\b/,
      /\b(?:saan|nasaan)\b.{0,20}\b(?:clinic|klinika|kayo|pawcruz|cruz)\b/,
      /\b(?:paano|pano) (?:po )?(?:pumunta|makapunta|makarating)\b/,
      /\baddress (?:nyo|niyo|ninyo|ng clinic)\b/
    ],
    reply: () => paragraphs(
      `${CLINIC_NAME} is at ${CLINIC_ADDRESS}. ${FIND_US_SENTENCE}`,
      `Tap "Get directions" below to open Google Maps with directions from where you are. If you have trouble finding us, call ${CLINIC_PHONES_TEXT}.`,
      openNowSentence(clinicNow())
    ),
    suggestedAction: "clinic_location"
  },
  {
    patterns: [
      /\b(?:contact|phone|mobile|cell(?:phone)?|telephone|landline) (?:number|no\.?|details|info)\b/,
      /\bhow (?:can|do) i (?:contact|call|reach)\b/,
      /\b(?:call|contact|reach|text) (?:the clinic|you|pawcruz|cruz)\b/,
      /\b(?:numero|number) (?:nyo|niyo|ninyo|ng clinic)\b/,
      /\bpaano (?:kayo )?(?:tawagan|ma-?contact|makontak)\b/,
      /\bhotline\b/
    ],
    reply: () => paragraphs(
      `${CALL_SENTENCE} The clinic is open ${CLINIC_HOURS_TEXT}. ${openNowSentence(clinicNow())}`,
      `${MESSAGES_SENTENCE} If your pet has an emergency while the clinic is closed, go to the nearest emergency veterinary clinic.`
    ),
    suggestedAction: "contact_clinic"
  },
  {
    patterns: [
      /clinic hours|opening hours|closing hours|business hours|office hours|your hours/,
      /\b(?:what time|when) (?:do|does|is|are|will) (?:you|the clinic|pawcruz|cruz|it)\b.{0,20}\b(?:open|close)/,
      /\b(?:are you|is the clinic|is pawcruz|is cruz|is it) (?:still )?(?:open|closed)\b/,
      /\b(?:you|clinic|pawcruz|cruz)\b.{0,20}\bopen (?:on )?(?:now|today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekends?|holidays?|christmas|new year)\b/,
      /\b(?:ano|anong|anung) oras\b.{0,30}\b(?:bukas|open|sarado|close|magsasara|nagbubukas)/,
      /\b(?:bukas|open|sarado) (?:ba |po )*(?:kayo|ang clinic)\b/
    ],
    reply: message => {
      const holiday = /\b(?:holiday|christmas|new year|pasko|undas|holy week|semana santa)\b/.test(message);
      return paragraphs(
        `${CLINIC_NAME} is open ${CLINIC_HOURS_TEXT}. ${openNowSentence(clinicNow())}`,
        holiday && `Holiday schedules can differ, so please call ${CLINIC_PHONES_TEXT} to confirm before you go.`,
        "To skip the wait, book ahead on the Book Appointment page."
      );
    },
    suggestedAction: "book_appointment"
  },
  {
    patterns: [
      /book (?:an )?appointment|make an appointment|schedule an appointment|schedule a visit/,
      /\b(?:can i |could i )?(?:get|book|make|schedule) (?:an? )?appointment\b/
    ],
    reply: () => paragraphs(
      "You can book a General Consultation on the Book Appointment page: choose your registered pet, your preferred veterinarian, the date, and an available time.",
      `Appointments are in 10-minute slots during clinic hours (${CLINIC_HOURS_TEXT}). After booking, you'll see it under Appointments, and on the visit day your queue number appears under Queue.`
    ),
    suggestedAction: "book_appointment"
  },
  {
    patterns: [/what should i bring|what do i bring|bring.+(?:appointment|visit)|prepare.+(?:appointment|visit)|first visit/],
    reply: () => "Please bring any previous medical or vaccination records, a list of current medicines, and your pet's usual leash or carrier. It also helps to note any recent changes in behavior or appetite.",
    suggestedAction: "none"
  },
  {
    patterns: [/medical record|health record|visit history|vaccination record|past visit|previous visit/],
    reply: () => "Open Animal Patients from your pet-owner menu and select your pet to review its available visit history, diagnoses, treatments, and vaccination information.",
    suggestedAction: "none"
  },
  {
    patterns: [
      /my queue|clinic queue|queue position|queue number|waiting list/,
      /\bhow many (?:people|pets|patients) are ahead of me\b/,
      /\bwhere am i in (?:the )?queue\b/
    ],
    reply: () => "You can check your queue number and position on your visit day from Queue in the pet-owner menu.",
    suggestedAction: "none"
  }
];

// An answer for questions about the clinic itself, straight from the verified
// facts, or null when the AI should answer. Emergencies, and follow-ups right
// after an emergency answer ("how do I get there?" may mean the emergency
// clinic), always go to the AI so the advice fits the situation.
export function getInstantReply(message, { previousUrgency } = {}) {
  const text = String(message || "").toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (!text || isEmergencyText(text) || previousUrgency === "emergency") return null;
  const match = INSTANT_REPLIES.find(entry => entry.patterns.some(pattern => pattern.test(text)));
  if (!match) return null;
  return { reply: match.reply(text), urgency: "routine", suggestedAction: match.suggestedAction };
}

// Replies that mention where the clinic is get the "Get directions" button.
const mentionsClinicLocation = text => /felimarc|a\. ?luna st/i.test(String(text || ""));

// ---------------------------------------------------------------------------
// Unverified details in AI replies
// ---------------------------------------------------------------------------

const ALLOWED_PHONES = new Set(CLINIC_INFO.phones.map(phone => phone.replace(/\D/g, "")));

const DETAIL_PATTERNS = [
  { kind: "email address", pattern: /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi },
  {
    kind: "link",
    pattern: /\b(?:https?:\/\/|www\.)[^\s)>\]]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|ph|gov|edu|io|co|info|vet|app|me|link|ly|gl)\b(?:\/[^\s)>\]]*)?/gi
  },
  { kind: "phone number", pattern: /(?:\+?63|\b0)[\s.-]?9\d{2}[\s.-]?\d{3}[\s.-]?\d{4}\b/g, phone: true },
  { kind: "phone number", pattern: /(?:\(0?2\)|\b02)[\s.-]?\d{3,4}[\s.-]?\d{4}\b/g, phone: true },
  { kind: "phone number", pattern: /\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}\b/g, phone: true },
  { kind: "phone number", pattern: /\b\d{3}-\d{4}\b/g, phone: true },
  {
    kind: "address",
    pattern: /\b\d{1,5}[A-Z]?\s+(?:[A-Z][A-Za-z.'-]*\s+){0,4}(?:St(?!\.?\s*Bernard)|Street|Ave|Avenue|Road|Rd|Blvd|Boulevard|Highway|Hwy|Drive|Lane)\b\.?/g
  },
  { kind: "address", pattern: /\b(?:Brgy\.?|Barangay)\s+[A-Z0-9][\w.-]*/g }
];

function isClinicPhone(text) {
  const digits = text.replace(/\D/g, "");
  return ALLOWED_PHONES.has(digits.length === 12 && digits.startsWith("63") ? `0${digits.slice(2)}` : digits);
}

// Links, email addresses, phone numbers and street addresses in `text` that
// aren't the clinic's verified details, as { start, end, kind }.
export function findUnverifiedDetails(text) {
  const source = String(text || "");
  // Blank out the clinic's own address so it is never flagged.
  const addressAt = source.toLowerCase().indexOf(CLINIC_ADDRESS.toLowerCase());
  const scan = addressAt === -1
    ? source
    : source.slice(0, addressAt) + " ".repeat(CLINIC_ADDRESS.length) + source.slice(addressAt + CLINIC_ADDRESS.length);

  const found = [];
  for (const { kind, pattern, phone } of DETAIL_PATTERNS) {
    for (const match of scan.matchAll(pattern)) {
      if (phone && isClinicPhone(match[0])) continue;
      found.push({ start: match.index, end: match.index + match[0].length, kind });
    }
  }
  return found;
}

// Words before a full stop that don't end a sentence ("Dr. Cruz", "A. Luna").
const ABBREVIATION = /(?:^|\s)(?:dr|st|mr|mrs|ms|vs|e\.g|i\.e|[a-z])$/i;

function sentenceRanges(text) {
  const ranges = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const endsSentence =
      ch === "\n" ||
      (/[.!?]/.test(ch) && (i + 1 === text.length || /\s/.test(text[i + 1])) &&
        !(ch === "." && ABBREVIATION.test(text.slice(start, i))));
    if (endsSentence) {
      ranges.push({ start, end: i + 1 });
      start = i + 1;
    }
  }
  if (start < text.length) ranges.push({ start, end: text.length });
  return ranges;
}

// Drops every sentence holding an unverified detail and adds the clinic's
// real contact details in their place.
export function removeUnverifiedDetails(text) {
  const source = String(text || "");
  const details = findUnverifiedDetails(source);
  if (!details.length) return source;

  const kept = sentenceRanges(source)
    .filter(range => !details.some(detail => detail.start < range.end && detail.end > range.start))
    .map(range => source.slice(range.start, range.end))
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const contact = `For clinic details, call ${CLINIC_NAME} at ${CLINIC_PHONES_TEXT}, or visit ${CLINIC_ADDRESS}.`;
  return kept ? `${kept}\n\n${contact}` : `I don't have that information. ${contact}`;
}

// ---------------------------------------------------------------------------
// Live app data for the AI
// ---------------------------------------------------------------------------

const cache = new Map();
async function cached(key, ttlMs, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

function ageText(dateOfBirth) {
  if (!dateOfBirth) return "";
  const born = new Date(`${dateOfBirth}T00:00:00`);
  if (Number.isNaN(born.getTime())) return "";
  const months = Math.max(0, Math.floor((Date.now() - born.getTime()) / (30.44 * 24 * 3600 * 1000)));
  return months >= 24 ? `${Math.floor(months / 12)} years` : `${months} months`;
}

// Active veterinarians, so the AI never invents a vet's name (best effort).
async function getVeterinarianContext() {
  try {
    const names = await cached("veterinarians", 10 * 60 * 1000, async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("full_name, account_status")
        .eq("role", "veterinarian")
        .order("full_name");
      if (error) throw error;
      return (data || [])
        .filter(row => String(row.account_status || "").toLowerCase() === "active")
        .map(row => withDrTitle(row.full_name))
        .filter(Boolean);
    });
    if (!names.length) return "";
    return `Veterinarians at the clinic (from the app): ${names.join(", ")}. Never mention any other veterinarian. Which veterinarian is free on a given date and time is shown on the Book Appointment page; don't state their schedules.`;
  } catch {
    return "";
  }
}

// The owner's registered pets, so answers fit the animal without the owner
// having to pick one first (best effort).
async function getOwnerPetsContext(ownerId) {
  if (!ownerId) return "";
  try {
    const pets = await cached(`pets:${ownerId}`, 2 * 60 * 1000, async () => {
      const { data, error } = await supabase
        .from("pets")
        .select("pet_name, species, breed, sex, date_of_birth, weight, allergies, existing_conditions")
        .eq("owner_id", ownerId)
        .eq("is_archived", false)
        .order("pet_name")
        .limit(10);
      if (error) throw error;
      return data || [];
    });
    if (!pets.length) return "";
    const lines = pets.map(pet => {
      const facts = [
        pet.species,
        pet.breed,
        pet.sex && pet.sex !== "Unknown" && pet.sex.toLowerCase(),
        ageText(pet.date_of_birth) && `about ${ageText(pet.date_of_birth)} old`,
        pet.weight && `${pet.weight} kg`,
        pet.allergies && `allergies: ${pet.allergies}`,
        pet.existing_conditions && `existing conditions: ${pet.existing_conditions}`
      ].filter(Boolean);
      return `- ${pet.pet_name}: ${facts.join(", ")}`;
    });
    return `The owner's registered pets (from the app):\n${lines.join("\n")}\nWhen the owner names one of these pets, or mentions a species they have only one of, use that pet's details. Otherwise answer generally and don't assume which pet they mean.`;
  } catch {
    return "";
  }
}

function timeContext() {
  const now = clinicNow();
  return `Current date and time at the clinic (${CLINIC_INFO.timeZone}): ${now.label}. The clinic is ${now.isOpen ? "open" : "closed"} right now.`;
}

// ---------------------------------------------------------------------------
// Groq
// ---------------------------------------------------------------------------

// Plain text for the chat bubble: no markdown symbols the model may add.
function cleanReply(text) {
  return String(text || "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/(^|\s)\*(\S.*?)\*(?=\s|$)/g, "$1$2")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[*•]\s+/gm, "- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function toResult(reply, concern, action) {
  const level = CONCERN_LEVELS[concern] ? concern : "unclear";
  const { urgency, actions } = CONCERN_LEVELS[level];
  return {
    reply: cleanReply(reply),
    urgency,
    suggestedAction: actions.includes(action) ? action : actions[0]
  };
}

// The model answers with a JSON object; a plain-text answer (from the
// retry without JSON mode) is used as it is.
function parseModelOutput(content) {
  const raw = String(content || "").trim();
  if (!raw) return null;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed.reply === "string" && parsed.reply.trim()) {
        const concern = String(parsed.concern || LEGACY_URGENCY[parsed.urgency] || "").toLowerCase();
        return toResult(parsed.reply, concern, ACTIONS.includes(parsed.suggestedAction) ? parsed.suggestedAction : "none");
      }
    } catch {
      // Cut-off or broken JSON.
    }
    return null;
  }
  return toResult(raw, "mild", "none");
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// jsonMode false is the plain-text retry when the model can't produce JSON.
// A busy (429) answer is retried once after the wait Groq suggests.
async function callGroq(messages, jsonMode = true, attempt = 0) {
  let response;
  try {
    response = await fetch(GROQ_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${GROQ_AUTH_KEY}`
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages,
        // Low temperature and more reasoning: favour accurate, grounded
        // answers over varied wording. Reasoning tokens count toward
        // max_tokens, hence the larger budget.
        temperature: 0.2,
        max_tokens: 3000,
        reasoning_effort: "medium",
        ...(jsonMode ? { response_format: { type: "json_object" } } : {})
      })
    });
  } catch {
    throw createError("Could not reach the pet care assistant. Check your internet connection and try again.", "NETWORK_ERROR");
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error("Pet care assistant error:", response.status, detail);
    if (response.status === 429 && attempt === 0) {
      const seconds = Number(response.headers.get("retry-after"));
      await wait(Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 2500, 8000));
      return callGroq(messages, jsonMode, 1);
    }
    if (response.status === 401 || response.status === 403) {
      throw createError("The pet care assistant isn't set up correctly (AI key). Please tell the clinic.", "PROVIDER_AUTH");
    }
    if (response.status === 429) {
      throw createError("The pet care assistant is busy right now. Please wait a moment and try again.", "RATE_LIMITED");
    }
    // e.g. the model couldn't produce valid JSON: let the caller retry as text.
    if (response.status === 400) throw createError("bad request", "BAD_REQUEST");
    throw createError("The pet care assistant is temporarily unavailable. Please try again later.", "PROVIDER_UNAVAILABLE");
  }

  const data = await response.json();
  return data?.choices?.[0]?.message?.content || "";
}

// Asks the AI once to rewrite a reply without the unverified details it
// contained; if that doesn't come back clean, the details are removed.
async function correctUnverifiedDetails(prompt, result) {
  const details = findUnverifiedDetails(result.reply);
  if (!details.length) return result;

  const kinds = [...new Set(details.map(detail => detail.kind))].join(", ");
  try {
    const corrected = parseModelOutput(await callGroq([
      ...prompt,
      { role: "assistant", content: JSON.stringify({ reply: result.reply }) },
      {
        role: "system",
        content: `Your last reply included details that are not in the verified clinic facts (${kinds}). Rewrite the same answer without any ${kinds}. Use only the verified clinic facts; if the owner needs something that isn't listed, tell them to call the clinic at ${CLINIC_PHONES_TEXT}. Respond with the same JSON format.`
      }
    ]));
    if (corrected && !findUnverifiedDetails(corrected.reply).length) return corrected;
  } catch {
    // Fall through to removing the details.
  }
  return { ...result, reply: removeUnverifiedDetails(result.reply) };
}

export async function askPetAssistant({ messages, ownerId = null }) {
  const history = (Array.isArray(messages) ? messages : [])
    .filter(message => ["user", "assistant"].includes(message?.role) && String(message.content || "").trim())
    .map(message => {
      const content = String(message.content).trim();
      // Earlier replies (including ones saved before these safeguards) are
      // cleaned too, so a made-up detail is never fed back to the AI.
      return message.role === "user"
        ? { role: "user", content: content.slice(0, 1000) }
        : { role: "assistant", content: removeUnverifiedDetails(content).slice(0, 1200) };
    })
    .slice(-10);
  const latestUserMessage = history.filter(message => message.role === "user").map(message => message.content).at(-1);

  if (!latestUserMessage) {
    throw createError("Please type your question first.", "INVALID_REQUEST");
  }

  const emergency = isEmergencyText(latestUserMessage);
  const unavailable = code => (emergency
    ? EMERGENCY_REPLY
    : Promise.reject(createError(
        code === "PROVIDER_AUTH"
          ? "The pet care assistant isn't set up correctly (AI key). Please tell the clinic."
          : "The pet care assistant couldn't answer just now. Please press Retry in a moment.",
        code
      )));

  if (!GROQ_AUTH_KEY) {
    console.error("Pet care assistant: REACT_APP_SUPABASE_ANON_KEY is missing.");
    return unavailable("PROVIDER_AUTH");
  }

  const [vetContext, petsContext] = await Promise.all([
    getVeterinarianContext(),
    getOwnerPetsContext(ownerId)
  ]);
  const prompt = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "system", content: [timeContext(), vetContext, petsContext].filter(Boolean).join("\n\n") },
    ...history
  ];

  let result = null;
  try {
    result = parseModelOutput(await callGroq(prompt));
    // Empty or cut-off JSON: ask once more without JSON mode.
    if (!result) result = parseModelOutput(await callGroq(prompt, false));
  } catch (error) {
    if (error.code === "BAD_REQUEST") {
      try {
        result = parseModelOutput(await callGroq(prompt, false));
      } catch (retryError) {
        return unavailable(retryError.code || "PROVIDER_UNAVAILABLE");
      }
    } else if (error.code === "RATE_LIMITED") {
      if (emergency) return EMERGENCY_REPLY;
      throw error;
    } else {
      return unavailable(error.code || "PROVIDER_UNAVAILABLE");
    }
  }

  if (!result) return unavailable("PROVIDER_UNAVAILABLE");

  result = await correctUnverifiedDetails(prompt, result);

  if (["routine", "unknown"].includes(result.urgency) && mentionsClinicLocation(result.reply)) {
    result = { ...result, suggestedAction: "clinic_location" };
  }

  // Safety net: an emergency described right now is always flagged.
  if (emergency && result.urgency !== "emergency") {
    return { ...result, urgency: "emergency", suggestedAction: "emergency_vet" };
  }
  return result;
}
