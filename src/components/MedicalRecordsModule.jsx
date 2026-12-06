import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useLocation, useNavigate } from "react-router-dom";
import { pushToast } from "./GlobalToastCenter";

import {
  DEFAULT_MEDICAL_RECORD_TEMPLATE,
  getMedicalRecordTemplate,
  MEDICAL_RECORD_TEMPLATES,
} from "../constants/medicalRecordTemplates";

import {
  BrainCircuit,
  Check,
  ChevronDown,
  Eye,
  FileDown,
  PawPrint,
  Pill,
  Plus,
  Printer,
  Search,
  Upload,
  UserCircle,
  X,
} from "lucide-react";

import {
  getPets,
} from "../services/petService";

import {
  finalizeQueueDrafts,
  generateConsultationHealthInsight,
  getActiveVeterinarians,
  getAppointmentsForPet,
  getMedicalRecords,
  getPreviousMedicalRecordsForAi,
  saveConsultationInsight,
  saveMedicalRecord,
  uploadMedicalAttachment,
} from "../services/medicalRecordService";

import { formatClockTime, formatDateLong, formatTime12h } from "../utils/timeFormat";
import { parseConsultationInsight } from "../utils/predictiveHealthParsing";

import { getInventoryItems } from "../services/inventoryService";
import { printMedicalRecordDocument, downloadPrescriptionPadPdf } from "../utils/invoicePdf";
import ConfirmDialog from "./ConfirmDialog";
import { PhotoCompareModal, RecordPhotoEditor, RecordPhotoGallery } from "./MedicalRecordPhotos";
import { photosOf } from "../services/medicalRecordPhotoService";
import ConsultationHealthInsight from "./ConsultationHealthInsight";
import { withDrTitle } from "../utils/vetName";
import PrintPreviewModal from "./PrintPreviewModal";
import usePrintPreview from "../hooks/usePrintPreview";

import { completeQueueEntry, markConsultationReadyForBilling } from "../services/queueService";
import { getPrescriptionsForConsultation } from "../services/billingService";

const blank = {
  id: "",
  petId: "",
  ownerId: "",
  veterinarianId: "",
  originalVeterinarianId: "",
  appointmentId: "",
  consultationDate:
    new Date()
      .toISOString()
      .slice(0, 10),
  chiefComplaint: "",
  symptoms: "",
  vitalSigns: "",
  weight: "",
  temperature: "",
  diagnosis: "",
  treatment: "",
  treatmentPlan: "",
  medicationEnabled: false,
  medication: "",
  dosage: "",
  frequency: "",
  duration: "",
  labEnabled: false,
  laboratoryRequest: "",
  laboratoryResult: "",
  vaccination: "",
  parasiteTreatments: [],
  heartwormTests: [],
  vaccinationRecords: [],
  recordTemplate: DEFAULT_MEDICAL_RECORD_TEMPLATE,
  templateData: {},
  followUpEnabled: false,
  followUpDate: "",
  veterinarianNotes: "",
  attachmentUrl: "",
  recordStatus: "Finalized",
  consultationFee: "500",
};

// Converts a saved medical_records row back into the form's shape. Shared
// by the "edit an existing record" action and by the queue-launch flow
// reopening an already-finalized consultation (so re-completing it updates
// the same row instead of inserting a duplicate).
function recordToFormValues(record) {
  const savedMedications = record.template_data?.medications;
  const medicationRows =
    Array.isArray(savedMedications) && savedMedications.length
      ? savedMedications
      : record.medication || record.dosage || record.frequency || record.duration
        ? [
            {
              medication: record.medication || "",
              dosage: record.dosage || "",
              frequency: record.frequency || "",
              duration: record.duration || "",
            },
          ]
        : [];

  return {
    id: record.id,
    petId: record.pet_id,
    ownerId: record.owner_id,
    veterinarianId: record.veterinarian_id,
    originalVeterinarianId: record.original_veterinarian_id || "",
    appointmentId: record.appointment_id || "",
    consultationDate: record.consultation_date || "",
    chiefComplaint: record.chief_complaint || "",
    symptoms: record.symptoms || "",
    vitalSigns: record.vital_signs || "",
    weight: record.weight || "",
    temperature: record.temperature || "",
    diagnosis: record.diagnosis || "",
    treatment: record.treatment || "",
    treatmentPlan: record.treatment_plan || "",
    medicationEnabled: Boolean(
      record.medication || record.dosage || record.frequency || record.duration
    ),
    medication: record.medication || "",
    dosage: record.dosage || "",
    frequency: record.frequency || "",
    duration: record.duration || "",
    labEnabled: Boolean(record.laboratory_request || record.laboratory_result),
    laboratoryRequest: record.laboratory_request || "",
    laboratoryResult: record.laboratory_result || "",
    vaccination: record.vaccination || "",
    parasiteTreatments: record.parasite_treatments || [],
    heartwormTests: record.heartworm_tests || [],
    vaccinationRecords: record.vaccination_records || [],
    recordTemplate: record.record_template || DEFAULT_MEDICAL_RECORD_TEMPLATE,
    templateData: { ...(record.template_data || {}), medications: medicationRows },
    followUpEnabled: Boolean(record.follow_up_date),
    followUpDate: record.follow_up_date || "",
    veterinarianNotes: record.veterinarian_notes || "",
    attachmentUrl: record.attachment_url || "",
    recordStatus: record.record_status || "Finalized",
  };
}

// Built from the y/m/d components (not parsed from the string) so this never
// shifts a day off from timezone-parsing a plain "YYYY-MM-DD" value.
function formatHistoryDate(dateStr) {
  if (!dateStr) return "—";
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y) return dateStr;
  return new Date(y, m - 1, d).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

// Some veterinarian profiles already store "Dr." as part of full_name;
// withDrTitle adds it exactly once either way.
function formatVetName(vet, fallback = "Veterinarian not recorded") {
  return withDrTitle(vet?.full_name, fallback);
}

function formatPetAge(dateOfBirth) {
  if (!dateOfBirth) return "";

  const dob = new Date(`${dateOfBirth}T00:00:00`);
  if (Number.isNaN(dob.getTime())) return "";

  const now = new Date();
  if (dob > now) return "";

  let years = now.getFullYear() - dob.getFullYear();
  let months = now.getMonth() - dob.getMonth();

  if (now.getDate() < dob.getDate()) {
    months -= 1;
  }

  if (months < 0) {
    years -= 1;
    months += 12;
  }

  const totalMonths = years * 12 + months;
  if (totalMonths < 1) return "Less than a month old";

  const parts = [];
  if (years > 0) parts.push(`${years} year${years === 1 ? "" : "s"}`);
  if (months > 0) parts.push(`${months} month${months === 1 ? "" : "s"}`);

  return `${parts.join(", ")} old`;
}

// Common Dosage/Frequency/Duration values, offered as suggestions (via a
// <datalist>, so the dropdown arrow shows up next to the input) on the
// Medication line -- the vet can still type any value the presets don't
// cover, since dosing varies too much by drug and patient to lock these
// down to a fixed picklist.
const DOSAGE_PRESETS = ["250mg", "500mg", "1000mg", "1 tablet", "1/2 tablet", "5ml", "10ml"];
const FREQUENCY_PRESETS = ["Daily", "Twice daily", "Three times daily", "Every 4 hours", "Every 6 hours", "Every 8 hours", "Every 12 hours", "As needed (PRN)"];
const DURATION_PRESETS = ["3 days", "5 days", "7 days (1 week)", "10 days", "14 days (2 weeks)", "1 month"];

// Inventory medicines carry their strength or volume in the product name
// ("Cephalexin 500mg", "Meloxicam 1.5mg/ml", "BELDOX 60ml"), so the Dosage
// on a prescription line is read from there instead of being typed. A
// strength (mg, mcg, g, IU, %) wins over a volume when a name has both, so
// "Amoxicillin 125mg/5ml 60ml" gives "125mg/5ml" rather than the bottle size.
const MEDICATION_STRENGTH_PATTERN =
  /(\d+(?:\.\d+)?)\s*(mcg|µg|mg|g|iu|%)(?:\s*\/\s*(\d+(?:\.\d+)?)?\s*(ml|cc|l|tab|tablet|kg))?(?![a-z])/i;
const MEDICATION_VOLUME_PATTERN = /(\d+(?:\.\d+)?)\s*(ml|cc)(?![a-z])/i;

function extractMedicationStrength(name) {
  const text = String(name || "");
  const strength = text.match(MEDICATION_STRENGTH_PATTERN);
  if (strength) {
    const [, amount, unit, perAmount, perUnit] = strength;
    const unitKey = unit.toLowerCase();
    const unitLabel = unitKey === "iu" ? "IU" : unitKey === "µg" ? "mcg" : unitKey;
    const per = perUnit ? `/${perAmount || ""}${perUnit.toLowerCase()}` : "";
    return `${amount}${unitLabel}${per}`;
  }
  const volume = text.match(MEDICATION_VOLUME_PATTERN);
  if (volume) return `${volume[1]}${volume[2].toLowerCase()}`;
  return "";
}

// Weight/temperature keep their number-box up/down arrows, but these keys
// are blocked: browsers otherwise let "-", "+" and "e"/"E" (scientific
// notation) into a number box, which is how "-0.1" and "e" got in.
function blockNonNumericKeys(event) {
  if (["-", "+", "e", "E"].includes(event.key)) event.preventDefault();
}

// Weight/temperature values only ever hold a positive decimal: digits and a
// single ".", capped in length. This also catches what key blocking can't,
// such as a pasted "-5".
function sanitizeDecimalInput(value, maxIntegerDigits, maxDecimals) {
  const cleaned = String(value ?? "").replace(/[^\d.]/g, "");
  const dot = cleaned.indexOf(".");
  if (dot === -1) return cleaned.slice(0, maxIntegerDigits);
  const whole = cleaned.slice(0, dot).slice(0, maxIntegerDigits);
  const fraction = cleaned.slice(dot + 1).replace(/\./g, "").slice(0, maxDecimals);
  return `${whole}.${fraction}`;
}

// Quantity box for a billed item. It keeps its own text while typing so the
// vet can erase the "1" and type "42" (a controlled number input that
// snaps back to 1 on every keystroke turns that into "142"). The form only
// receives whole numbers of 1 or more; leaving the box empty or at 0 puts
// back the last valid quantity when focus leaves it.
function QuantityInput({ value, onCommit, ...inputProps }) {
  const [draft, setDraft] = useState(String(value ?? 1));

  useEffect(() => {
    setDraft(String(value ?? 1));
  }, [value]);

  return (
    <input
      {...inputProps}
      type="text"
      inputMode="numeric"
      value={draft}
      onChange={(event) => {
        const digits = event.target.value.replace(/\D/g, "").slice(0, 4);
        setDraft(digits);
        const next = parseInt(digits, 10);
        if (next >= 1) onCommit(next);
      }}
      onBlur={() => {
        const next = parseInt(draft, 10);
        if (!(next >= 1)) setDraft(String(value ?? 1));
      }}
    />
  );
}

const VACCINE_KEYS = [
  ["distemper", "Distemper"],
  ["parainfluenza", "Parainfluenza"],
  ["adenovirus", "Adenovirus"],
  ["parvovirus", "Parvovirus"],
  ["leptospirosis", "Leptospirosis"],
  ["coronavirus", "Coronavirus"],
  ["bordetella", "Bordetella"],
  ["rabies", "Rabies"],
];

const BLANK_VACCINATION_ROW = {
  date: "",
  age: "",
  weight: "",
  distemper: false,
  parainfluenza: false,
  adenovirus: false,
  parvovirus: false,
  leptospirosis: false,
  coronavirus: false,
  bordetella: false,
  rabies: false,
  others: "",
  administeredBy: "",
};

const INVENTORY_CATEGORY_TABS = ["All", "Test", "Medicine", "Vaccine"];

// Groups the clinic's finer-grained inventory categories (Test Kits,
// Antibiotics, Supplements, Anti Parasite, Eye Drops, ...) into the three
// buckets this field is actually labeled for.
function classifyPickerCategory(category) {
  const value = (category || "").toLowerCase();
  if (value.includes("test") || value.includes("lab") || value.includes("diagnostic")) return "Test";
  if (value.includes("vaccine")) return "Vaccine";
  return "Medicine";
}

// Health Record fields that must be filled (and sensible) before the
// consultation can be completed. Returns { field: message }.
const HEALTH_LIMITS = { weightMax: 150, tempMin: 30, tempMax: 45 };
function validateHealthRecord(form) {
  const errors = {};
  const blank = value => !String(value ?? "").trim();
  if (blank(form.chiefComplaint)) errors.chiefComplaint = "Add the chief complaint.";
  if (blank(form.symptoms)) errors.symptoms = "Add the symptoms.";
  if (blank(form.weight)) errors.weight = "Enter the weight.";
  else if (!(Number(form.weight) > 0)) errors.weight = "Weight must be more than 0 kg.";
  else if (Number(form.weight) > HEALTH_LIMITS.weightMax) errors.weight = `Weight must be ${HEALTH_LIMITS.weightMax} kg or less.`;
  if (blank(form.temperature)) errors.temperature = "Enter the temperature.";
  else if (!Number.isFinite(Number(form.temperature)) || Number(form.temperature) < HEALTH_LIMITS.tempMin || Number(form.temperature) > HEALTH_LIMITS.tempMax) errors.temperature = `Temperature must be between ${HEALTH_LIMITS.tempMin} °C and ${HEALTH_LIMITS.tempMax} °C.`;
  if (blank(form.diagnosis)) errors.diagnosis = "Add a diagnosis.";
  if (blank(form.treatment)) errors.treatment = "Add the treatment given.";
  if (blank(form.treatmentPlan)) errors.treatmentPlan = "Add the treatment plan.";
  return errors;
}

// Parasite Prevention: at least one entry, each with a date and treatment.
function validateParasiteRecord(form) {
  const errors = {};
  const rows = form.parasiteTreatments || [];
  if (!rows.length) {
    errors.parasiteEntries = "Add at least one parasite prevention entry.";
    return errors;
  }
  rows.forEach((row, index) => {
    if (!String(row.date || "").trim()) errors[`parasite.${index}.date`] = `Entry ${index + 1}: select the date given.`;
    if (!String(row.treatment || "").trim()) errors[`parasite.${index}.treatment`] = `Entry ${index + 1}: enter the treatment.`;
  });
  return errors;
}

// Heartworm: at least one test, each with its date and result.
function validateHeartwormRecord(form) {
  const errors = {};
  const rows = form.heartwormTests || [];
  if (!rows.length) {
    errors.heartwormEntries = "Add at least one heartworm test.";
    return errors;
  }
  rows.forEach((row, index) => {
    if (!String(row.date || "").trim()) errors[`heartworm.${index}.date`] = `Test ${index + 1}: select the test date.`;
    if (!["Negative", "Positive"].includes(row.result)) errors[`heartworm.${index}.result`] = `Test ${index + 1}: choose the result.`;
  });
  return errors;
}

// Dental: gum condition, bite, chart/findings and the treatment given
// (or a note that none was needed).
function validateDentalRecord(form) {
  const errors = {};
  const data = form.templateData || {};
  const blank = (value) => !String(value ?? "").trim();
  if (blank(data.gingiva)) errors.dentalGingiva = "Describe the gingiva (gum condition).";
  if (blank(data.occlusion)) errors.dentalOcclusion = "Describe the occlusion (bite alignment).";
  if (blank(data.dentalChart)) errors.dentalChart = "Add the dental chart and findings.";
  if (blank(form.treatment)) errors.dentalTreatment = "Add the dental treatment, or write \"None needed\".";
  return errors;
}

// Vaccination: at least one entry, each with date, age, weight and at least
// one vaccine (a checkbox or the "Others" box).
function validateVaccinationRecord(form) {
  const errors = {};
  const rows = form.vaccinationRecords || [];
  if (!rows.length) {
    errors.vaccinationEntries = "Add at least one vaccination.";
    return errors;
  }
  const blank = (value) => !String(value ?? "").trim();
  rows.forEach((row, index) => {
    const n = index + 1;
    if (blank(row.date)) errors[`vaccination.${index}.date`] = `Vaccination ${n}: select the date.`;
    if (blank(row.age)) errors[`vaccination.${index}.age`] = `Vaccination ${n}: enter the age.`;
    if (blank(row.weight)) errors[`vaccination.${index}.weight`] = `Vaccination ${n}: enter the weight.`;
    else if (!(parseFloat(row.weight) > 0)) errors[`vaccination.${index}.weight`] = `Vaccination ${n}: weight must be a number more than 0.`;
    if (!VACCINE_KEYS.some(([key]) => row[key]) && blank(row.others)) errors[`vaccination.${index}.vaccines`] = `Vaccination ${n}: select at least one vaccine.`;
  });
  return errors;
}

// Any template: when "Follow-up needed" is on, the date is required and
// can't be before the consultation.
function validateFollowUp(form) {
  if (!form.followUpEnabled) return {};
  if (!String(form.followUpDate || "").trim()) return { followUpDate: "Select the follow-up date." };
  if (form.consultationDate && form.followUpDate < form.consultationDate) return { followUpDate: "The follow-up date can't be before the consultation date." };
  return {};
}

// Required-field rules for the template being completed.
const TEMPLATE_RULES = {
  "health-record": { validate: validateHealthRecord, title: "Invalid health record details" },
  "parasite-prevention": { validate: validateParasiteRecord, title: "Invalid parasite prevention details" },
  heartworm: { validate: validateHeartwormRecord, title: "Invalid heartworm test details" },
  dental: { validate: validateDentalRecord, title: "Invalid dental record details" },
  vaccination: { validate: validateVaccinationRecord, title: "Invalid vaccination record details" },
};
const validateTemplateRecord = (form) => ({
  ...(TEMPLATE_RULES[form.recordTemplate]?.validate(form) || {}),
  ...validateFollowUp(form),
});

export default function MedicalRecordsModule({
  profile,
}) {
  const printPreview = usePrintPreview();
  const [
    records,
    setRecords,
  ] = useState([]);

  const [
    pets,
    setPets,
  ] = useState([]);

  const [
    vets,
    setVets,
  ] = useState([]);

  const [
    inventoryOptions,
    setInventoryOptions,
  ] = useState([]);

  const [
    inventorySearch,
    setInventorySearch,
  ] = useState("");

  const [
    inventoryCategoryTab,
    setInventoryCategoryTab,
  ] = useState("All");

  const [
    appointments,
    setAppointments,
  ] = useState([]);

  const [
    form,
    setForm,
  ] = useState(blank);

  const [
    show,
    setShow,
  ] = useState(false);

  const [
    loading,
    setLoading,
  ] = useState(true);

  const [
    saving,
    setSaving,
  ] = useState(false);

  const [
    error,
    setError,
  ] = useState("");

  const [
    success,
    setSuccess,
  ] = useState("");

  const [
    queueContext,
    setQueueContext,
  ] = useState(null);

  const [
    pendingQueueCompletion,
    setPendingQueueCompletion,
  ] = useState(null);

  const [
    showCompleteConfirm,
    setShowCompleteConfirm,
  ] = useState(false);

  const [
    historyRecords,
    setHistoryRecords,
  ] = useState([]);

  const [
    viewingHistoryId,
    setViewingHistoryId,
  ] = useState(null);

  const [historyPrescriptions, setHistoryPrescriptions] = useState({});

  // The History column scrolls on its own (see .mrp-history), so selecting
  // a card doesn't guarantee it lands inside the visible area -- scroll it
  // into view every time a different one is picked.
  useEffect(() => {
    if (!viewingHistoryId) return;
    const card = document.getElementById(`mrp-history-card-${viewingHistoryId}`);
    card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [viewingHistoryId]);

  // Lazy-loads the dispensed prescriptions for whichever history record is
  // being viewed, so the "Prescribed PDF" action knows whether to offer a
  // real download or show "No Prescription" -- fetched once per record and
  // cached, same pattern as the AI insight cache below.
  useEffect(() => {
    if (!viewingHistoryId) return;
    if (historyPrescriptions[viewingHistoryId]) return;
    const record = historyRecords.find((item) => item.id === viewingHistoryId);
    if (!record?.queue_entry_id) {
      setHistoryPrescriptions((current) => ({ ...current, [viewingHistoryId]: { loading: false, data: [] } }));
      return;
    }
    setHistoryPrescriptions((current) => ({ ...current, [viewingHistoryId]: { loading: true, data: [] } }));
    getPrescriptionsForConsultation(record.queue_entry_id)
      .then((rows) => {
        // Only this record's prescriptions -- and in a multi-pet visit, only
        // this record's pet (rows without a medical_record_id fall back to
        // matching by pet).
        const scoped = rows.filter((rx) => rx.medical_record_id
          ? rx.medical_record_id === record.id
          : !record.pet_id || !rx.pet_id || rx.pet_id === record.pet_id);
        setHistoryPrescriptions((current) => ({ ...current, [record.id]: { loading: false, data: scoped } }));
      })
      .catch((prescriptionError) => {
        setHistoryPrescriptions((current) => ({
          ...current,
          [record.id]: { loading: false, data: [], error: prescriptionError.message },
        }));
      });
  }, [viewingHistoryId, historyRecords, historyPrescriptions]);

  const [
    pendingTemplateSwitch,
    setPendingTemplateSwitch,
  ] = useState(null);

  const [
    showDrafts,
    setShowDrafts,
  ] = useState(false);

  const [showOwnerProfile, setShowOwnerProfile] = useState(false);
  const [showPetProfile, setShowPetProfile] = useState(false);
  const [openHistoryInsightId, setOpenHistoryInsightId] = useState(null);
  const [historyInsights, setHistoryInsights] = useState({});
  const [showCurrentInsight, setShowCurrentInsight] = useState(false);
  const [currentInsight, setCurrentInsight] = useState(null);

  // Quick-pick popover for the Medication field -- { type: "medication",
  // index } targets one prescription line. Kept separate from the shared
  // inventorySearch/tab state used by the "Test / Medicine / Vaccine Given"
  // billing picker below so opening one never disturbs the other, even
  // though this one reuses the exact same tabbed picker UI.
  const [fieldPicker, setFieldPicker] = useState(null);
  const [fieldPickerSearch, setFieldPickerSearch] = useState("");
  const [fieldPickerCategoryTab, setFieldPickerCategoryTab] = useState("Medicine");

  function openFieldPicker(type, index = null) {
    setFieldPicker({ type, index });
    setFieldPickerSearch("");
    setFieldPickerCategoryTab(type === "medication" ? "Medicine" : "Test");
  }

  const location = useLocation();
  const navigate = useNavigate();

  const activeTemplate = getMedicalRecordTemplate(
    form.recordTemplate
  );

  // Health Record fields still missing/invalid after Complete was clicked,
  // and the toast that lists them.
  const [healthErrors, setHealthErrors] = useState({});
  const [healthNotice, setHealthNotice] = useState(null);

  // Clear each field's error as soon as it's fixed.
  useEffect(() => {
    setHealthErrors((current) => {
      const keys = Object.keys(current);
      if (!keys.length) return current;
      const now = validateTemplateRecord(form);
      const still = {};
      keys.forEach((key) => { if (now[key]) still[key] = now[key]; });
      return Object.keys(still).length === keys.length && keys.every((key) => still[key] === current[key]) ? current : still;
    });
  }, [form]);

  const healthInvalid = (name) => (healthErrors[name] ? "mr-invalid" : undefined);

  // Blocks Complete while Health Record fields are empty or out of range.
  function healthRecordReady() {
    const errors = validateTemplateRecord(form);
    const messages = Object.values(errors);
    setHealthErrors(errors);
    if (!messages.length) return true;
    const shown = messages.slice(0, 4).join(" ");
    setHealthNotice({
      key: Date.now(),
      title: TEMPLATE_RULES[form.recordTemplate]?.title || "Invalid medical record details",
      text: messages.length === 1
        ? messages[0]
        : `Complete the required fields: ${shown}${messages.length > 4 ? ` (and ${messages.length - 4} more)` : ""}`,
    });
    const first = document.querySelector(".mr-invalid, .mr-section-invalid");
    first?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    first?.focus?.({ preventScroll: true });
    return false;
  }

  // When set, the big central panel shows this past visit read-only instead
  // of the current consultation's editable fields -- see the History aside.
  const viewingHistoryRecord = viewingHistoryId
    ? historyRecords.find((record) => record.id === viewingHistoryId) || null
    : null;

  const selectedPet = useMemo(
    () => pets.find((pet) => pet.id === form.petId),
    [pets, form.petId]
  );

  const hasMoreQueuePets = Boolean(
    queueContext &&
      queueContext.currentIndex < queueContext.petIds.length - 1
  );

  // Bumped on every queue pet switch so a slow lookup for a pet the vet has
  // already moved past can't overwrite the form/panels of the current one.
  const queuePetLoadSeq = useRef(0);

  function getQueuePetName(petId) {
    return pets.find((pet) => pet.id === petId)?.pet_name || "this pet";
  }

  // Every record already saved for this visit and the pet currently being
  // charted, regardless of template -- lets the left-side template rail mark
  // which ones are done, and lets selectTemplate know whether switching
  // needs to save first. Scoped to the pet because a multi-pet visit shares
  // one queue entry but each pet gets its own records.
  const visitSavedRecords = useMemo(
    () =>
      queueContext
        ? records.filter(
            (record) =>
              record.queue_entry_id === queueContext.queueEntryId &&
              record.pet_id === form.petId
          )
        : [],
    [records, queueContext, form.petId]
  );

  // Photo comparison: this visit's photos (the form being edited plus this
  // pet's other templates saved this visit) and every past visit's photos
  // for the same pet, newest first.
  const [photoCompareOpen, setPhotoCompareOpen] = useState(false);
  const photoCompareSources = useMemo(() => {
    const sources = [];
    const currentPhotos = photosOf({ templateData: form.templateData });
    if (currentPhotos.length) {
      sources.push({ id: "current", title: activeTemplate.label, subtitle: "This visit", isCurrent: true, photos: currentPhotos });
    }
    visitSavedRecords
      .filter((record) => record.id !== form.id)
      .forEach((record) => {
        const photos = photosOf(record);
        if (photos.length) sources.push({ id: record.id, title: getMedicalRecordTemplate(record.record_template).label, subtitle: "This visit", isCurrent: true, photos });
      });
    historyRecords
      .filter((record) => record.pet_id === form.petId || !record.pet_id)
      .forEach((record) => {
        const photos = photosOf(record);
        if (photos.length) sources.push({ id: record.id, title: getMedicalRecordTemplate(record.record_template).label, subtitle: formatDateLong(record.consultation_date), isCurrent: false, photos });
      });
    return sources;
  }, [form.templateData, form.id, form.petId, activeTemplate.label, visitSavedRecords, historyRecords]);
  const photoCompareCount = photoCompareSources.reduce((sum, source) => sum + source.photos.length, 0);

  const visitSavedTemplateValues = useMemo(
    () => visitSavedRecords.map((record) => record.record_template),
    [visitSavedRecords]
  );

  const visitDraftRecords = useMemo(
    () => visitSavedRecords.filter((record) => record.record_status === "Draft"),
    [visitSavedRecords]
  );

  // Sorted by owner first so pets belonging to the same owner sit
  // together, making the picker faster to scan than scrolling
  // through every pet alphabetically.
  const petOptions = useMemo(
    () =>
      [...pets].sort((a, b) => {
        const ownerA = (a.owner?.full_name || "").toLowerCase();
        const ownerB = (b.owner?.full_name || "").toLowerCase();
        if (ownerA !== ownerB) return ownerA < ownerB ? -1 : 1;

        const nameA = (a.pet_name || "").toLowerCase();
        const nameB = (b.pet_name || "").toLowerCase();
        return nameA < nameB ? -1 : nameA > nameB ? 1 : 0;
      }),
    [pets]
  );

  // Pick the pet owner first, then the pet list narrows to just
  // that owner's pets instead of one long combined list.
  const ownerOptions = useMemo(() => {
    const seen = new Map();

    petOptions.forEach((pet) => {
      if (pet.owner_id && !seen.has(pet.owner_id)) {
        seen.set(pet.owner_id, {
          id: pet.owner_id,
          full_name: pet.owner?.full_name || "Unnamed Owner",
        });
      }
    });

    return [...seen.values()].sort((a, b) =>
      a.full_name.toLowerCase() < b.full_name.toLowerCase()
        ? -1
        : 1
    );
  }, [petOptions]);

  const petOptionsForOwner = useMemo(
    () =>
      petOptions.filter(
        (pet) => pet.owner_id === form.ownerId
      ),
    [petOptions, form.ownerId]
  );

  const filteredInventoryOptions = useMemo(() => {
    const chosen = form.templateData?.inventoryItems || [];
    const keyword = inventorySearch.trim().toLowerCase();

    return inventoryOptions
      .filter(
        (option) =>
          !chosen.some((entry) => entry.id === option.id)
      )
      .filter(
        (option) =>
          inventoryCategoryTab === "All" ||
          classifyPickerCategory(option.category) === inventoryCategoryTab
      )
      .filter(
        (option) =>
          !keyword ||
          `${option.item_name} ${option.category}`
            .toLowerCase()
            .includes(keyword)
      );
  }, [inventoryOptions, inventorySearch, inventoryCategoryTab, form.templateData]);

  // The medication picker only ever needs two buckets: its own category,
  // plus an "Others" catch-all for anything misclassified/not Medicine.
  const fieldPickerTabs = ["Medicine", "Others"];

  const fieldPickerOptions = useMemo(() => {
    if (!fieldPicker) return [];
    const keyword = fieldPickerSearch.trim().toLowerCase();
    return inventoryOptions
      .filter((option) => {
        const category = classifyPickerCategory(option.category);
        return fieldPickerCategoryTab === "Others" ? category !== "Medicine" : category === "Medicine";
      })
      .filter(
        (option) =>
          !keyword ||
          `${option.item_name} ${option.category}`.toLowerCase().includes(keyword)
      );
  }, [inventoryOptions, fieldPickerSearch, fieldPickerCategoryTab, fieldPicker]);

  // Selecting an item from the Medication quick-pick both fills the line's
  // name (so the vet doesn't have to type the product name) and adds it to
  // the billing basket below (pickInventoryItem already de-dupes there), so
  // it's charged and deducted from stock without a second manual step. The
  // picker's job is done once something is chosen, so the modal closes
  // right after instead of waiting for an explicit Close.
  function pickFieldInventoryItem(option) {
    if (fieldPicker?.type === "medication" && fieldPicker.index != null) {
      updateMedicationLine(fieldPicker.index, { medication: option.item_name });
    }
    pickInventoryItem(option.id);
    setFieldPicker(null);
  }

  // Laboratory Request used to be a free-text field with a "Search" helper;
  // it's now a compact checklist over whatever the clinic actually stocks
  // under the "Test Kits" inventory category, so the list always matches
  // what's really available (no separate hardcoded list to keep in sync).
  const labTestOptions = useMemo(
    () => inventoryOptions.filter((option) => classifyPickerCategory(option.category) === "Test"),
    [inventoryOptions]
  );

  // `laboratoryRequest` stays a plain comma-joined string (same column the
  // history view, PDF export, and AI insight already read) -- this just
  // parses it back out to know which checkboxes should show as ticked.
  const laboratoryRequestNames = useMemo(
    () => String(form.laboratoryRequest || "").split(",").map((name) => name.trim()).filter(Boolean),
    [form.laboratoryRequest]
  );

  // Ticking a box both records the test's name into `laboratoryRequest`
  // and adds/removes it from the billing basket, mirroring what picking it
  // through the old Search flow used to do.
  function toggleLabTest(item) {
    setForm((current) => {
      const existingNames = String(current.laboratoryRequest || "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const nextNames = existingNames.includes(item.item_name)
        ? existingNames.filter((name) => name !== item.item_name)
        : [...existingNames, item.item_name];
      return { ...current, laboratoryRequest: nextNames.join(", ") };
    });

    const inBasket = (form.templateData?.inventoryItems || []).some(
      (entry) => entry.id === item.id
    );
    if (inBasket) {
      removeInventoryItem(item.id);
    } else {
      pickInventoryItem(item.id);
    }
  }

  // Staff and pet owners get a read-only view; only the veterinarian who
  // treats the pet (or an admin) can create or edit a medical record.
  const canEdit = [
    "admin",
    "veterinarian",
  ].includes(
    profile?.role
  );

  const queueLaunch = useMemo(() => {
    const params = new URLSearchParams(
      location.search
    );

    const queueEntryId =
      params.get("queueEntryId");

    const petIds = (
      params.get("petIds") ||
      params.get("petId") ||
      ""
    )
      .split(",")
      .filter(Boolean);

    if (!queueEntryId || !petIds.length) {
      return null;
    }

    const appointmentIds = (
      params.get("appointmentIds") ||
      params.get("appointmentId") ||
      ""
    ).split(",");

    return {
      queueEntryId,
      petIds,
      appointmentIds,
      ownerId: params.get("ownerId") || "",
      veterinarianId:
        params.get("veterinarianId") ||
        (profile?.role === "veterinarian"
          ? profile.id
          : ""),
      originalVeterinarianId:
        params.get("originalVeterinarianId") ||
        "",
      recordTemplate: getMedicalRecordTemplate(
        params.get("template")
      ).value,
      resumeRecordId: params.get("resumeRecordId") || "",
    };
  }, [
    location.search,
    profile?.id,
    profile?.role,
  ]);

  async function load() {
    setLoading(true);
    setError("");

    try {
      const [
        recordRows,
        petRows,
        vetRows,
        inventoryRows,
      ] = await Promise.all([
        getMedicalRecords(
          profile
        ),

        getPets({
          includeArchived:
            true,
        }),

        getActiveVeterinarians(),

        getInventoryItems().catch(
          () => []
        ),
      ]);

      setRecords(
        recordRows
      );

      setInventoryOptions(
        inventoryRows
      );

      setPets(
        profile.role ===
          "pet_owner"
          ? petRows.filter(
              (pet) =>
                pet.owner_id ===
                profile.id
            )
          : petRows
      );

      setVets(
        vetRows
      );
    } catch (e) {
      setError(
        e.message
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!canEdit) return;

    if (!queueLaunch) {
      setQueueContext(null);
      setPendingQueueCompletion(null);
      return;
    }

    setPendingQueueCompletion(null);

    // Start on the first pet right away; the lookup below may move to a
    // later pet (or load a saved record) once it knows what's been charted.
    switchQueuePet(queueLaunch, 0);

    // A multi-pet visit is charted one pet at a time. Reopening it -- a
    // refresh, a re-clicked queue link, a second tab -- should land on the
    // first pet that doesn't have a finalized record yet, instead of always
    // restarting at pet 1. `active` guards against a slow lookup from a
    // superseded navigation landing after a newer one.
    let active = true;
    Promise.all(
      queueLaunch.petIds.map((petId) =>
        getMedicalRecords(profile, { petId }).catch(() => [])
      )
    ).then((perPetRecords) => {
      if (!active) return;
      const allRecords = perPetRecords.flat();

      // Explicit resume (from the Queue page's Drafts panel) takes priority
      // -- it can target any pet's record in this visit, Draft or Finalized.
      if (queueLaunch.resumeRecordId) {
        const resumeRecord = allRecords.find(
          (record) => record.id === queueLaunch.resumeRecordId
        );
        const resumeIndex = resumeRecord
          ? queueLaunch.petIds.indexOf(resumeRecord.pet_id)
          : -1;
        if (resumeIndex >= 0) {
          switchQueuePet(queueLaunch, resumeIndex, resumeRecord);
          return;
        }
      }

      const firstOpenIndex = queueLaunch.petIds.findIndex(
        (petId) =>
          !allRecords.some(
            (record) =>
              record.pet_id === petId &&
              record.queue_entry_id === queueLaunch.queueEntryId &&
              record.record_status === "Finalized"
          )
      );

      if (firstOpenIndex > 0) switchQueuePet(queueLaunch, firstOpenIndex);
    });

    return () => { active = false; };
    // switchQueuePet only uses state setters and refs, so it's safe to leave out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, queueLaunch, profile]);

  // Points the queued record form at one pet of the visit: that pet's
  // appointment, history and a blank form for the current template. If
  // `record` is given it's loaded as-is; otherwise any record already saved
  // for this visit + pet + template (Draft or Finalized) is loaded instead
  // of the blank form, so clicking Complete updates it in place rather than
  // overwriting it with empty fields.
  function switchQueuePet(context, index, record = null) {
    const petId = context.petIds[index];
    const appointmentId = context.appointmentIds[index] || "";
    const template = record?.record_template || context.recordTemplate;
    const seq = ++queuePetLoadSeq.current;
    const isCurrent = () => seq === queuePetLoadSeq.current;

    const nextContext = {
      ...context,
      currentIndex: index,
      selectedPetId: petId,
      selectedAppointmentId: appointmentId,
    };
    setQueueContext(nextContext);

    setForm(
      record
        ? recordToFormValues(record)
        : {
            ...blank,
            petId,
            ownerId: context.ownerId,
            veterinarianId: context.veterinarianId,
            originalVeterinarianId: context.originalVeterinarianId,
            appointmentId,
            recordTemplate: template,
            templateData: {},
          }
    );

    if (!record) {
      getMedicalRecords(profile, { petId })
        .then((petRecords) => {
          if (!isCurrent()) return;
          const saved = petRecords.find(
            (row) =>
              row.queue_entry_id === context.queueEntryId &&
              (row.record_template || DEFAULT_MEDICAL_RECORD_TEMPLATE) === template
          );
          if (saved) setForm(recordToFormValues(saved));
        })
        .catch(() => {});
    }

    getAppointmentsForPet(petId)
      .then((rows) => { if (isCurrent()) setAppointments(rows); })
      .catch(() => { if (isCurrent()) setAppointments([]); });

    // History panel: every vet's finalized past visits for this pet, minus
    // whatever's already been saved for the visit in progress right now.
    getMedicalRecords(profile, { petId, allVeterinarians: true })
      .then((pastRecords) => {
        if (!isCurrent()) return;
        setHistoryRecords(
          pastRecords.filter(
            (row) => row.queue_entry_id !== context.queueEntryId
          )
        );
      })
      .catch(() => { if (isCurrent()) setHistoryRecords([]); });

    setViewingHistoryId(null);
    setInventorySearch("");
    setShow(true);

    return nextContext;
  }

  function chooseOwner(ownerId) {
    setForm((current) => ({
      ...current,
      ownerId,
      petId: "",
      appointmentId: "",
    }));

    setAppointments([]);
  }

  async function choosePet(
    id
  ) {
    setForm((current) => ({
      ...current,
      petId: id,
      appointmentId: "",
    }));

    if (!id) {
      setAppointments([]);
      return;
    }

    try {
      setAppointments(
        await getAppointmentsForPet(
          id
        )
      );
    } catch {
      setAppointments([]);
    }
  }

  function updateListItem(field, index, patch) {
    setForm((current) => {
      const list = [...(current[field] || [])];
      list[index] = { ...list[index], ...patch };
      return { ...current, [field]: list };
    });
  }

  function addListItem(field, item) {
    setForm((current) => ({
      ...current,
      [field]: [...(current[field] || []), item],
    }));
  }

  function removeListItem(field, index) {
    setForm((current) => ({
      ...current,
      [field]: (current[field] || []).filter(
        (_, i) => i !== index
      ),
    }));
  }

  function updateTemplateData(patch) {
    setForm((current) => ({
      ...current,
      templateData: {
        ...(current.templateData || {}),
        ...patch,
      },
    }));
  }

  function pickInventoryItem(value) {
    if (!value) return;

    const current = form.templateData?.inventoryItems || [];

    if (value === "NA") {
      updateTemplateData({
        inventoryItems: [
          { id: "NA", item_name: "N/A", isNA: true },
        ],
      });
      setInventorySearch("");
      return;
    }

    const item = inventoryOptions.find(
      (option) => option.id === value
    );
    if (!item) return;

    const withoutNA = current.filter(
      (entry) => !entry.isNA
    );
    if (withoutNA.some((entry) => entry.id === item.id)) return;

    updateTemplateData({
      inventoryItems: [
        ...withoutNA,
        {
          id: item.id,
          item_name: item.item_name,
          category: item.category,
          unit: item.unit,
          unit_price: Number(item.unit_price || 0),
          quantity: 1,
        },
      ],
    });
    setInventorySearch("");
  }

  function updateInventoryItemQuantity(id, quantity) {
    const value = Math.max(1, Math.round(Number(quantity) || 1));
    updateTemplateData({
      inventoryItems: (form.templateData?.inventoryItems || []).map((entry) =>
        entry.id === id ? { ...entry, quantity: value } : entry
      ),
    });
  }

  // "Medication prescribed" supports multiple prescription lines, each with
  // its own Medication/Dosage/Frequency/Duration, stored under
  // templateData.medications (a plain JSON array, so no schema change is
  // needed). The medical_records table itself only has single text columns
  // for these four fields, so every mutation here also re-joins the rows
  // into those columns ("; "-separated) -- this keeps the AI insight prompt
  // and the printed medical record PDF (which both read the flat columns)
  // showing every line without needing any changes themselves.
  function summarizeMedicationRows(rows) {
    const nonEmpty = rows.filter(
      (row) => row.medication?.trim() || row.dosage?.trim() || row.frequency?.trim() || row.duration?.trim()
    );
    return {
      medication: nonEmpty.map((row) => row.medication || "").join("; "),
      dosage: nonEmpty.map((row) => row.dosage || "").join("; "),
      frequency: nonEmpty.map((row) => row.frequency || "").join("; "),
      duration: nonEmpty.map((row) => row.duration || "").join("; "),
    };
  }

  function updateMedicationLine(index, patch) {
    setForm((current) => {
      const rows = [...(current.templateData?.medications || [])];
      const previous = rows[index] || {};
      const next = { ...previous, ...patch };
      // Changing the medication re-reads its strength into Dosage. If the
      // new name has no strength, drop a dosage that only came from the old
      // name so it doesn't linger under the wrong medicine.
      if ("medication" in patch) {
        const strength = extractMedicationStrength(patch.medication);
        const previousStrength = extractMedicationStrength(previous.medication);
        if (strength) next.dosage = strength;
        else if (previousStrength && previous.dosage === previousStrength) next.dosage = "";
      }
      rows[index] = next;
      return {
        ...current,
        ...summarizeMedicationRows(rows),
        templateData: { ...(current.templateData || {}), medications: rows },
      };
    });
  }

  function addMedicationLine() {
    setForm((current) => ({
      ...current,
      templateData: {
        ...(current.templateData || {}),
        medications: [
          ...(current.templateData?.medications || []),
          { medication: "", dosage: "", frequency: "", duration: "" },
        ],
      },
    }));
  }

  function removeMedicationLine(index) {
    setForm((current) => {
      const rows = (current.templateData?.medications || []).filter((_, i) => i !== index);
      return {
        ...current,
        ...summarizeMedicationRows(rows),
        templateData: { ...(current.templateData || {}), medications: rows },
      };
    });
  }

  // "Sig" (from the Latin "signa") is the pharmacy term for a medication's
  // directions for use -- how the owner should actually give it (frequency,
  // route, duration). It's per medicine line, typed by the vet, and flows
  // through to the prescriptions table (via syncPrescriptions at staff
  // checkout) and onto the printed Rx PDF -- never calculated or pre-filled.
  function updateInventoryItemSig(id, value) {
    updateTemplateData({
      inventoryItems: (form.templateData?.inventoryItems || []).map((entry) =>
        entry.id === id ? { ...entry, sig: value } : entry
      ),
    });
  }

  function removeInventoryItem(id) {
    updateTemplateData({
      inventoryItems: (
        form.templateData?.inventoryItems || []
      ).filter((entry) => entry.id !== id),
    });
  }

  function closeQueuedRecordModal(petId = form.petId) {
    setPendingQueueCompletion(null);
    setQueueContext(null);
    setShow(false);
    setForm(blank);

    // The finalized consultation is now viewed under Animal Patients, not
    // this module -- land the veterinarian there, at the exact pet, instead
    // of leaving them on this page.
    if (petId) {
      const basePath =
        profile?.role === "admin" ? "/admin/pets" :
        profile?.role === "staff" ? "/staff/patients" :
        "/veterinarian/patients";
      navigate(`${basePath}?pet=${petId}`);
    }
  }

  // Best-effort: generates the per-consultation AI Health Insight for a
  // just-finalized record and persists it (see saveConsultationInsight).
  // Never awaited by a caller and never throws -- the consultation is
  // already completed and billed regardless of whether this succeeds (e.g.
  // no Groq API key configured). PetManagementModule falls back to
  // generating it live if this didn't get to run.
  function triggerInsightPersistence(record) {
    if (!record?.id || !record?.pet_id) return;
    const pet = pets.find((item) => item.id === record.pet_id);
    if (!pet) return;

    getPreviousMedicalRecordsForAi(record.pet_id, record.id)
      .then((previousRecords) =>
        generateConsultationHealthInsight({ ...record, pet }, previousRecords)
      )
      .then((insightText) => saveConsultationInsight(record.id, insightText))
      .catch(() => {});
  }

  // History panel's "View AI Insight" -- opens in a modal (the History
  // column is too narrow for the insight's own 2-column layout to read
  // comfortably inline). Completing a consultation already generates and
  // persists this via triggerInsightPersistence above, so the common case
  // here is just reading the cached template_data.aiHealthInsight back out
  // -- this only calls the AI live as a fallback for the rare case that
  // background generation didn't run (e.g. no Groq key configured at the
  // time, or an older record).
  function openHistoryInsight(record) {
    setOpenHistoryInsightId(record.id);
    if (historyInsights[record.id]) return;
    loadHistoryInsight(record);
  }

  async function loadHistoryInsight(record) {
    const cachedInsight = record.template_data?.aiHealthInsight;
    if (cachedInsight) {
      setHistoryInsights((current) => ({
        ...current,
        [record.id]: {
          text: cachedInsight,
          loading: false,
          error: "",
          riskLevel: parseConsultationInsight(cachedInsight).riskLevel,
        },
      }));
      return;
    }

    setHistoryInsights((current) => ({
      ...current,
      [record.id]: { ...current[record.id], loading: true, error: "" },
    }));

    try {
      const previousRecords = historyRecords.filter(
        (item) =>
          item.id !== record.id &&
          new Date(item.consultation_date || 0) < new Date(record.consultation_date || 0)
      );
      const text = await generateConsultationHealthInsight({ ...record, pet: selectedPet }, previousRecords);
      const { riskLevel } = parseConsultationInsight(text);
      setHistoryInsights((current) => ({
        ...current,
        [record.id]: { text, loading: false, error: "", riskLevel },
      }));
    } catch (insightError) {
      setHistoryInsights((current) => ({
        ...current,
        [record.id]: {
          text: "",
          loading: false,
          error: insightError.message || "Unable to generate the AI health insight.",
          riskLevel: null,
        },
      }));
    }
  }

  async function retryQueueCompletion() {
    if (
      !queueContext ||
      !pendingQueueCompletion ||
      saving
    ) {
      return;
    }

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      // Idempotent -- a no-op if the first attempt already got this far
      // before the billing handoff failed.
      await finalizeQueueDrafts(queueContext.queueEntryId);

      await markConsultationReadyForBilling(
        queueContext.queueEntryId,
        profile
      );

      // Frees up the veterinarian's queue slot -- without this the ticket
      // stays stuck on "Serving" even after the visit is actually done,
      // which is what let a second patient also show as "Serving" for the
      // same vet at once.
      await completeQueueEntry(queueContext.queueEntryId, profile);

      pushToast(
        "The consultation is finalized and sent to Staff POS for billing.",
        "success",
        "Medical record completed"
      );
      triggerInsightPersistence(
        records.find((record) => record.id === pendingQueueCompletion.recordId)
      );
      closeQueuedRecordModal();
    } catch (queueError) {
      setError(
        `Medical record is already saved, but it could not be sent to billing: ${queueError.message} Click Retry Complete to try again without creating another record.`
      );
    } finally {
      setSaving(false);
    }
  }

  async function saveQueuedTemplate(nextTemplate = "", resumeRecord = null) {
    if (!queueContext || saving) return;

    if (pendingQueueCompletion) {
      await retryQueueCompletion();
      return;
    }

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      // Switching to another template mid-visit only ever saves the current
      // one as a Draft -- it isn't finalized until Complete is clicked (at
      // which point finalizeQueueDrafts sweeps up every other Draft left
      // over from earlier template switches too).
      const savedRecord = await saveMedicalRecord(
        {
          ...form,
          recordStatus: nextTemplate ? "Draft" : "Finalized",
          queueEntryId: queueContext.queueEntryId,
        },
        profile
      );

      setForm((current) => ({
        ...current,
        id: savedRecord?.id || current.id,
        recordStatus: nextTemplate ? "Draft" : "Finalized",
      }));

      await load();

      if (nextTemplate) {
        const nextContext = {
          ...queueContext,
          selectedPetId: form.petId,
          selectedAppointmentId: form.appointmentId,
          currentIndex: Math.max(
            0,
            queueContext.petIds.indexOf(form.petId)
          ),
        };

        setQueueContext(nextContext);
        setPendingQueueCompletion(null);
        setSuccess(
          resumeRecord
            ? `${activeTemplate.label} saved as a draft.`
            : `${activeTemplate.label} saved as a draft. Add the next record for this appointment.`
        );
        openAdditionalTemplate(nextTemplate, nextContext, resumeRecord);
        return;
      }

      // Multi-pet visit: each pet gets its own medical record. Completing
      // one pet moves on to the next; only the last pet's Complete finalizes
      // the visit and sends it to billing.
      const petIndex = queueContext.petIds.indexOf(
        savedRecord?.pet_id || form.petId
      );
      const nextPetIndex = petIndex + 1;

      if (petIndex >= 0 && nextPetIndex < queueContext.petIds.length) {
        const doneName = getQueuePetName(queueContext.petIds[petIndex]);
        const nextName = getQueuePetName(queueContext.petIds[nextPetIndex]);

        triggerInsightPersistence(savedRecord);
        switchQueuePet(queueContext, nextPetIndex);
        pushToast(
          `Now add the record for ${nextName} (pet ${nextPetIndex + 1} of ${queueContext.petIds.length}).`,
          "success",
          `${doneName}'s medical record completed`
        );
        return;
      }

      try {
        await finalizeQueueDrafts(queueContext.queueEntryId);

        await markConsultationReadyForBilling(
          queueContext.queueEntryId,
          profile
        );

        // Frees up the veterinarian's queue slot -- without this the ticket
        // stays stuck on "Serving" even after the visit is actually done,
        // which is what let a second patient also show as "Serving" for
        // the same vet at once.
        await completeQueueEntry(queueContext.queueEntryId, profile);

        pushToast(
          `${getQueuePetName(savedRecord?.pet_id || form.petId) || "The pet"}'s medical record is finalized and the consultation was sent to Staff POS for billing.`,
          "success",
          "Medical record completed"
        );
        triggerInsightPersistence(savedRecord);
        closeQueuedRecordModal(savedRecord?.pet_id || form.petId);
      } catch (queueError) {
        setPendingQueueCompletion({
          recordId: savedRecord?.id || form.id || null,
          templateLabel: activeTemplate.label,
        });
        setError(
          `Medical record saved, but it could not be sent to billing: ${queueError.message} Click Retry Complete to try again without creating another record.`
        );
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function confirmComplete() {
    setShowCompleteConfirm(false);
    await saveQueuedTemplate();
  }

  async function submit(event) {
    event.preventDefault();

    // Without this guard a rapid double-click (or a slow request the user
    // retries by clicking again) fires this handler twice; since form.id is
    // still empty on the second call, saveMedicalRecord inserts a second,
    // blank record instead of updating the first. Mirrors the same guard
    // saveQueuedTemplate already uses below.
    if (saving) return;

    if (!pendingQueueCompletion && !healthRecordReady()) return;

    if (queueContext) {
      if (pendingQueueCompletion) {
        await retryQueueCompletion();
        return;
      }

      setShowCompleteConfirm(true);
      return;
    }

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      await saveMedicalRecord(
        { ...form, recordStatus: "Finalized" },
        profile
      );
      await load();
      pushToast("Your changes to this medical record were saved.", "success", "Medical record saved");
      setPendingQueueCompletion(null);
      setShow(false);
      setForm(blank);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function fileChange(
    event
  ) {
    const file =
      event.target
        .files?.[0];

    if (!file) {
      return;
    }

    setSaving(true);

    try {
      const url =
        await uploadMedicalAttachment(
          file,
          profile.id
        );

      setForm(
        (current) => ({
          ...current,
          attachmentUrl:
            url,
        })
      );
    } catch (e) {
      setError(
        e.message
      );
    } finally {
      setSaving(false);
    }
  }

  // `resumeRecord`, when given, reopens an already-saved (Draft or
  // Finalized) record for this template instead of a blank form -- used
  // when the vet switches back to a template they'd already started.
  function openAdditionalTemplate(template, context = queueContext, resumeRecord = null) {
    if (!context) return;

    if (resumeRecord) {
      setForm(recordToFormValues(resumeRecord));
      setInventorySearch("");
      setShow(true);
      return;
    }

    const petId =
      context.selectedPetId ||
      context.petIds[0];

    const appointmentId =
      context.selectedAppointmentId ||
      context.appointmentIds[
        context.petIds.indexOf(petId)
      ] ||
      "";

    setForm({
      ...blank,
      petId,
      ownerId: context.ownerId,
      veterinarianId:
        context.veterinarianId,
      originalVeterinarianId:
        context.originalVeterinarianId,
      appointmentId,
      recordTemplate: template,
      templateData: {},
    });

    getAppointmentsForPet(petId)
      .then(setAppointments)
      .catch(() => setAppointments([]));

    setInventorySearch("");
    setShow(true);
  }

  // Left-rail "Choose Template" click. Before anything has been saved for
  // this visit there's nothing to preserve, so just switch locally with no
  // network call and no confirmation. Once at least one template has been
  // saved, leaving the current one always asks for confirmation first --
  // see confirmTemplateSwitch, which saves the current entry as a Draft
  // (or resumes the target template's own saved data if it already has
  // some) before switching.
  function selectTemplate(template) {
    if (saving) return;
    setViewingHistoryId(null);
    if (template === form.recordTemplate) return;

    if (visitSavedRecords.length === 0 && !form.id) {
      setForm((current) => ({
        ...blank,
        petId: current.petId,
        ownerId: current.ownerId,
        veterinarianId: current.veterinarianId,
        originalVeterinarianId: current.originalVeterinarianId,
        appointmentId: current.appointmentId,
        consultationDate: current.consultationDate,
        recordTemplate: template,
        templateData: {},
      }));
      setInventorySearch("");
      return;
    }

    const existing = visitSavedRecords.find(
      (record) => record.record_template === template
    );

    setPendingTemplateSwitch({
      template,
      label: getMedicalRecordTemplate(template).label,
      existing: existing || null,
    });
  }

  function confirmTemplateSwitch() {
    if (!pendingTemplateSwitch || saving) return;

    const { template, existing } = pendingTemplateSwitch;
    setPendingTemplateSwitch(null);
    saveQueuedTemplate(template, existing);
  }

  // Explicit "Save as Draft" action -- saves the current template's
  // progress without finalizing the visit and without switching to another
  // template, so the vet can step away and pick this exact entry back up
  // later from the Drafts list.
  async function saveAsDraft() {
    if (!queueContext || saving) return;

    setSaving(true);
    setError("");
    setSuccess("");

    try {
      const savedRecord = await saveMedicalRecord(
        {
          ...form,
          recordStatus: "Draft",
          queueEntryId: queueContext.queueEntryId,
        },
        profile
      );

      setForm((current) => ({
        ...current,
        id: savedRecord?.id || current.id,
        recordStatus: "Draft",
      }));

      await load();
      setSuccess(`${activeTemplate.label} progress saved.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  // Drafts panel "Resume" button -- reuses the exact same
  // confirm-then-switch flow as clicking the template in the rail would.
  function resumeDraft(draft) {
    setShowDrafts(false);
    selectTemplate(draft.record_template);
  }

  // "AI Insight" button in the actions bar -- generates an insight straight
  // from whatever is currently typed into the form, without requiring a
  // save first. Builds a record-shaped object from the live form values
  // (same field mapping saveMedicalRecord uses) and calls the AI service
  // directly, so it always reflects the latest unsaved edits.
  function buildLiveRecordForInsight() {
    return {
      consultation_date: form.consultationDate || new Date().toISOString().slice(0, 10),
      chief_complaint: form.chiefComplaint?.trim() || null,
      symptoms: form.symptoms?.trim() || null,
      vital_signs: form.vitalSigns?.trim() || null,
      weight: form.weight === "" || form.weight == null ? null : Number(form.weight),
      temperature: form.temperature === "" || form.temperature == null ? null : Number(form.temperature),
      diagnosis: form.diagnosis?.trim() || null,
      treatment: form.treatment?.trim() || null,
      treatment_plan: form.treatmentPlan?.trim() || null,
      medication: form.medication?.trim() || null,
      dosage: form.dosage?.trim() || null,
      frequency: form.frequency?.trim() || null,
      duration: form.duration?.trim() || null,
      laboratory_request: form.laboratoryRequest?.trim() || null,
      laboratory_result: form.laboratoryResult?.trim() || null,
      vaccination: form.vaccination?.trim() || null,
      follow_up_date: form.followUpDate || null,
      veterinarian_notes: form.veterinarianNotes?.trim() || null,
      record_status: form.recordStatus || "Draft",
      record_template: form.recordTemplate,
      pet: selectedPet,
    };
  }

  async function openCurrentInsight() {
    setShowCurrentInsight(true);
    setCurrentInsight((current) => ({ text: current?.text || "", loading: true, error: "", riskLevel: current?.riskLevel || null }));
    try {
      const liveRecord = buildLiveRecordForInsight();
      const text = await generateConsultationHealthInsight(liveRecord, historyRecords);
      const { riskLevel } = parseConsultationInsight(text);
      setCurrentInsight({ text, loading: false, error: "", riskLevel });
    } catch (insightError) {
      setCurrentInsight({
        text: "",
        loading: false,
        error: insightError.message || "Unable to generate the AI health insight.",
        riskLevel: null,
      });
    }
  }

  return (
    <div className="mr">

      {show && (
        <div className="mrp">
          {error && (
            <div className="alert err">
              {error}
            </div>
          )}

          {healthNotice && (
            <div key={healthNotice.key} className="alert err" data-toast-title={healthNotice.title}>
              {healthNotice.text}
            </div>
          )}

          {success && (
            <div className="alert ok">
              {success}
            </div>
          )}

          <div className="mrp-top-row">
            {queueContext && (
              <div className="queue-context-banner">
                {pendingQueueCompletion
                  ? `${pendingQueueCompletion.templateLabel} is already saved. Retry Complete to send this consultation to billing without creating another record.`
                  : <>
                      Adding {activeTemplate.label} for{" "}
                      <strong>{getQueuePetName(form.petId)}</strong>{" "}
                      (pet {queueContext.currentIndex + 1}{" "}
                      of {queueContext.petIds.length}{" "}
                      in this visit). Choose a
                      different template on the left
                      whenever you need to, then
                      choose Complete to{" "}
                      {hasMoreQueuePets
                        ? `save this pet's record and continue to ${getQueuePetName(queueContext.petIds[queueContext.currentIndex + 1])}.`
                        : "finish this consultation."}
                    </>}
              </div>
            )}

            <button
              type="button"
              className="mrp-back"
              aria-label="Back to Queue"
              title="Back to Queue"
              onClick={() => {
                setPendingQueueCompletion(null);
                setQueueContext(null);
                setShow(false);
                setForm(blank);
                setViewingHistoryId(null);

                // Closing without completing returns straight to the
                // veterinarian's queue -- this form is only ever reached
                // from there now, never from a standalone records page.
                const queuePath =
                  profile?.role === "admin" ? "/admin/queue" :
                  profile?.role === "staff" ? "/staff/queue" :
                  "/veterinarian/queue";
                navigate(queuePath);
              }}
            >
              <X size={18} />
            </button>
          </div>

          <form
            onSubmit={
              submit
            }
          >
            <div className="context-fields mrp-summary">
              <label>
                Pet Owner<span className="required-mark"> *</span>

                {queueContext ? (
                  <button
                    type="button"
                    className="mrp-locked-field-btn"
                    disabled={!selectedPet?.owner}
                    onClick={() => setShowOwnerProfile(true)}
                  >
                    <span>
                      {selectedPet?.owner?.full_name ||
                        ownerOptions.find((owner) => owner.id === form.ownerId)?.full_name ||
                        "—"}
                    </span>
                    <Eye size={15} />
                  </button>
                ) : (
                  <select
                    required
                    value={
                      form.ownerId
                    }
                    onChange={(e) =>
                      chooseOwner(
                        e.target
                          .value
                      )
                    }
                  >
                    <option value="">
                      Select pet owner
                    </option>

                    {ownerOptions.map(
                      (owner) => (
                        <option
                          key={
                            owner.id
                          }
                          value={
                            owner.id
                          }
                        >
                          {
                            owner.full_name
                          }
                        </option>
                      )
                    )}
                  </select>
                )}
              </label>

              <label>
                Pet<span className="required-mark"> *</span>

                {queueContext ? (
                  <button
                    type="button"
                    className="mrp-locked-field-btn"
                    disabled={!selectedPet}
                    onClick={() => setShowPetProfile(true)}
                  >
                    <span>
                      {selectedPet
                        ? `${selectedPet.pet_name}${selectedPet.species ? ` — ${selectedPet.species}` : ""}`
                        : "—"}
                    </span>
                    <Eye size={15} />
                  </button>
                ) : (
                  <select
                    required
                    disabled={
                      !form.ownerId
                    }
                    value={
                      form.petId
                    }
                    onChange={(e) =>
                      choosePet(
                        e.target
                          .value
                      )
                    }
                  >
                    <option value="">
                      {form.ownerId
                        ? "Select pet"
                        : "Select pet owner first"}
                    </option>

                    {petOptionsForOwner.map(
                      (pet) => (
                        <option
                          key={
                            pet.id
                          }
                          value={
                            pet.id
                          }
                        >
                          {
                            pet.pet_name
                          }
                          {pet.species
                            ? ` — ${pet.species}`
                            : ""}
                        </option>
                      )
                    )}
                  </select>
                )}
              </label>

              {profile.role !== "veterinarian" && (
                <label>
                  Veterinarian<span className="required-mark"> *</span>

                  <select
                    required
                    disabled={
                      !!queueContext
                    }
                    value={
                      form.veterinarianId
                    }
                    onChange={(e) =>
                      setForm({
                        ...form,
                        veterinarianId:
                          e.target
                            .value,
                      })
                    }
                  >
                    <option value="">
                      Select veterinarian
                    </option>

                    {vets.map(
                      (vet) => (
                        <option
                          key={
                            vet.id
                          }
                          value={
                            vet.id
                          }
                        >
                          {
                            vet.full_name
                          }
                        </option>
                      )
                    )}
                  </select>
                </label>
              )}

              <label>
                Appointment

                <select
                  disabled={!!queueContext}
                  value={
                    form.appointmentId
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      appointmentId:
                        e.target
                          .value,
                    })
                  }
                >
                  <option value="">
                    No appointment
                    reference
                  </option>

                  {appointments.map(
                    (
                      appointment
                    ) => (
                      <option
                        key={
                          appointment.id
                        }
                        value={
                          appointment.id
                        }
                      >
                        {
                          formatDateLong(appointment.appointment_date)
                        }{" "}
                        {
                          formatTime12h(appointment.start_time)
                        }
                      </option>
                    )
                  )}
                </select>
              </label>

              <label>
                Consultation Date<span className="required-mark"> *</span>

                <input
                  type="date"
                  required
                  disabled={!!queueContext}
                  value={
                    form.consultationDate
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      consultationDate:
                        e.target
                          .value,
                    })
                  }
                />
              </label>

            </div>

            <div className="mrp-grid">
              <aside className="mrp-rail">
                <div className="mrp-rail-head">
                  <span className="mrp-rail-title">Choose Template</span>

                  <button
                    type="button"
                    className="mrp-drafts-toggle"
                    onClick={() => setShowDrafts((current) => !current)}
                  >
                    Drafts
                    {visitDraftRecords.length > 0 && (
                      <span className="mrp-drafts-count">{visitDraftRecords.length}</span>
                    )}
                  </button>
                </div>

                {showDrafts && (
                  <div className="mrp-drafts-panel">
                    {visitDraftRecords.length === 0 ? (
                      <p className="mrp-drafts-empty">No drafts saved for this visit yet.</p>
                    ) : (
                      visitDraftRecords.map((draft) => (
                        <button
                          type="button"
                          key={draft.id}
                          className="mrp-drafts-item"
                          disabled={saving}
                          onClick={() => resumeDraft(draft)}
                        >
                          {getMedicalRecordTemplate(draft.record_template).label}
                        </button>
                      ))
                    )}
                  </div>
                )}

                {MEDICAL_RECORD_TEMPLATES.map((template) => (
                  <button
                    type="button"
                    key={template.value}
                    className={`mrp-rail-item${form.recordTemplate === template.value ? " active" : ""}${visitSavedTemplateValues.includes(template.value) ? " saved" : ""}`}
                    disabled={saving}
                    onClick={() => selectTemplate(template.value)}
                  >
                    <span>{template.label}</span>
                    {visitSavedTemplateValues.includes(template.value) && <Check size={14} />}
                  </button>
                ))}
              </aside>

              <section className="mr-panel">
                {photoCompareOpen && (
                  <PhotoCompareModal
                    sources={photoCompareSources}
                    onClose={() => setPhotoCompareOpen(false)}
                  />
                )}
                {viewingHistoryRecord ? (
                  <div className="mrp-history-view">
                    <div className="mrp-history-view-head">
                      <div>
                        <p className="mrp-eyebrow">Past Visit — Read Only</p>
                        <h2>{getMedicalRecordTemplate(viewingHistoryRecord.record_template).label}</h2>
                        <span className="mrp-history-view-meta">
                          {formatDateLong(viewingHistoryRecord.consultation_date)}
                          {viewingHistoryRecord.created_at ? ` · ${formatClockTime(viewingHistoryRecord.created_at)}` : ""}
                          {" · "}{formatVetName(viewingHistoryRecord.veterinarian)}
                        </span>
                      </div>
                      <button type="button" className="mrp-history-view-close" aria-label="Back to current consultation" title="Back to current consultation" onClick={() => setViewingHistoryId(null)}>
                        <X size={16} />
                      </button>
                    </div>

                    <p className="mrp-history-readonly-note">
                      Finalized record — shown as read-only so past visits can't be altered.
                    </p>

                    {viewingHistoryRecord.original_veterinarian_id &&
                      viewingHistoryRecord.original_veterinarian_id !== viewingHistoryRecord.veterinarian_id && (
                        <p className="mrp-reassignment-note">
                          Originally assigned to {formatVetName(viewingHistoryRecord.original_veterinarian)} — this
                          visit was covered by {formatVetName(viewingHistoryRecord.veterinarian)} as an emergency
                          substitute.
                        </p>
                      )}

                    <div className="mrp-history-section">
                      <h4>Complaint &amp; Findings</h4>

                      <div className="mrp-history-field">
                        <span>Chief Complaint</span>
                        <p>{viewingHistoryRecord.chief_complaint || "Not recorded"}</p>
                      </div>

                      <div className="mrp-history-field">
                        <span>Symptoms</span>
                        <p>{viewingHistoryRecord.symptoms || "Not recorded"}</p>
                      </div>

                      <div className="mrp-history-field">
                        <span>Vital Signs</span>
                        <p>{viewingHistoryRecord.vital_signs || "Not recorded"}</p>
                      </div>
                    </div>

                    <div className="mrp-history-section">
                      <h4>Diagnosis &amp; Treatment</h4>

                      <div className="mrp-history-field">
                        <span>Diagnosis</span>
                        <p>{viewingHistoryRecord.diagnosis || "Not recorded"}</p>
                      </div>

                      <div className="mrp-history-field">
                        <span>Treatment</span>
                        <p>{viewingHistoryRecord.treatment || viewingHistoryRecord.treatment_plan || "Not recorded"}</p>
                      </div>

                      <div className="mrp-history-field">
                        <span>Medications</span>
                        <p>
                          {viewingHistoryRecord.medication
                            ? `${viewingHistoryRecord.medication}${viewingHistoryRecord.dosage ? ` · ${viewingHistoryRecord.dosage}` : ""}${viewingHistoryRecord.frequency ? ` · ${viewingHistoryRecord.frequency}` : ""}${viewingHistoryRecord.duration ? ` · ${viewingHistoryRecord.duration}` : ""}`
                            : "Not recorded"}
                        </p>
                      </div>

                      <div className="mrp-history-field">
                        <span>Laboratory Results</span>
                        <p>{viewingHistoryRecord.laboratory_result || "Not recorded"}</p>
                      </div>

                      {viewingHistoryRecord.vaccination && (
                        <div className="mrp-history-field">
                          <span>Vaccination</span>
                          <p>{viewingHistoryRecord.vaccination}</p>
                        </div>
                      )}

                      {(viewingHistoryRecord.template_data?.inventoryItems || []).filter((item) => !item.isNA).length > 0 && (
                        <div className="mrp-history-field">
                          <span>Services, Tests &amp; Prescribed Medicine</span>
                          <ul className="mrp-history-items-list">
                            {viewingHistoryRecord.template_data.inventoryItems.filter((item) => !item.isNA).map((item) => (
                              <li key={item.id}>
                                {item.item_name}{item.category ? ` (${item.category})` : ""} × {item.quantity ?? 1}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>

                    <div className="mrp-history-section">
                      <h4>Notes</h4>

                      <div className="mrp-history-field">
                        <span>Veterinarian Notes</span>
                        <p>{viewingHistoryRecord.veterinarian_notes || "No additional notes."}</p>
                      </div>
                    </div>

                    <RecordPhotoGallery
                      photos={photosOf(viewingHistoryRecord)}
                      onCompare={photoCompareCount >= 2 ? () => setPhotoCompareOpen(true) : undefined}
                    />

                    {viewingHistoryRecord.follow_up_date && (
                      <p className="mrp-history-followup">
                        Next visit: {formatDateLong(viewingHistoryRecord.follow_up_date)}
                      </p>
                    )}

                    <div className="mrp-history-actions">
                      <button
                        type="button"
                        className="mrp-history-pdf-btn"
                        onClick={async () => {
                          try {
                            const url = await printMedicalRecordDocument(viewingHistoryRecord, selectedPet, {
                              veterinarianName: viewingHistoryRecord.veterinarian?.full_name || "",
                              veterinarianPhone: viewingHistoryRecord.veterinarian?.phone || "",
                              veterinarianLicense: viewingHistoryRecord.veterinarian?.license_number || "",
                              visitDateTime: viewingHistoryRecord.consultation_date ? formatHistoryDate(viewingHistoryRecord.consultation_date) : "",
                              petAge: formatPetAge(selectedPet?.date_of_birth),
                            });
                            printPreview.showPdf(url, "Print Medical Record");
                          } catch (pdfError) {
                            setError(pdfError.message || "Unable to generate this record's PDF.");
                          }
                        }}
                      >
                        <Printer size={13} /> PDF
                      </button>

                      <button
                        type="button"
                        className="mrp-history-insight-btn"
                        onClick={() => openHistoryInsight(viewingHistoryRecord)}
                      >
                        <BrainCircuit size={13} /> AI Insight
                      </button>

                      {historyPrescriptions[viewingHistoryRecord.id]?.loading ? (
                        <span className="mrp-history-rx-status">Checking…</span>
                      ) : (historyPrescriptions[viewingHistoryRecord.id]?.data || []).length > 0 ? (
                        <button
                          type="button"
                          className="mrp-history-pdf-btn"
                          onClick={() => {
                            try {
                              const { url, download } = downloadPrescriptionPadPdf(historyPrescriptions[viewingHistoryRecord.id].data, {
                                veterinarianName: formatVetName(viewingHistoryRecord.veterinarian, ""),
                                veterinarianPhone: viewingHistoryRecord.veterinarian?.phone || "",
                                veterinarianLicense: viewingHistoryRecord.veterinarian?.license_number || "",
                                ownerName: selectedPet?.owner?.full_name,
                                ownerAddress: selectedPet?.owner?.address,
                                petName: selectedPet?.pet_name,
                                petSpecies: selectedPet?.species,
                                petBreed: selectedPet?.breed,
                                petAge: formatPetAge(selectedPet?.date_of_birth),
                                date: viewingHistoryRecord.consultation_date ? formatHistoryDate(viewingHistoryRecord.consultation_date) : "",
                              });
                              printPreview.showPdf(url, "Prescription", { onDownload: download, showPrint: false });
                            } catch (pdfError) {
                              setError(pdfError.message || "Unable to generate the prescription PDF.");
                            }
                          }}
                        >
                          <Pill size={13} /> Rx PDF
                        </button>
                      ) : (
                        <span className="mrp-history-rx-status mrp-history-rx-none">No Prescription Given</span>
                      )}
                    </div>

                    {historyInsights[viewingHistoryRecord.id]?.riskLevel && (
                      <span className={`consultation-risk-badge mrp-history-risk-badge risk-${historyInsights[viewingHistoryRecord.id].riskLevel.toLowerCase()}`}>
                        {historyInsights[viewingHistoryRecord.id].riskLevel} Risk
                      </span>
                    )}
                  </div>
                ) : (
                  <>
                <div className="template-intro">
                  <b>{activeTemplate.label}</b>
                  <span>{activeTemplate.description}</span>
                </div>

                <div className="fields">

              {form.recordTemplate === "health-record" && (
                <>
              <label className="wide">
                <span>Chief Complaint<span className="required-mark"> *</span></span>

                <textarea
                  className={healthInvalid("chiefComplaint")}
                  value={
                    form.chiefComplaint
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      chiefComplaint:
                        e.target
                          .value,
                    })
                  }
                />
                {healthErrors.chiefComplaint && <small className="mr-field-error">{healthErrors.chiefComplaint}</small>}
              </label>

              <label className="wide">
                <span>Symptoms<span className="required-mark"> *</span></span>

                <textarea
                  className={healthInvalid("symptoms")}
                  value={
                    form.symptoms
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      symptoms:
                        e.target
                          .value,
                    })
                  }
                />
                {healthErrors.symptoms && <small className="mr-field-error">{healthErrors.symptoms}</small>}
              </label>

              <div className="wide vitals-row">
                <label>
                  <span>Weight (kg)<span className="required-mark"> *</span></span>

                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    placeholder="e.g. 12.5"
                    onKeyDown={blockNonNumericKeys}
                    className={healthInvalid("weight")}
                    value={
                      form.weight
                    }
                    onChange={(e) =>
                      setForm({
                        ...form,
                        weight: sanitizeDecimalInput(e.target.value, 3, 2),
                      })
                    }
                  />
                  {healthErrors.weight && <small className="mr-field-error">{healthErrors.weight}</small>}
                </label>

                <label>
                  <span>Temperature °C<span className="required-mark"> *</span></span>

                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    inputMode="decimal"
                    placeholder="e.g. 38.5"
                    onKeyDown={blockNonNumericKeys}
                    className={healthInvalid("temperature")}
                    value={
                      form.temperature
                    }
                    onChange={(e) =>
                      setForm({
                        ...form,
                        temperature: sanitizeDecimalInput(e.target.value, 2, 1),
                      })
                    }
                  />
                  {healthErrors.temperature && <small className="mr-field-error">{healthErrors.temperature}</small>}
                </label>
              </div>

              <label className="wide">
                <span>Diagnosis<span className="required-mark"> *</span></span>

                <textarea
                  className={healthInvalid("diagnosis")}
                  value={
                    form.diagnosis
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      diagnosis:
                        e.target
                          .value,
                    })
                  }
                />
                {healthErrors.diagnosis && <small className="mr-field-error">{healthErrors.diagnosis}</small>}
              </label>

              <label className="wide">
                <span>Treatment<span className="required-mark"> *</span></span>

                <textarea
                  className={healthInvalid("treatment")}
                  value={
                    form.treatment
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      treatment:
                        e.target
                          .value,
                    })
                  }
                />
                {healthErrors.treatment && <small className="mr-field-error">{healthErrors.treatment}</small>}
              </label>

              <label className="wide">
                <span>Treatment Plan<span className="required-mark"> *</span></span>

                <textarea
                  className={healthInvalid("treatmentPlan")}
                  value={
                    form.treatmentPlan
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      treatmentPlan:
                        e.target
                          .value,
                    })
                  }
                />
                {healthErrors.treatmentPlan && <small className="mr-field-error">{healthErrors.treatmentPlan}</small>}
              </label>

              <button
                type="button"
                className="wide checkbox-field"
                aria-expanded={form.medicationEnabled}
                onClick={() => {
                  const checked = !form.medicationEnabled;
                  setForm((current) => {
                    const rows = current.templateData?.medications || [];
                    return {
                      ...current,
                      medicationEnabled: checked,
                      ...(checked
                        ? {}
                        : { medication: "", dosage: "", frequency: "", duration: "" }),
                      templateData: {
                        ...(current.templateData || {}),
                        medications: checked
                          ? rows.length
                            ? rows
                            : [{ medication: "", dosage: "", frequency: "", duration: "" }]
                          : [],
                      },
                    };
                  });
                }}
              >
                Medication prescribed
                <ChevronDown size={16} className={`checkbox-field-chevron${form.medicationEnabled ? " open" : ""}`} />
              </button>

              {form.medicationEnabled && (
                <div className="wide record-section">
                  {(form.templateData?.medications || []).map((row, index) => (
                    <div className="vaccine-card med-line" key={index}>
                      {(form.templateData?.medications || []).length > 1 && (
                        <button
                          type="button"
                          className="remove-row"
                          aria-label="Remove medication"
                          onClick={() => removeMedicationLine(index)}
                        >
                          <X size={14} />
                        </button>
                      )}
                      <div className="med-line-grid">
                        <label className="med-line-field med-line-field-wide">
                          <span>Medication</span>
                          <div className="med-input-with-picker">
                            <input
                              placeholder="e.g. Amoxicillin"
                              value={row.medication}
                              onChange={(e) => updateMedicationLine(index, { medication: e.target.value })}
                            />
                            <button
                              type="button"
                              className="mrp-field-picker-btn"
                              title="Search inventory for medicine"
                              onClick={() => openFieldPicker("medication", index)}
                            >
                              <Search size={13} /> Search
                            </button>
                          </div>
                        </label>

                        <label className="med-line-field">
                          <span>Dosage</span>
                          {extractMedicationStrength(row.medication) ? (
                            <input
                              className="med-line-locked"
                              readOnly
                              tabIndex={-1}
                              value={row.dosage}
                              title="Set by the medicine's strength. Change the medication to change it."
                            />
                          ) : (
                            <input
                              list="dosage-presets"
                              placeholder="e.g. 500mg"
                              value={row.dosage}
                              onChange={(e) => updateMedicationLine(index, { dosage: e.target.value })}
                            />
                          )}
                        </label>

                        <label className="med-line-field">
                          <span>Frequency</span>
                          <input
                            list="frequency-presets"
                            placeholder="e.g. Daily"
                            value={row.frequency}
                            onChange={(e) => updateMedicationLine(index, { frequency: e.target.value })}
                          />
                        </label>

                        <label className="med-line-field">
                          <span>Duration</span>
                          <input
                            list="duration-presets"
                            placeholder="e.g. 3 days"
                            value={row.duration}
                            onChange={(e) => updateMedicationLine(index, { duration: e.target.value })}
                          />
                        </label>
                      </div>
                    </div>
                  ))}

                  <button type="button" className="add-row" onClick={addMedicationLine}>
                    <Plus size={14} /> Add Prescription
                  </button>

                  <datalist id="dosage-presets">
                    {DOSAGE_PRESETS.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                  <datalist id="frequency-presets">
                    {FREQUENCY_PRESETS.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                  <datalist id="duration-presets">
                    {DURATION_PRESETS.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </div>
              )}

              <button
                type="button"
                className="wide checkbox-field"
                aria-expanded={form.labEnabled}
                onClick={() => {
                  const checked = !form.labEnabled;
                  setForm((current) => ({
                    ...current,
                    labEnabled: checked,
                    ...(checked
                      ? {}
                      : { laboratoryRequest: "", laboratoryResult: "" }),
                  }));
                }}
              >
                Laboratory test requested
                <ChevronDown size={16} className={`checkbox-field-chevron${form.labEnabled ? " open" : ""}`} />
              </button>

              {form.labEnabled && (
                <>
              <div className="wide field-block">
                Laboratory Tests Requested

                {labTestOptions.length === 0 ? (
                  <p className="section-empty">
                    No "Test Kits" items found in Inventory yet. Add lab tests there first.
                  </p>
                ) : (
                  <div className="lab-test-checks">
                    {labTestOptions.map((item) => (
                      <label className="lab-test-check" key={item.id}>
                        <input
                          type="checkbox"
                          checked={laboratoryRequestNames.includes(item.item_name)}
                          disabled={!canEdit}
                          onChange={() => toggleLabTest(item)}
                        />
                        {item.item_name}
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <label className="wide">
                Laboratory Result

                <textarea
                  value={
                    form.laboratoryResult
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      laboratoryResult:
                        e.target
                          .value,
                    })
                  }
                />
              </label>
                </>
              )}

                </>
              )}

              {form.recordTemplate === "parasite-prevention" && (
              <div className={`wide record-section${healthErrors.parasiteEntries ? " mr-section-invalid" : ""}`}>
                <div className="section-head">
                  <h3>Parasite Prevention<span className="required-mark"> *</span></h3>
                  <button
                    type="button"
                    className="add-row"
                    onClick={() =>
                      addListItem(
                        "parasiteTreatments",
                        { date: "", treatment: "" }
                      )
                    }
                  >
                    <Plus size={14} /> Add Entry
                  </button>
                </div>

                {form.parasiteTreatments.length === 0 && (
                  <p className="section-empty">
                    No parasite prevention entries yet.
                  </p>
                )}
                {healthErrors.parasiteEntries && <small className="mr-field-error">{healthErrors.parasiteEntries}</small>}

                {form.parasiteTreatments.map((row, index) => (
                  <div className="row-grid two" key={index}>
                    <input
                      type="date"
                      className={healthInvalid(`parasite.${index}.date`)}
                      value={row.date}
                      onChange={(e) =>
                        updateListItem("parasiteTreatments", index, {
                          date: e.target.value,
                        })
                      }
                    />
                    <input
                      className={healthInvalid(`parasite.${index}.treatment`)}
                      value={row.treatment}
                      placeholder="Treatment"
                      onChange={(e) =>
                        updateListItem("parasiteTreatments", index, {
                          treatment: e.target.value,
                        })
                      }
                    />
                    <button
                      type="button"
                      className="remove-row"
                      aria-label="Remove entry"
                      onClick={() =>
                        removeListItem("parasiteTreatments", index)
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {Object.keys(healthErrors).some((key) => key.startsWith("parasite.")) && (
                  <small className="mr-field-error">Fill in the date and treatment for every entry, or remove the empty ones.</small>
                )}
              </div>
              )}

              {form.recordTemplate === "heartworm" && (
              <div className={`wide record-section${healthErrors.heartwormEntries ? " mr-section-invalid" : ""}`}>
                <div className="section-head">
                  <h3>Heartworm Tests and Prevention<span className="required-mark"> *</span></h3>
                  <button
                    type="button"
                    className="add-row"
                    onClick={() =>
                      addListItem("heartwormTests", {
                        date: "",
                        result: "Negative",
                      })
                    }
                  >
                    <Plus size={14} /> Add Test
                  </button>
                </div>

                {form.heartwormTests.length === 0 && (
                  <p className="section-empty">
                    No heartworm test results yet.
                  </p>
                )}
                {healthErrors.heartwormEntries && <small className="mr-field-error">{healthErrors.heartwormEntries}</small>}

                {form.heartwormTests.map((row, index) => (
                  <div className="row-grid two" key={index}>
                    <input
                      type="date"
                      className={healthInvalid(`heartworm.${index}.date`)}
                      value={row.date}
                      onChange={(e) =>
                        updateListItem("heartwormTests", index, {
                          date: e.target.value,
                        })
                      }
                    />
                    <select
                      className={healthInvalid(`heartworm.${index}.result`)}
                      value={row.result}
                      onChange={(e) =>
                        updateListItem("heartwormTests", index, {
                          result: e.target.value,
                        })
                      }
                    >
                      <option>Negative</option>
                      <option>Positive</option>
                    </select>
                    <button
                      type="button"
                      className="remove-row"
                      aria-label="Remove test"
                      onClick={() =>
                        removeListItem("heartwormTests", index)
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {Object.keys(healthErrors).some((key) => key.startsWith("heartworm.")) && (
                  <small className="mr-field-error">Fill in the date and result for every test, or remove the empty ones.</small>
                )}
              </div>
              )}

              {form.recordTemplate === "vaccination" && (
              <div className={`wide record-section${healthErrors.vaccinationEntries ? " mr-section-invalid" : ""}`}>
                <div className="section-head">
                  <h3>Vaccination Record<span className="required-mark"> *</span></h3>
                  <button
                    type="button"
                    className="add-row"
                    onClick={() =>
                      addListItem(
                        "vaccinationRecords",
                        { ...BLANK_VACCINATION_ROW }
                      )
                    }
                  >
                    <Plus size={14} /> Add Vaccination
                  </button>
                </div>

                {form.vaccinationRecords.length === 0 && (
                  <p className="section-empty">
                    No vaccinations recorded yet.
                  </p>
                )}
                {healthErrors.vaccinationEntries && <small className="mr-field-error">{healthErrors.vaccinationEntries}</small>}

                {form.vaccinationRecords.map((row, index) => (
                  <div className="vaccine-card" key={index}>
                    <button
                      type="button"
                      className="remove-row"
                      aria-label="Remove vaccination"
                      onClick={() =>
                        removeListItem("vaccinationRecords", index)
                      }
                    >
                      <X size={14} />
                    </button>

                    <div className="row-grid three">
                      <label className="mini">
                        <span>Date<span className="required-mark"> *</span></span>
                        <input
                          type="date"
                          className={healthInvalid(`vaccination.${index}.date`)}
                          value={row.date}
                          onChange={(e) =>
                            updateListItem(
                              "vaccinationRecords",
                              index,
                              { date: e.target.value }
                            )
                          }
                        />
                      </label>
                      <label className="mini">
                        <span>Age<span className="required-mark"> *</span></span>
                        <input
                          className={healthInvalid(`vaccination.${index}.age`)}
                          value={row.age}
                          onChange={(e) =>
                            updateListItem(
                              "vaccinationRecords",
                              index,
                              { age: e.target.value }
                            )
                          }
                        />
                      </label>
                      <label className="mini">
                        <span>Weight<span className="required-mark"> *</span></span>
                        <input
                          className={healthInvalid(`vaccination.${index}.weight`)}
                          inputMode="decimal"
                          value={row.weight}
                          placeholder="kg"
                          onChange={(e) =>
                            updateListItem(
                              "vaccinationRecords",
                              index,
                              { weight: sanitizeDecimalInput(e.target.value, 3, 2) }
                            )
                          }
                        />
                      </label>
                    </div>

                    {["date", "age", "weight"].some((key) => healthErrors[`vaccination.${index}.${key}`]) && (
                      <small className="mr-field-error">
                        {["date", "age", "weight"].map((key) => healthErrors[`vaccination.${index}.${key}`]).filter(Boolean).join(" ")}
                      </small>
                    )}

                    <div className={`vaccine-checks${healthErrors[`vaccination.${index}.vaccines`] ? " mr-section-invalid" : ""}`}>
                      {VACCINE_KEYS.map(([key, label]) => (
                        <label className="vaccine-check" key={key}>
                          <input
                            type="checkbox"
                            checked={!!row[key]}
                            onChange={(e) =>
                              updateListItem(
                                "vaccinationRecords",
                                index,
                                { [key]: e.target.checked }
                              )
                            }
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                    {healthErrors[`vaccination.${index}.vaccines`] && (
                      <small className="mr-field-error">{healthErrors[`vaccination.${index}.vaccines`]}</small>
                    )}

                    <div className="row-grid two">
                      <input
                        value={row.others}
                        placeholder="Others"
                        onChange={(e) =>
                          updateListItem(
                            "vaccinationRecords",
                            index,
                            { others: e.target.value }
                          )
                        }
                      />
                      <input
                        value={row.administeredBy}
                        placeholder="Veterinarian's Signature"
                        onChange={(e) =>
                          updateListItem(
                            "vaccinationRecords",
                            index,
                            { administeredBy: e.target.value }
                          )
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
              )}

              {form.recordTemplate === "pet-profile" && (
                <>
                  <div className="wide record-section pet-profile-summary">
                    <h3>Pet Details</h3>
                    <dl>
                      <div><dt>Name of Pet</dt><dd>{selectedPet?.pet_name || "—"}</dd></div>
                      <div><dt>Date of Birth</dt><dd>{selectedPet?.date_of_birth || "—"}</dd></div>
                      <div><dt>Breed</dt><dd>{selectedPet?.breed || "—"}</dd></div>
                      <div><dt>Sex</dt><dd>{selectedPet?.sex || "—"}</dd></div>
                      <div><dt>Markings</dt><dd>{selectedPet?.color || "—"}</dd></div>
                      <div><dt>Microchip No.</dt><dd>{selectedPet?.microchip_number || "—"}</dd></div>
                      <div><dt>Guardian</dt><dd>{selectedPet?.owner?.full_name || "—"}</dd></div>
                      <div><dt>Phone No.</dt><dd>{selectedPet?.owner?.phone || "—"}</dd></div>
                    </dl>
                  </div>

                  <label>
                    Patient No.

                    <input
                      value={form.templateData?.patientNumber || ""}
                      onChange={(e) =>
                        updateTemplateData({ patientNumber: e.target.value })
                      }
                    />
                  </label>

                  <label>
                    Profile / Record No.

                    <input
                      value={form.templateData?.recordNumber || ""}
                      onChange={(e) =>
                        updateTemplateData({ recordNumber: e.target.value })
                      }
                    />
                  </label>
                </>
              )}

              {form.recordTemplate === "dental" && (
                <>
                  <label>
                    <span>Gingiva<span className="required-mark"> *</span></span>

                    <input
                      className={healthInvalid("dentalGingiva")}
                      value={form.templateData?.gingiva || ""}
                      onChange={(e) => updateTemplateData({ gingiva: e.target.value })}
                    />
                    {healthErrors.dentalGingiva && <small className="mr-field-error">{healthErrors.dentalGingiva}</small>}
                  </label>

                  <label>
                    <span>Occlusion<span className="required-mark"> *</span></span>

                    <input
                      className={healthInvalid("dentalOcclusion")}
                      value={form.templateData?.occlusion || ""}
                      onChange={(e) => updateTemplateData({ occlusion: e.target.value })}
                    />
                    {healthErrors.dentalOcclusion && <small className="mr-field-error">{healthErrors.dentalOcclusion}</small>}
                  </label>

                  <label>
                    Salivation

                    <input
                      value={form.templateData?.salivation || ""}
                      onChange={(e) => updateTemplateData({ salivation: e.target.value })}
                    />
                  </label>

                  <label>
                    Halitosis

                    <input
                      value={form.templateData?.halitosis || ""}
                      onChange={(e) => updateTemplateData({ halitosis: e.target.value })}
                    />
                  </label>

                  <label className="wide">
                    <span>Dental Chart and Findings<span className="required-mark"> *</span></span>

                    <textarea
                      className={healthInvalid("dentalChart")}
                      value={form.templateData?.dentalChart || ""}
                      placeholder="Record missing, displaced, injured, or decayed teeth and other observations."
                      onChange={(e) => updateTemplateData({ dentalChart: e.target.value })}
                    />
                    {healthErrors.dentalChart && <small className="mr-field-error">{healthErrors.dentalChart}</small>}
                  </label>

                  <label className="wide">
                    Periodontal Disease / Other Comment

                    <textarea
                      value={form.templateData?.periodontalNotes || ""}
                      onChange={(e) => updateTemplateData({ periodontalNotes: e.target.value })}
                    />
                  </label>

                  <label className="wide">
                    <span>Dental Treatment<span className="required-mark"> *</span></span>

                    <textarea
                      className={healthInvalid("dentalTreatment")}
                      value={form.treatment}
                      placeholder="Treatment performed, or write None needed."
                      onChange={(e) =>
                        setForm({ ...form, treatment: e.target.value })
                      }
                    />
                    {healthErrors.dentalTreatment && <small className="mr-field-error">{healthErrors.dentalTreatment}</small>}
                  </label>
                </>
              )}

              <button
                type="button"
                className="wide checkbox-field"
                aria-expanded={form.followUpEnabled}
                onClick={() => {
                  const checked = !form.followUpEnabled;
                  setForm((current) => ({
                    ...current,
                    followUpEnabled: checked,
                    ...(checked ? {} : { followUpDate: "" }),
                  }));
                }}
              >
                Follow-up needed
                <ChevronDown size={16} className={`checkbox-field-chevron${form.followUpEnabled ? " open" : ""}`} />
              </button>

              {form.followUpEnabled && (
              <label>
                <span>Follow-up Date<span className="required-mark"> *</span></span>

                <input
                  type="date"
                  className={healthInvalid("followUpDate")}
                  value={
                    form.followUpDate
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      followUpDate:
                        e.target
                          .value,
                    })
                  }
                />
                {healthErrors.followUpDate && <small className="mr-field-error">{healthErrors.followUpDate}</small>}
              </label>
              )}

              <label className="wide">
                Veterinarian Notes

                <textarea
                  value={
                    form.veterinarianNotes
                  }
                  onChange={(e) =>
                    setForm({
                      ...form,
                      veterinarianNotes:
                        e.target
                          .value,
                    })
                  }
                />
              </label>

              <div className="wide field-block">
                Attachment

                <div className="attachment-box">
                  <label className="attachment-trigger">
                    <Upload size={16} />

                    <span>
                      {saving
                        ? "Uploading…"
                        : form.attachmentUrl
                          ? "Replace File"
                          : "Choose File"}
                    </span>

                    <input
                      type="file"
                      disabled={saving}
                      onChange={
                        fileChange
                      }
                    />
                  </label>

                  {form.attachmentUrl ? (
                    <a
                      className="attachment-view"
                      href={
                        form.attachmentUrl
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      <FileDown size={14} />
                      View uploaded file
                    </a>
                  ) : (
                    <span className="attachment-empty">
                      No file attached yet.
                    </span>
                  )}
                </div>
              </div>

              <RecordPhotoEditor
                photos={form.templateData?.photos || []}
                onChange={(photos) => updateTemplateData({ photos })}
                petId={form.petId}
                profile={profile}
                disabled={saving}
                canCompare={photoCompareCount >= 2}
                onCompare={() => setPhotoCompareOpen(true)}
              />

              <label className="wide">
                Test / Medicine / Vaccine Given
                <span className="field-hint">
                  Required — used by the POS to compute the payment total.
                </span>

                <div className="inventory-picker">
                  <div className="inventory-category-tabs" role="tablist" aria-label="Filter by item type">
                    <div
                      className="inventory-category-tabs-slider"
                      style={{
                        width: `${100 / INVENTORY_CATEGORY_TABS.length}%`,
                        left: `${(INVENTORY_CATEGORY_TABS.indexOf(inventoryCategoryTab) * 100) / INVENTORY_CATEGORY_TABS.length}%`,
                      }}
                    />
                    {INVENTORY_CATEGORY_TABS.map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        role="tab"
                        aria-selected={inventoryCategoryTab === tab}
                        className={`inventory-category-tab${inventoryCategoryTab === tab ? " active" : ""}`}
                        disabled={!canEdit}
                        onClick={() => setInventoryCategoryTab(tab)}
                      >
                        {tab}
                      </button>
                    ))}
                  </div>

                  <div className="inventory-picker-search">
                    <Search size={15} />

                    <input
                      type="text"
                      placeholder="Search inventory by name or category…"
                      value={inventorySearch}
                      disabled={!canEdit}
                      onChange={(e) =>
                        setInventorySearch(e.target.value)
                      }
                    />
                  </div>

                  <div className="inventory-picker-list">
                    <button
                      type="button"
                      className="inventory-picker-na"
                      disabled={!canEdit}
                      onClick={() => pickInventoryItem("NA")}
                    >
                      N/A — nothing given
                    </button>

                    {filteredInventoryOptions.length === 0 ? (
                      <div className="inventory-picker-empty">
                        No matching inventory items.
                      </div>
                    ) : (
                      filteredInventoryOptions.map((option) => (
                        <button
                          type="button"
                          key={option.id}
                          className="inventory-picker-item"
                          disabled={!canEdit}
                          onClick={() =>
                            pickInventoryItem(option.id)
                          }
                        >
                          <span className="inventory-picker-item-name">
                            {option.item_name}
                          </span>

                          <span className="inventory-picker-item-meta">
                            {option.category} · ₱
                            {Number(
                              option.unit_price || 0
                            ).toFixed(2)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>

                {(form.templateData?.inventoryItems || []).length > 0 && (
                  <div className="chosen-items">
                    {form.templateData.inventoryItems.map((entry) => {
                      const qty = Math.max(1, Number(entry.quantity ?? 1) || 1);
                      const lineTotal = Number(entry.unit_price || 0) * qty;
                      return (
                        <div className="chosen-item-box" key={entry.id}>
                          <div className="chosen-item-box-main">
                            <span className="chosen-item-box-name">{entry.item_name}</span>
                            {!entry.isNA && (
                              <span className="chosen-item-box-price">
                                ₱{Number(entry.unit_price || 0).toFixed(2)} each
                                {qty > 1 && <> · <b>₱{lineTotal.toFixed(2)} total</b></>}
                              </span>
                            )}
                          </div>
                          <div className="chosen-item-box-actions">
                            {!entry.isNA && (canEdit ? (
                              <label className="chosen-item-qty">
                                <span>Qty</span>
                                <QuantityInput
                                  value={entry.quantity ?? 1}
                                  onClick={(event) => event.stopPropagation()}
                                  onCommit={(quantity) => updateInventoryItemQuantity(entry.id, quantity)}
                                  aria-label={`Quantity for ${entry.item_name}`}
                                />
                              </label>
                            ) : (
                              <span className="chosen-item-box-qty-static">× {entry.quantity ?? 1}</span>
                            ))}
                            {canEdit && (
                              <button
                                type="button"
                                aria-label={`Remove ${entry.item_name}`}
                                onClick={() => removeInventoryItem(entry.id)}
                              >
                                <X size={13} />
                              </button>
                            )}
                          </div>

                          {!entry.isNA && classifyPickerCategory(entry.category) === "Medicine" && (
                            <label className="chosen-item-sig">
                              <span>Sig (directions for use)<span className="required-mark"> *</span></span>
                              <input
                                type="text"
                                value={entry.sig || ""}
                                required
                                disabled={!canEdit}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) => updateInventoryItemSig(entry.id, event.target.value)}
                                placeholder="e.g., Give 1 tablet by mouth every 12 hours for 7 days"
                                aria-label={`Sig for ${entry.item_name}`}
                              />
                            </label>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </label>
                </div>
                  </>
                )}
              </section>

              <aside className="mrp-history">
                <span className="mrp-history-title">History</span>

                {historyRecords.length === 0 ? (
                  <p className="mrp-history-empty">
                    No past visits recorded for this pet yet.
                  </p>
                ) : (
                  historyRecords.map((record) => {
                    const expanded = viewingHistoryId === record.id;
                    const template = getMedicalRecordTemplate(record.record_template);

                    return (
                      <button
                        type="button"
                        id={`mrp-history-card-${record.id}`}
                        className={`mrp-history-card${expanded ? " selected" : ""}`}
                        aria-pressed={expanded}
                        key={record.id}
                        onClick={() => setViewingHistoryId(expanded ? null : record.id)}
                      >
                        <div className="mrp-history-card-top">
                          <span className="mrp-history-date">
                            {formatHistoryDate(record.consultation_date)}
                            {record.created_at ? ` · ${formatClockTime(record.created_at)}` : ""}
                          </span>
                          <span className="mrp-history-label">{template.label}</span>
                        </div>
                        <span className="mrp-history-title-text">{record.diagnosis || record.chief_complaint || "General consultation"}</span>
                        <span className="mrp-history-vet">
                          {formatVetName(record.veterinarian)}
                          {record.original_veterinarian_id && record.original_veterinarian_id !== record.veterinarian_id && (
                            <span className="mrp-reassigned-badge">Reassigned</span>
                          )}
                        </span>
                      </button>
                    );
                  })
                )}
              </aside>
            </div>

            {!viewingHistoryRecord && (
              <div className="mrp-actions">
                {queueContext ? (
                  <>
                    {!pendingQueueCompletion && (
                      <button
                        type="button"
                        className="save-draft"
                        disabled={saving}
                        onClick={saveAsDraft}
                      >
                        Save as Draft
                      </button>
                    )}

                    <button
                      type="button"
                      className="ai-insight"
                      disabled={saving}
                      onClick={openCurrentInsight}
                    >
                      <BrainCircuit size={16} /> AI Insight
                    </button>

                    <button
                      type="submit"
                      className="save"
                      disabled={saving}
                      formNoValidate={
                        Boolean(pendingQueueCompletion)
                      }
                    >
                      {saving
                        ? "Saving..."
                        : pendingQueueCompletion
                          ? "Retry Complete"
                          : "Complete"}
                    </button>
                  </>
                ) : (
                  <button
                    className="save"
                    disabled={saving}
                  >
                    {saving
                      ? "Saving..."
                      : "Save Medical Record"}
                  </button>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      <ConfirmDialog
        open={showCompleteConfirm}
        title={hasMoreQueuePets ? `Complete ${getQueuePetName(form.petId)}'s Record?` : "Complete Consultation?"}
        description={
          hasMoreQueuePets
            ? `${getQueuePetName(form.petId)}'s medical record will be saved, then you'll continue to ${getQueuePetName(queueContext.petIds[queueContext.currentIndex + 1])}'s record. The visit is sent to Staff POS for billing after the last pet.`
            : "This medical record will be finalized and sent to Staff POS for billing."
        }
        confirmLabel="Complete"
        cancelLabel="Cancel"
        tone="primary"
        busy={saving}
        onConfirm={confirmComplete}
        onCancel={() => setShowCompleteConfirm(false)}
      />

      <ConfirmDialog
        open={!!pendingTemplateSwitch}
        title="Switch Template?"
        description={
          pendingTemplateSwitch
            ? `Are you sure you want to continue to ${pendingTemplateSwitch.label}? Your progress on this template will be saved automatically.`
            : ""
        }
        confirmLabel="Yes, Continue"
        cancelLabel="Cancel"
        tone="primary"
        busy={saving}
        onConfirm={confirmTemplateSwitch}
        onCancel={() => setPendingTemplateSwitch(null)}
      />

      {showOwnerProfile && selectedPet?.owner && (
        <div className="mrp-profile-modal-backdrop" onClick={() => setShowOwnerProfile(false)}>
          <div className="mrp-profile-modal" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="mrp-profile-modal-close" aria-label="Close" onClick={() => setShowOwnerProfile(false)}><X size={18} /></button>
            <div className="mrp-profile-modal-head">
              {selectedPet.owner.avatar_url ? (
                <img className="mrp-profile-avatar" src={selectedPet.owner.avatar_url} alt={selectedPet.owner.full_name || "Pet owner"} />
              ) : (
                <UserCircle size={40} className="mrp-profile-avatar-fallback" />
              )}
              <div>
                <p className="mrp-profile-eyebrow">Pet Owner Profile</p>
                <h3>{selectedPet.owner.full_name || "—"}</h3>
              </div>
            </div>
            <dl className="mrp-profile-fields">
              <div><dt>Phone</dt><dd>{selectedPet.owner.phone || "—"}</dd></div>
              <div><dt>Email</dt><dd>{selectedPet.owner.email || "—"}</dd></div>
              <div className="mrp-profile-field-wide"><dt>Address</dt><dd>{selectedPet.owner.address || "—"}</dd></div>
            </dl>
          </div>
        </div>
      )}

      {showPetProfile && selectedPet && (
        <div className="mrp-profile-modal-backdrop" onClick={() => setShowPetProfile(false)}>
          <div className="mrp-profile-modal" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="mrp-profile-modal-close" aria-label="Close" onClick={() => setShowPetProfile(false)}><X size={18} /></button>
            <div className="mrp-profile-modal-head">
              {selectedPet.photo_url ? (
                <img className="mrp-profile-avatar" src={selectedPet.photo_url} alt={selectedPet.pet_name || "Pet"} />
              ) : (
                <PawPrint size={36} className="mrp-profile-avatar-fallback" />
              )}
              <div>
                <p className="mrp-profile-eyebrow">Pet Profile</p>
                <h3>{selectedPet.pet_name || "—"}</h3>
              </div>
            </div>
            <dl className="mrp-profile-fields">
              <div><dt>Species</dt><dd>{selectedPet.species || "—"}</dd></div>
              <div><dt>Breed</dt><dd>{selectedPet.breed || "—"}</dd></div>
              <div><dt>Sex</dt><dd>{selectedPet.sex || "—"}</dd></div>
              <div><dt>Date of Birth</dt><dd>{selectedPet.date_of_birth ? formatDateLong(selectedPet.date_of_birth) : "—"}</dd></div>
              <div><dt>Age</dt><dd>{formatPetAge(selectedPet.date_of_birth) || "—"}</dd></div>
              <div><dt>Weight</dt><dd>{selectedPet.weight ? `${selectedPet.weight} kg` : "—"}</dd></div>
              <div><dt>Color / Markings</dt><dd>{selectedPet.color || "—"}</dd></div>
              <div><dt>Microchip No.</dt><dd>{selectedPet.microchip_number || "—"}</dd></div>
              {selectedPet.allergies && <div className="mrp-profile-field-wide"><dt>Allergies</dt><dd>{selectedPet.allergies}</dd></div>}
              {selectedPet.existing_conditions && <div className="mrp-profile-field-wide"><dt>Existing Conditions</dt><dd>{selectedPet.existing_conditions}</dd></div>}
              {selectedPet.notes && <div className="mrp-profile-field-wide"><dt>Notes</dt><dd>{selectedPet.notes}</dd></div>}
            </dl>
          </div>
        </div>
      )}

      {openHistoryInsightId && (() => {
        const insightRecord = historyRecords.find((record) => record.id === openHistoryInsightId);
        if (!insightRecord) return null;
        const insightTemplate = getMedicalRecordTemplate(insightRecord.record_template);
        return (
          <div className="mrp-profile-modal-backdrop" onClick={() => setOpenHistoryInsightId(null)}>
            <div className="mrp-profile-modal mrp-insight-modal" onClick={(event) => event.stopPropagation()}>
              <button type="button" className="mrp-profile-modal-close" aria-label="Close" onClick={() => setOpenHistoryInsightId(null)}><X size={18} /></button>
              <div className="mrp-profile-modal-head">
                <BrainCircuit size={30} className="mrp-profile-avatar-fallback" />
                <div>
                  <p className="mrp-profile-eyebrow">AI Health Insight — {insightTemplate.label}</p>
                  <h3>{formatHistoryDate(insightRecord.consultation_date)}</h3>
                </div>
              </div>
              <ConsultationHealthInsight
                isFinalized={insightRecord.record_status === "Finalized"}
                insightText={historyInsights[insightRecord.id]?.text}
                loading={historyInsights[insightRecord.id]?.loading}
                error={historyInsights[insightRecord.id]?.error}
                onRetry={() => loadHistoryInsight(insightRecord)}
              />
            </div>
          </div>
        );
      })()}

      {showCurrentInsight && (
        <div className="mrp-profile-modal-backdrop" onClick={() => setShowCurrentInsight(false)}>
          <div className="mrp-profile-modal mrp-insight-modal" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="mrp-profile-modal-close" aria-label="Close" onClick={() => setShowCurrentInsight(false)}><X size={18} /></button>
            <div className="mrp-profile-modal-head">
              <BrainCircuit size={30} className="mrp-profile-avatar-fallback" />
              <div>
                <p className="mrp-profile-eyebrow">AI Health Insight — {activeTemplate.label}</p>
                <h3>Based on what's entered so far</h3>
              </div>
            </div>
            <ConsultationHealthInsight
              isFinalized
              insightText={currentInsight?.text}
              loading={currentInsight?.loading}
              error={currentInsight?.error}
              onRetry={openCurrentInsight}
            />
          </div>
        </div>
      )}

      {fieldPicker && (
        <div className="mrp-profile-modal-backdrop" onClick={() => setFieldPicker(null)}>
          <div className="mrp-profile-modal mrp-field-picker-modal" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="mrp-profile-modal-close" aria-label="Close" onClick={() => setFieldPicker(null)}><X size={18} /></button>
            <div className="mrp-profile-modal-head">
              <Search size={26} className="mrp-profile-avatar-fallback" />
              <div>
                <p className="mrp-profile-eyebrow">Search Inventory</p>
                <h3>Medicine</h3>
              </div>
            </div>

            <div className="inventory-picker">
              <div className="inventory-category-tabs" role="tablist" aria-label="Filter by item type">
                <div
                  className="inventory-category-tabs-slider"
                  style={{
                    width: `${100 / fieldPickerTabs.length}%`,
                    left: `${(fieldPickerTabs.indexOf(fieldPickerCategoryTab) * 100) / fieldPickerTabs.length}%`,
                  }}
                />
                {fieldPickerTabs.map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={fieldPickerCategoryTab === tab}
                    className={`inventory-category-tab${fieldPickerCategoryTab === tab ? " active" : ""}`}
                    onClick={() => setFieldPickerCategoryTab(tab)}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              <div className="inventory-picker-search">
                <Search size={15} />
                <input
                  type="text"
                  autoFocus
                  placeholder="Search inventory by name or category…"
                  value={fieldPickerSearch}
                  onChange={(e) => setFieldPickerSearch(e.target.value)}
                />
              </div>

              <div className="inventory-picker-list">
                {fieldPickerOptions.length === 0 ? (
                  <div className="inventory-picker-empty">
                    No matching items found in inventory.
                  </div>
                ) : (
                  fieldPickerOptions.map((option) => (
                    <button
                      type="button"
                      key={option.id}
                      className="inventory-picker-item"
                      onClick={() => pickFieldInventoryItem(option)}
                    >
                      <span className="inventory-picker-item-name">{option.item_name}</span>
                      <span className="inventory-picker-item-meta">
                        {option.category} · ₱{Number(option.unit_price || 0).toFixed(2)}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>

            <p className="mrp-field-picker-hint">
              Picking an item fills the field above and adds it to the billing list below so it's charged and deducted from stock.
              Not in inventory? Close this and type it directly in the field instead.
            </p>
          </div>
        </div>
      )}

      <PrintPreviewModal
        open={!!printPreview.preview}
        title={printPreview.preview?.title}
        src={printPreview.preview?.src}
        html={printPreview.preview?.html}
        onDownload={printPreview.preview?.onDownload}
        showPrint={printPreview.preview?.showPrint}
        onClose={printPreview.close}
      />

      <style>{`
        .mr {
          width: 100%;
          color: #20313b;
        }

        .mr .alert {
          padding: 12px 14px;
          border-radius: 10px;
          margin-bottom: 12px;
        }

        .mr .err {
          background: #fff0f0;
          color: #b33;
        }

        .mr .ok {
          background: #eaf8ef;
          color: #27734b;
        }

        .mrp {
          width: 100%;
        }

        .mrp-top-row {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 12px;
          margin-bottom: 18px;
        }

        .mrp-eyebrow {
          margin: 0 0 2px;
          color: #6f8792;
          font-weight: 700;
          font-size: 12px;
          text-transform: uppercase;
          letter-spacing: .04em;
        }

        .mrp-header h1 {
          margin: 0;
          color: #17445a;
          font-size: 26px;
        }

        .mrp-back {
          display: grid;
          place-items: center;
          flex-shrink: 0;
          width: 36px;
          height: 36px;
          border: 1px solid #cfe2ea;
          background: #fff;
          color: #21697f;
          border-radius: 50%;
          cursor: pointer;
        }

        .mrp-back:hover {
          background: #eaf6fb;
        }

        .mrp-grid {
          display: grid;
          grid-template-columns: 220px minmax(0, 1fr) 300px;
          gap: 20px;
          align-items: start;
        }

        .mrp-rail {
          display: flex;
          flex-direction: column;
          gap: 8px;
          position: sticky;
          top: 20px;
        }

        .mrp-rail-title,
        .mrp-history-title {
          font-weight: 800;
          font-size: 12px;
          text-transform: uppercase;
          letter-spacing: .05em;
          color: #6f8792;
          padding: 0 2px 4px;
        }

        .mrp-rail-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }

        .mrp-rail-head .mrp-rail-title {
          padding: 0;
        }

        .mrp-drafts-toggle {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          border: 1px solid #e7d6a8;
          background: #fff8e8;
          color: #9a7000;
          border-radius: 999px;
          padding: 5px 10px;
          font-weight: 700;
          font-size: 11px;
          cursor: pointer;
        }

        .mrp-drafts-count {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 16px;
          height: 16px;
          padding: 0 4px;
          border-radius: 999px;
          background: #9a7000;
          color: #fff;
          font-size: 10px;
        }

        .mrp-drafts-panel {
          display: flex;
          flex-direction: column;
          gap: 6px;
          margin-bottom: 4px;
          padding: 10px;
          border: 1px dashed #e7d6a8;
          border-radius: 12px;
          background: #fffdf6;
        }

        .mrp-drafts-empty {
          margin: 0;
          color: #8a8060;
          font-size: 12px;
        }

        .mrp-drafts-item {
          border: 1px solid #f0e2ba;
          background: #fff;
          border-radius: 9px;
          padding: 9px 11px;
          text-align: left;
          font-weight: 700;
          font-size: 12.5px;
          color: #9a7000;
          cursor: pointer;
        }

        .mrp-drafts-item:hover {
          background: #fff6e0;
        }

        .mrp-drafts-item:disabled {
          opacity: .6;
          cursor: not-allowed;
        }

        .mrp-rail-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          border: 1px solid #dcecf2;
          background: #fff;
          border-radius: 12px;
          padding: 13px 14px;
          font-weight: 700;
          font-size: 13px;
          color: #48717f;
          text-align: left;
          cursor: pointer;
        }

        .mrp-rail-item:hover {
          background: #f4fbfe;
        }

        .mrp-rail-item.saved {
          color: #267da3;
          border-color: #bfe3f0;
        }

        .mrp-rail-item.active {
          border-color: #4da8da;
          background: #eaf6fb;
          color: #17445a;
          box-shadow: 0 0 0 1px #4da8da;
        }

        .mrp-rail-item.active svg {
          color: #267da3;
        }

        .mrp-rail-item:disabled {
          opacity: .6;
          cursor: not-allowed;
        }

        .mr-panel {
          background: #fff;
          border-radius: 16px;
          box-shadow: 0 8px 24px rgba(47,117,150,.09);
          padding: 22px;
          min-width: 0;
        }

        .mrp-history {
          display: flex;
          flex-direction: column;
          gap: 10px;
          position: sticky;
          top: 20px;
          max-height: calc(100vh - 150px);
          overflow-y: auto;
        }

        .mrp-history-empty {
          margin: 0;
          padding: 14px;
          border: 1px dashed #d7e6ec;
          border-radius: 12px;
          color: #7c8c94;
          font-size: 12.5px;
        }

        .mrp-history-card {
          display: flex;
          flex-direction: column;
          gap: 2px;
          width: 100%;
          border: 1px solid #e1eef3;
          border-radius: 12px;
          background: #fff;
          padding: 12px 13px;
          text-align: left;
          cursor: pointer;
          font: inherit;
        }

        .mrp-history-card:hover {
          background: #f7fbfd;
        }

        .mrp-history-card.selected {
          border-color: #257fa9;
          background: #f2fafd;
          box-shadow: 0 0 0 1px #257fa9 inset;
        }

        .mrp-history-card-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }

        .mrp-history-date {
          color: #6f8792;
          font-weight: 700;
          font-size: 11px;
          text-transform: uppercase;
          letter-spacing: .03em;
        }

        .mrp-history-label {
          flex-shrink: 0;
          padding: 2px 8px;
          border-radius: 20px;
          background: #eaf6fb;
          color: #267da3;
          font-weight: 700;
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: .02em;
        }

        /* Diagnosis text can run long (free-typed by the vet) -- clamped to
           2 lines so one wordy record doesn't blow up the card's height and
           throw off the rhythm of the whole list; the full text is always
           there in the read-only view once opened. */
        .mrp-history-title-text {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
          color: #20313b;
          font-weight: 700;
          font-size: 13px;
          line-height: 1.4;
        }

        .mrp-history-vet {
          color: #7c8c94;
          font-size: 12px;
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .mrp-reassigned-badge {
          display: inline-flex;
          align-items: center;
          padding: 2px 7px;
          border-radius: 999px;
          background: #fdf1ef;
          color: #c0392b;
          font-weight: 800;
          font-size: 10px;
          text-transform: uppercase;
          letter-spacing: .02em;
        }

        .mrp-reassignment-note {
          margin: -6px 0 4px;
          padding: 10px 13px;
          border-radius: 10px;
          border: 1px solid #f0c4bd;
          background: #fdf1ef;
          color: #a1352a;
          font-size: 12.5px;
          font-weight: 600;
          line-height: 1.5;
        }

        .mrp-history-view {
          display: grid;
          gap: 14px;
        }

        .mrp-history-view-head {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 14px;
          flex-wrap: wrap;
        }

        .mrp-history-view-head h2 {
          margin: 2px 0 4px;
          color: #17445a;
          font-size: 20px;
        }

        .mrp-history-view-meta {
          color: #6f8792;
          font-size: 13px;
          font-weight: 600;
        }

        .mrp-history-view-close {
          display: grid;
          place-items: center;
          flex-shrink: 0;
          width: 32px;
          height: 32px;
          border: 1px solid #cfe2ea;
          background: #fff;
          border-radius: 50%;
          color: #17445a;
          cursor: pointer;
        }

        .mrp-history-view-close:hover {
          background: #eaf6fb;
        }

        .mrp-history-hint {
          margin: 0;
          color: #8496a0;
          font-size: 12px;
        }

        .mrp-history-readonly-note {
          margin: 0;
          padding: 6px 9px;
          border-radius: 8px;
          background: #f3f9fb;
          color: #48717f;
          font-size: 11.5px;
          font-weight: 600;
        }

        /* One reading column instead of a 2-col grid -- clinical notes
           run long and uneven, so pairing them side by side just produced
           ragged, hard-to-scan rows. Each section groups related fields
           under a small heading instead. */
        .mrp-history-section {
          display: grid;
          gap: 12px;
        }

        .mrp-history-section + .mrp-history-section {
          padding-top: 12px;
          border-top: 1px solid #eaf2f6;
        }

        .mrp-history-section h4 {
          margin: 0;
          color: #257fa9;
          font-size: 11.5px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: .04em;
        }

        .mrp-history-field span {
          display: block;
          color: #6f8792;
          font-size: 10.5px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: .03em;
          margin-bottom: 3px;
        }

        .mrp-history-field p {
          margin: 0;
          color: #294653;
          font-size: 13px;
          line-height: 1.55;
          white-space: pre-wrap;
        }

        .mrp-history-items-list {
          margin: 0;
          padding-left: 16px;
          color: #294653;
          font-size: 13px;
          line-height: 1.55;
        }

        .mrp-history-followup {
          margin: 0;
          padding: 8px 12px;
          border-left: 3px solid #318fbe;
          border-radius: 0 8px 8px 0;
          background: #eaf6fb;
          color: #17445a;
          font-weight: 700;
          font-size: 12.5px;
        }

        .mrp-history-actions {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 6px;
          margin-top: 6px;
        }

        /* The third action (Rx PDF / "No Prescription Given") is the widest
           label of the three -- rather than squeezing all three into one
           row (which let long text visually bleed into its neighbor), it
           gets the full-width second row to itself. */
        .mrp-history-actions > :last-child {
          grid-column: 1 / -1;
        }

        .mrp-history-pdf-btn,
        .mrp-history-insight-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          border: 1px solid #cfe2ea;
          background: #fff;
          border-radius: 9px;
          padding: 8px 6px;
          font-weight: 700;
          font-size: 11.5px;
          cursor: pointer;
          white-space: nowrap;
        }

        .mrp-history-pdf-btn {
          color: #257fa9;
        }

        .mrp-history-insight-btn {
          color: #17445a;
        }

        .mrp-history-pdf-btn:hover,
        .mrp-history-insight-btn:hover {
          background: #f2f9fc;
        }

        .mrp-history-rx-status {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
          border: 1px dashed #d8e2e6;
          border-radius: 9px;
          padding: 8px 6px;
          font-weight: 700;
          font-size: 11.5px;
          white-space: nowrap;
          color: #8496a0;
        }

        .mrp-history-rx-none {
          border: 1px solid #f2dfa0;
          background: #fff6e0;
          color: #8a6d00;
        }

        .mrp-history-risk-badge {
          display: inline-block;
          margin: 6px 0 0;
        }

        .consultation-risk-badge {
          margin-left: auto;
          padding: 4px 10px;
          border-radius: 999px;
          font-size: 10.5px;
          font-weight: 800;
          white-space: nowrap;
        }

        .risk-low {
          background: #e5f4ea;
          color: #2f8f5b;
        }

        .risk-moderate {
          background: #fdf1dc;
          color: #a5680b;
        }

        .risk-high {
          background: #fbe6e4;
          color: #c0392b;
        }

        .consultation-chevron {
          color: #93a4ac;
          transition: transform 0.15s ease;
          flex-shrink: 0;
        }

        .consultation-chevron.open {
          transform: rotate(180deg);
        }

        .mrp-locked-field-btn {
          width: 100%;
          height: 48px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 12px 13px;
          border: 1px solid #cfe2ea;
          border-radius: 10px;
          background: #fff;
          color: #17445a;
          font: inherit;
          font-weight: 700;
          cursor: pointer;
        }

        .mrp-locked-field-btn span {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          text-align: left;
        }

        .mrp-locked-field-btn svg {
          flex-shrink: 0;
          color: #4da8da;
        }

        .mrp-locked-field-btn:hover:not(:disabled) {
          background: #f4fbfe;
          border-color: #a9dff0;
        }

        .mrp-locked-field-btn:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }

        .mrp-profile-modal-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(24, 47, 59, 0.45);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 1000;
          padding: 20px;
        }

        .mrp-profile-modal {
          position: relative;
          width: min(480px, 100%);
          max-height: 85vh;
          overflow-y: auto;
          background: #fff;
          border-radius: 16px;
          padding: 26px;
          box-shadow: 0 20px 48px rgba(17, 48, 63, 0.28);
        }

        .mrp-insight-modal {
          width: min(780px, 100%);
        }

        .mrp-field-label-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }

        .mrp-field-picker-btn {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          height: 32px;
          padding: 0 12px;
          border: 1px solid #a9dff0;
          border-radius: 8px;
          background: #eaf8fd;
          color: #267da3;
          font-weight: 700;
          font-size: 12px;
          cursor: pointer;
          flex-shrink: 0;
          white-space: nowrap;
        }

        .mrp-field-picker-btn:hover {
          background: #d9eef6;
        }

        .mrp-field-picker-modal .inventory-picker {
          margin-top: 16px;
          border: 1px solid #cfe2ea;
          border-radius: 12px;
          background: #fff;
          overflow: hidden;
        }

        .inventory-category-tabs {
          position: relative;
          display: flex;
          margin: 10px 10px 0;
          padding: 3px;
          border-radius: 10px;
          background: #eaf3f7;
        }

        .inventory-category-tabs-slider {
          position: absolute;
          top: 3px;
          bottom: 3px;
          border-radius: 8px;
          background: #fff;
          box-shadow: 0 2px 6px rgba(33, 105, 127, .18);
          transition: left .22s ease;
        }

        .inventory-category-tab {
          position: relative;
          z-index: 1;
          flex: 1;
          border: 0;
          background: none;
          padding: 8px 6px;
          font-size: 12.5px;
          font-weight: 700;
          color: #6f8792;
          cursor: pointer;
          border-radius: 8px;
        }

        .inventory-category-tab.active {
          color: #21697f;
        }

        .inventory-picker-search {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 0 13px;
          border-bottom: 1px solid #e6f1f5;
          background: #f8fcfe;
          color: #7c8c94;
        }

        .inventory-picker-search input {
          width: 100%;
          height: 44px;
          border: 0 !important;
          padding: 0 !important;
          background: transparent !important;
          color: #20313b;
          font: inherit;
          outline: none;
        }

        .inventory-picker-list {
          max-height: 260px;
          overflow-y: auto;
          padding: 6px;
        }

        .inventory-picker-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          width: 100%;
          border: 0;
          border-radius: 9px;
          padding: 10px 11px;
          background: none;
          text-align: left;
          font: inherit;
          font-weight: 600;
          color: #20313b;
          cursor: pointer;
        }

        .inventory-picker-item:hover {
          background: #eaf6fb;
        }

        .inventory-picker-item-name {
          color: #20313b;
        }

        .inventory-picker-item-meta {
          flex-shrink: 0;
          color: #7c8c94;
          font-weight: 500;
          font-size: 12px;
        }

        .inventory-picker-empty {
          padding: 16px 11px;
          color: #8496a0;
          font-size: 13px;
          font-weight: 400;
          text-align: center;
        }

        .mrp-field-picker-hint {
          margin: 14px 0 0;
          font-size: 11.5px;
          color: #93a4ac;
          font-style: italic;
        }

        .mr-panel .med-line {
          position: relative;
        }

        /* Medication gets its own full-width row (it also carries the
           Search button and tends to hold the longest text); Dosage,
           Frequency and Duration share an even 3-column row underneath so
           each gets real room instead of being squeezed into a 4th of the
           width alongside Medication. */
        .mr-panel .med-line-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 10px;
        }

        .mr-panel .med-line-field-wide {
          grid-column: 1 / -1;
        }

        .mr-panel .med-line-grid input {
          width: 100%;
          height: 46px;
          padding: 10px 13px;
          border: 1px solid #cfe2ea;
          border-radius: 9px;
          font: inherit;
          font-size: 14px;
          box-sizing: border-box;
        }

        .mr-panel .med-line-grid input.med-line-locked {
          background: #f1f6f8;
          color: #3d5560;
          font-weight: 600;
          cursor: not-allowed;
        }

        /* No display/gap rule needed here -- ".mr-panel .fields label"
           already stacks any label's text above its control at a 7px gap,
           which this inherits for free since .med-line-field is a <label>. */
        .mr-panel .med-line-field span {
          font-weight: 700;
          font-size: 11px;
          color: #6f8792;
          text-transform: uppercase;
          letter-spacing: .03em;
        }

        .med-input-with-picker {
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .med-input-with-picker input {
          flex: 1;
          min-width: 0;
        }

        .mrp-profile-modal-close {
          position: absolute;
          top: 14px;
          right: 14px;
          border: 0;
          background: #eef7fa;
          color: #183642;
          border-radius: 50%;
          width: 32px;
          height: 32px;
          display: grid;
          place-items: center;
          cursor: pointer;
        }

        .mrp-profile-modal-head {
          display: flex;
          align-items: center;
          gap: 14px;
          margin-bottom: 18px;
          padding-right: 30px;
        }

        .mrp-profile-avatar {
          width: 52px;
          height: 52px;
          border-radius: 50%;
          object-fit: cover;
          flex-shrink: 0;
        }

        .mrp-profile-avatar-fallback {
          width: 52px;
          height: 52px;
          border-radius: 50%;
          background: #eaf6fb;
          color: #4da8da;
          display: grid;
          place-items: center;
          flex-shrink: 0;
        }

        .mrp-profile-eyebrow {
          margin: 0 0 2px;
          color: #6f8792;
          font-size: 11px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: .05em;
        }

        .mrp-profile-modal-head h3 {
          margin: 0;
          color: #17445a;
          font-size: 19px;
        }

        .mrp-profile-fields {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 14px 18px;
          margin: 0;
        }

        .mrp-profile-field-wide {
          grid-column: 1 / -1;
        }

        .mrp-profile-fields dt {
          color: #6f8792;
          font-size: 11.5px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: .03em;
          margin-bottom: 3px;
        }

        .mrp-profile-fields dd {
          margin: 0;
          color: #20313b;
          font-size: 14px;
          line-height: 1.5;
        }

        @media (max-width: 520px) {
          .mrp-profile-fields {
            grid-template-columns: 1fr;
          }
        }

        .mrp-actions {
          display: flex;
          gap: 12px;
          margin-top: 22px;
        }

        .mrp-actions .save {
          flex: 1;
          min-height: 50px;
          border: 0;
          border-radius: 11px;
          background: #318fbe;
          color: #fff;
          font-weight: 800;
          font-size: 14px;
          cursor: pointer;
        }

        .mrp-actions .save-draft {
          flex: 1;
          min-height: 50px;
          border: 1px solid #cfe2ea;
          border-radius: 11px;
          background: #fff;
          color: #21697f;
          font-weight: 800;
          font-size: 14px;
          cursor: pointer;
        }

        .mrp-actions .ai-insight {
          flex: 1;
          min-height: 50px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 7px;
          border: 1px solid #cfe2ea;
          border-radius: 11px;
          background: #f4fbfe;
          color: #17445a;
          font-weight: 800;
          font-size: 14px;
          cursor: pointer;
        }

        .mrp-actions .save:disabled,
        .mrp-actions .save-draft:disabled,
        .mrp-actions .ai-insight:disabled {
          opacity: .65;
          cursor: not-allowed;
        }

        .mr .template-intro {
          display: grid;
          gap: 4px;
          margin: 0 0 22px;
          padding: 13px 15px;
          border: 1px solid #d7eaf2;
          border-radius: 12px;
          background: #f4fbfe;
          color: #48717f;
          font-size: 13px;
          line-height: 1.45;
        }

        .mr .template-intro b {
          color: #267da3;
          font-size: 14px;
        }

        .mr-panel .fields {
          display: grid;
          grid-template-columns: repeat(2, minmax(0,1fr));
          gap: 16px 18px;
          clear: both;
        }

        .mr .context-fields {
          display: grid;
          grid-template-columns: repeat(4, minmax(0,1fr));
          gap: 16px 18px;
          margin-bottom: 18px;
          padding: 16px 18px;
          border: 1px solid #e1edf2;
          border-radius: 14px;
          background: #f7fbfd;
        }

        .mr-panel .fields label,
        .mr .context-fields label {
          display: grid;
          gap: 7px;
          font-weight: 700;
          font-size: 13px;
          color: #294653;
        }

        .mr-panel .fields input,
        .mr-panel .fields select,
        .mr-panel .fields textarea,
        .mr .context-fields input,
        .mr .context-fields select {
          width: 100%;
          padding: 12px 13px;
          border: 1px solid #cfe2ea;
          border-radius: 10px;
          background: #fff;
          color: #20313b;
          font: inherit;
          outline: none;
        }

        .mr-panel .fields input,
        .mr-panel .fields select,
        .mr .context-fields input,
        .mr .context-fields select {
          height: 48px;
        }

        .mr-panel .fields input:focus,
        .mr-panel .fields select:focus,
        .mr-panel .fields textarea:focus,
        .mr .context-fields input:focus,
        .mr .context-fields select:focus {
          border-color: #4da8da;
          box-shadow: 0 0 0 3px rgba(77,168,218,.12);
        }

        .mr-panel .fields input:disabled,
        .mr-panel .fields select:disabled,
        .mr .context-fields input:disabled,
        .mr .context-fields select:disabled {
          background: #f4f7f9;
          color: #7c8c94;
          cursor: not-allowed;
        }

        .mr-panel .fields textarea {
          min-height: 94px;
          resize: vertical;
        }

        .mr-panel .wide {
          grid-column: 1 / -1;
        }

        /* Weight and Temperature are just numbers, so they don't need a
           full grid column each -- sit them side by side in a compact
           row instead of the wasted space a full-width text input would
           leave. */
        .mr-panel .fields .vitals-row {
          display: flex;
          flex-wrap: wrap;
          gap: 16px 18px;
        }

        .mr-panel .fields .vitals-row label {
          width: 140px;
        }

        /* A plain toggle button now (no checkbox square) -- the chevron on
           the right is the only on/off indicator, flipping to point up
           once expanded. */
        .mr-panel .fields .checkbox-field {
          display: flex !important;
          flex-direction: row;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          width: 100%;
          padding: 12px 14px;
          border: 1px solid #d7eaf2;
          border-radius: 10px;
          background: #f4fbfe;
          color: #21697f;
          font: inherit;
          font-weight: 700;
          font-size: 13px;
          text-align: left;
          cursor: pointer;
        }

        .mr-panel .fields .checkbox-field-chevron {
          flex-shrink: 0;
          color: #6f96a3;
          transition: transform .18s ease;
        }

        .mr-panel .fields .checkbox-field-chevron.open {
          transform: rotate(180deg);
        }

        .mr-panel .field-hint {
          font-weight: 500;
          font-size: 12px;
          color: #6f8792;
        }

        .mr textarea.mr-invalid,
        .mr input.mr-invalid,
        .mr select.mr-invalid {
          border-color: #e08a80 !important;
          box-shadow: 0 0 0 3px #fdecea !important;
        }

        .mr .vaccine-checks.mr-section-invalid {
          border-radius: 10px;
          outline: 1px solid #e08a80;
          box-shadow: 0 0 0 3px #fdecea;
        }

        .mr .record-section.mr-section-invalid {
          border-color: #e08a80 !important;
          box-shadow: 0 0 0 3px #fdecea;
        }

        .mr .mr-field-error {
          display: block;
          margin-top: 4px;
          color: #c0392b;
          font-size: 12px;
          font-weight: 700;
        }

        .mr-panel .field-required-note {
          font-weight: 600;
          font-size: 12px;
          color: #b34b4b;
        }

        .mr-panel .chosen-items {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
          gap: 10px;
        }

        .mr-panel .chosen-item-box {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 10px 12px;
          border-radius: 12px;
          border: 1px solid #cfe2ea;
          background: #f5fbfd;
        }

        .mr-panel .chosen-item-sig {
          display: grid;
          gap: 4px;
          flex: 1 1 100%;
          margin-top: 8px;
          padding-top: 8px;
          border-top: 1px dashed #cfe2ea;
          font-weight: 700;
          font-size: 11.5px;
          color: #6f8792;
        }

        .mr-panel .chosen-item-sig input {
          width: 100%;
          padding: 8px 10px;
          border: 1px solid #cfe2ea;
          border-radius: 8px;
          background: #fff;
          color: #20313b;
          font-size: 12.5px;
          font-weight: 500;
          box-sizing: border-box;
        }

        .mr-panel .chosen-item-sig input:focus {
          border-color: #4da8da;
          box-shadow: 0 0 0 3px rgba(77, 168, 218, .12);
        }

        .mr-panel .chosen-item-sig input:disabled {
          background: #f4f7f9;
          color: #7c8c94;
          cursor: not-allowed;
        }

        .mr-panel .chosen-item-box-main {
          display: flex;
          flex-direction: column;
          gap: 3px;
          min-width: 0;
        }

        .mr-panel .chosen-item-box-name {
          color: #21697f;
          font-weight: 800;
          font-size: 13px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .mr-panel .chosen-item-box-price {
          color: #6f8792;
          font-size: 11.5px;
          font-weight: 600;
        }

        .mr-panel .chosen-item-box-price b {
          color: #21697f;
        }

        .mr-panel .chosen-item-box-actions {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-shrink: 0;
        }

        .mr-panel .chosen-item-box-qty-static {
          color: #21697f;
          font-weight: 700;
          font-size: 12px;
        }

        .mr-panel .chosen-item-box-actions button {
          display: inline-flex;
          border: 0;
          background: #eaf6fb;
          border-radius: 8px;
          padding: 5px;
          color: #21697f;
          cursor: pointer;
        }

        .mr-panel .chosen-item-qty {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          background: #fff;
          border: 1px solid #cfe2ea;
          border-radius: 8px;
          padding: 3px 6px 3px 8px;
        }

        .mr-panel .chosen-item-qty span {
          font-size: 9.5px;
          text-transform: uppercase;
          letter-spacing: .3px;
          color: #6f8a95;
          font-weight: 800;
        }

        .mr-panel .chosen-item-qty input {
          width: 42px;
          border: 0;
          padding: 2px 0;
          font-size: 12px;
          text-align: center;
          color: #21697f;
          font-weight: 700;
        }

        .mr-panel .inventory-picker {
          border: 1px solid #cfe2ea;
          border-radius: 12px;
          background: #fff;
          overflow: hidden;
        }

        .mr-panel .inventory-category-tabs {
          position: relative;
          display: flex;
          margin: 10px 10px 0;
          padding: 3px;
          border-radius: 10px;
          background: #eaf3f7;
        }

        .mr-panel .inventory-category-tabs-slider {
          position: absolute;
          top: 3px;
          bottom: 3px;
          border-radius: 8px;
          background: #fff;
          box-shadow: 0 2px 6px rgba(33, 105, 127, .18);
          transition: left .22s ease;
        }

        .mr-panel .inventory-category-tab {
          position: relative;
          z-index: 1;
          flex: 1;
          border: 0;
          background: none;
          padding: 8px 6px;
          font-size: 12.5px;
          font-weight: 700;
          color: #6f8792;
          cursor: pointer;
          border-radius: 8px;
        }

        .mr-panel .inventory-category-tab.active {
          color: #21697f;
        }

        .mr-panel .inventory-category-tab:disabled {
          cursor: not-allowed;
          opacity: .6;
        }

        .mr-panel .inventory-picker-search {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 0 13px;
          border-bottom: 1px solid #e6f1f5;
          background: #f8fcfe;
          color: #7c8c94;
        }

        .mr-panel .inventory-picker-search input {
          width: 100%;
          height: 44px;
          border: 0 !important;
          padding: 0 !important;
          background: transparent !important;
          color: #20313b;
          font: inherit;
          outline: none;
        }

        .mr-panel .inventory-picker-list {
          max-height: 220px;
          overflow-y: auto;
          padding: 6px;
        }

        .mr-panel .inventory-picker-na,
        .mr-panel .inventory-picker-item {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          width: 100%;
          border: 0;
          border-radius: 9px;
          padding: 10px 11px;
          background: none;
          text-align: left;
          font: inherit;
          font-weight: 600;
          color: #20313b;
          cursor: pointer;
        }

        .mr-panel .inventory-picker-na {
          margin-bottom: 4px;
          color: #718792;
          border-bottom: 1px solid #edf3f6;
          border-radius: 9px 9px 0 0;
        }

        .mr-panel .inventory-picker-na:hover,
        .mr-panel .inventory-picker-item:hover {
          background: #eaf6fb;
        }

        .mr-panel .inventory-picker-na:disabled,
        .mr-panel .inventory-picker-item:disabled {
          cursor: not-allowed;
          opacity: 0.55;
        }

        .mr-panel .inventory-picker-item-name {
          color: #20313b;
        }

        .mr-panel .inventory-picker-item-meta {
          flex-shrink: 0;
          color: #7c8c94;
          font-weight: 500;
          font-size: 12px;
        }

        .mr-panel .inventory-picker-empty {
          padding: 16px 11px;
          color: #8496a0;
          font-size: 13px;
          font-weight: 400;
          text-align: center;
        }

        .mr-panel .field-block {
          display: grid;
          gap: 7px;
          font-weight: 700;
          font-size: 13px;
          color: #294653;
        }

        .mr-panel .attachment-box {
          display: flex;
          align-items: center;
          gap: 12px;
          flex-wrap: wrap;
          padding: 12px 14px;
          border: 1px dashed #9dc9da;
          border-radius: 12px;
          background: #f8fdff;
        }

        .mr-panel .attachment-trigger {
          position: relative;
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 10px 15px;
          border: 1px solid #cfe4ec;
          border-radius: 10px;
          background: #fff;
          color: #237da4;
          font-weight: 700;
          font-size: 13px;
          cursor: pointer;
          transition:
            background 0.2s ease,
            border-color 0.2s ease;
        }

        .mr-panel .attachment-trigger:hover {
          background: #eaf6fb;
          border-color: #a9dff0;
        }

        .mr-panel .attachment-trigger input {
          position: absolute;
          inset: 0;
          opacity: 0;
          cursor: pointer;
        }

        .mr-panel .attachment-view {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          color: #21697f;
          font-weight: 700;
          font-size: 13px;
          text-decoration: underline;
        }

        .mr-panel .attachment-empty {
          color: #7c8c94;
          font-weight: 500;
          font-size: 13px;
        }

        .queue-context-banner {
          flex: 1;
          min-width: 0;
          margin: 0;
          padding: 12px 15px;
          border-radius: 12px;
          background: #eaf7fc;
          color: #267da3;
          font-weight: 700;
          font-size: 13px;
          line-height: 1.5;
          clear: both;
        }

        .mr-panel .record-section {
          border: 1px solid #e1eef3;
          border-radius: 14px;
          padding: 16px;
          background: #f9fdff;
        }

        .mr-panel .section-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          margin-bottom: 12px;
        }

        .mr-panel .section-head h3 {
          margin: 0;
          font-size: 15px;
          color: #20313b;
        }

        .mr-panel .add-row {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          border: 1px solid #a9dff0;
          border-radius: 10px;
          padding: 7px 12px;
          background: #eaf8fd;
          color: #267da3;
          font-weight: 700;
          font-size: 12px;
          cursor: pointer;
        }

        .mr-panel .add-row:hover {
          background: #dcf1fa;
        }

        .mr-panel .section-empty {
          margin: 0 0 6px;
          color: #7c8c94;
          font-size: 13px;
        }

        .mr-panel .pet-profile-summary h3 {
          margin: 0 0 12px;
          color: #20313b;
          font-size: 15px;
        }

        .mr-panel .pet-profile-summary dl {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px 18px;
          margin: 0;
        }

        .mr-panel .pet-profile-summary dl div {
          display: grid;
          gap: 2px;
          padding-bottom: 8px;
          border-bottom: 1px solid #e1eef3;
        }

        .mr-panel .pet-profile-summary dt {
          color: #718891;
          font-size: 11px;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: .04em;
        }

        .mr-panel .pet-profile-summary dd {
          margin: 0;
          color: #294653;
          font-weight: 700;
        }

        .mr-panel .row-grid {
          display: grid;
          gap: 8px;
          align-items: center;
          margin-bottom: 8px;
        }

        .mr-panel .row-grid.two {
          grid-template-columns: 1fr 1fr auto;
        }

        .mr-panel .row-grid.three {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }

        .mr-panel .row-grid input,
        .mr-panel .row-grid select {
          height: 42px;
          padding: 8px 11px;
          border: 1px solid #cfe2ea;
          border-radius: 9px;
          font: inherit;
        }

        .mr-panel .remove-row {
          display: grid;
          place-items: center;
          border: 0;
          border-radius: 8px;
          padding: 8px;
          background: #fff0f0;
          color: #b34848;
          cursor: pointer;
        }

        .mr-panel .vaccine-card {
          position: relative;
          border: 1px solid #e1eef3;
          border-radius: 12px;
          padding: 14px 42px 14px 14px;
          margin-bottom: 12px;
          background: #fff;
        }

        .mr-panel .vaccine-card:last-child {
          margin-bottom: 0;
        }

        .mr-panel .vaccine-card .remove-row {
          position: absolute;
          top: 12px;
          right: 12px;
        }

        .mr-panel .vaccine-card .mini {
          display: grid;
          gap: 4px;
          font-weight: 700;
          font-size: 12px;
          color: #556c76;
        }

        .mr-panel .vaccine-checks {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 8px;
          margin: 10px 0;
          padding: 10px;
          background: #f4fbfd;
          border-radius: 10px;
        }

        .mr-panel .vaccine-check {
          display: flex;
          align-items: center;
          gap: 6px;
          font-weight: 400;
          font-size: 12px;
          color: #294653;
        }

        .mr-panel .vaccine-check input {
          width: 15px;
          height: 15px;
          accent-color: #4da8da;
        }

        /* Flows as compact wrapping pills (not a fixed-height grid box or a
           textarea) so a short test list takes only the one or two rows it
           actually needs instead of always reserving a fixed block of
           vertical space. The extra ".fields" step (and !important on
           display) is needed to outrank ".mr-panel .fields label", which
           otherwise stacks each pill's checkbox above its text instead of
           beside it -- same fix already used for ".checkbox-field" above. */
        .mr-panel .fields .lab-test-checks {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          padding: 12px 14px;
          border: 1px solid #d7eaf2;
          border-radius: 10px;
          background: #f4fbfe;
        }

        .mr-panel .fields .lab-test-check {
          display: flex !important;
          flex-direction: row;
          align-items: center;
          gap: 7px;
          padding: 7px 12px;
          border: 1px solid #cfe2ea;
          border-radius: 20px;
          background: #fff;
          font-weight: 600;
          font-size: 12.5px;
          color: #21697f;
          cursor: pointer;
          white-space: nowrap;
          transition: background .15s ease, border-color .15s ease, color .15s ease;
        }

        .mr-panel .fields .lab-test-check:hover {
          background: #eaf6fb;
        }

        .mr-panel .fields .lab-test-check:has(input:checked) {
          background: #d9eef6;
          border-color: #318fbe;
          color: #17445a;
        }

        .mr-panel .fields .lab-test-check input {
          width: 15px;
          height: 15px;
          flex-shrink: 0;
          accent-color: #318fbe;
          cursor: pointer;
        }

        @media(max-width:1100px) {
          .mrp-grid {
            grid-template-columns: 1fr;
          }

          .mrp-rail {
            position: static;
            flex-direction: row;
            flex-wrap: wrap;
          }

          .mrp-rail-item {
            flex: 1 1 160px;
          }

          .mrp-history {
            position: static;
            max-height: none;
          }
        }

        @media(max-width:650px) {
          .mrp-top-row {
            flex-direction: column;
            align-items: stretch;
          }

          .mrp-top-row .mrp-back {
            align-self: flex-end;
          }

          .mrp-actions {
            flex-direction: column;
          }

          .mr .context-fields {
            grid-template-columns: 1fr;
            padding: 14px;
          }

          .mr-panel .fields {
            grid-template-columns: 1fr;
          }

          .mr-panel .wide {
            grid-column: auto;
          }

          .mr-panel .row-grid.two,
          .mr-panel .row-grid.three,
          .mr-panel .med-line-grid {
            grid-template-columns: 1fr;
          }

          .mr-panel .fields .vitals-row label {
            width: 160px;
          }

          .mr-panel .vaccine-checks {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }

          .mr-panel .pet-profile-summary dl {
            grid-template-columns: 1fr;
          }
        }
      `}</style>
    </div>
  );
}
