import { supabase } from "../config/supabaseClient";

const PENDING_STATUSES = ["Pending Billing", "Processing"];

function uniq(values = []) {
  return [...new Set(values.filter(Boolean))];
}

/**
 * The live "Pending Billing Queue" for staff: every queue ticket whose
 * consultation the veterinarian has finalized but that has not been paid
 * yet. This never joins medical_records -- queue_entries already carries
 * everything the queue table needs (pet, owner, veterinarian, billing
 * status, and when it was finalized).
 */
export async function getPendingBillingQueue() {
  const { data, error } = await supabase
    .from("queue_entries")
    .select("id,queue_number,pet_id,owner_id,veterinarian_id,status,billing_status,consultation_finalized_at")
    .in("billing_status", PENDING_STATUSES)
    .order("consultation_finalized_at", { ascending: true });

  if (error) throw new Error(`Unable to load the pending billing queue: ${error.message}`);

  const rows = data || [];
  if (!rows.length) return [];

  // A multi-pet visit's ticket only carries its first pet in pet_id; the
  // rest are linked through queue_entry_pets.
  const { data: petLinks } = await supabase
    .from("queue_entry_pets")
    .select("queue_entry_id,pet_id")
    .in("queue_entry_id", rows.map((row) => row.id));
  const linkedPetIdsByEntry = new Map();
  (petLinks || []).forEach((link) => {
    const list = linkedPetIdsByEntry.get(link.queue_entry_id) || [];
    list.push(link.pet_id);
    linkedPetIdsByEntry.set(link.queue_entry_id, list);
  });
  const entryPetIds = (row) => uniq([row.pet_id, ...(linkedPetIdsByEntry.get(row.id) || [])]);

  const petIds = uniq(rows.flatMap(entryPetIds));
  const profileIds = uniq(rows.flatMap((row) => [row.owner_id, row.veterinarian_id]));

  const [petsResult, profilesResult] = await Promise.all([
    petIds.length ? supabase.from("pets").select("id,pet_name,species").in("id", petIds) : Promise.resolve({ data: [] }),
    profileIds.length ? supabase.from("profiles").select("id,full_name").in("id", profileIds) : Promise.resolve({ data: [] }),
  ]);

  const petsById = new Map((petsResult.data || []).map((pet) => [pet.id, pet]));
  const profilesById = new Map((profilesResult.data || []).map((profile) => [profile.id, profile]));

  return rows.map((row) => ({
    ...row,
    pet: petsById.get(row.pet_id) || null,
    pets: entryPetIds(row).map((id) => petsById.get(id)).filter(Boolean),
    owner: profilesById.get(row.owner_id) || null,
    veterinarian: profilesById.get(row.veterinarian_id) || null,
  }));
}

/**
 * Staff clicking "Process Payment": flips Pending Billing -> Processing.
 * Compare-and-set with an idempotent "already Processing" fallback, so a
 * staff member re-opening an in-progress checkout (or a second staff member
 * clicking at the same time) never errors out or double-transitions.
 */
export async function startBillingProcessing(queueEntryId, profile) {
  if (!queueEntryId) throw new Error("A consultation is required to start processing payment.");
  if (!profile?.id) throw new Error("A signed-in user is required to process payment.");

  const { data, error } = await supabase
    .from("queue_entries")
    .update({ billing_status: "Processing" })
    .eq("id", queueEntryId)
    .eq("billing_status", "Pending Billing")
    .select("id,billing_status");

  if (error) throw new Error(`Unable to start processing this payment: ${error.message}`);
  if (data?.[0]) return data[0];

  const { data: current, error: loadError } = await supabase
    .from("queue_entries")
    .select("id,billing_status")
    .eq("id", queueEntryId)
    .single();
  if (loadError) throw new Error(`Unable to verify billing status: ${loadError.message}`);
  if (current.billing_status === "Processing") return current;

  throw new Error(`This consultation is not awaiting payment (status: ${current.billing_status}).`);
}

/**
 * Everything the staff POS checkout screen needs to bill a consultation:
 * owner, pet, veterinarian, consultation fee, and every test/medicine/
 * vaccine the vet recorded. A visit with more than one medical-record
 * template (e.g. Health Record + Vaccination Record) shares one
 * queue_entry_id, so their inventory items are merged (de-duplicated per
 * pet) and their diagnosis/treatment/notes are concatenated. A multi-pet
 * visit also shares one queue_entry_id: every pet on the ticket is billed
 * here together, with one checkup fee per pet (from that pet's first record)
 * and an item given to two pets counted twice.
 *
 * A visit can be billed here more than once in its lifetime -- a vet may
 * complete a second template (e.g. via the Drafts flow) after the first was
 * already paid, reopening billing (see markConsultationReadyForBilling).
 * When that happens this must never re-surface the checkup fee or an item
 * already sold on an earlier, still-active transaction for this same
 * queue_entry_id -- only genuinely new items get billed, and the fee comes
 * back as 0 with `alreadyBilled: true` for the caller to show accordingly.
 */
export async function getConsultationForBilling(queueEntryId) {
  if (!queueEntryId) return null;

  const { data: entry, error: entryError } = await supabase
    .from("queue_entries")
    .select("id,queue_number,pet_id,owner_id,veterinarian_id,appointment_id,status,billing_status")
    .eq("id", queueEntryId)
    .single();
  if (entryError) throw new Error(`Unable to load this consultation: ${entryError.message}`);

  const [{ data: records, error: recordsError }, { data: petLinks }] = await Promise.all([
    supabase
      .from("medical_records")
      .select("id,pet_id,appointment_id,diagnosis,treatment,veterinarian_notes,consultation_fee,template_data,record_template,created_at")
      .eq("queue_entry_id", queueEntryId)
      .order("created_at", { ascending: true }),
    supabase
      .from("queue_entry_pets")
      .select("pet_id")
      .eq("queue_entry_id", queueEntryId),
  ]);
  if (recordsError) throw new Error(`Unable to load the consultation record: ${recordsError.message}`);
  if (!records?.length) throw new Error("No finalized medical record was found for this consultation.");

  // A multi-pet visit shares one queue ticket; every pet on it is billed
  // together. The ticket's own pet_id comes first so it stays the "primary"
  // pet the transaction row is filed under.
  const petIds = uniq([
    entry.pet_id,
    ...(petLinks || []).map((link) => link.pet_id),
    ...records.map((record) => record.pet_id),
  ]);

  const { data: priorTransactions, error: priorError } = await supabase
    .from("transactions")
    .select("id,payment_status")
    .eq("queue_entry_id", queueEntryId);
  if (priorError) throw new Error(`Unable to check this visit's billing history: ${priorError.message}`);

  // Voided/Cancelled transactions never happened financially, so they don't
  // count as "already billed". A "Pending" one doesn't either: it's a GCash
  // attempt that hasn't been paid (it may have failed half-way and never
  // got a QR). Counting it made the checkout show ₱0 with no items. The
  // checkout screen handles a Pending bill itself -- it reopens its QR, or
  // cancels it when it has none -- before any new bill is created.
  // Paid, Partially Paid, Unpaid and Refunded do count.
  const activePriorTransactionIds = (priorTransactions || [])
    .filter((transaction) => !["Voided", "Cancelled", "Pending"].includes(transaction.payment_status))
    .map((transaction) => transaction.id);
  const alreadyBilled = activePriorTransactionIds.length > 0;

  // What an earlier bill for this visit already covered, per pet.
  // transaction_items has no pet_id: a prescribed line's pet is its
  // prescription's pet_id. A line with no prescription (a test/service)
  // can't be tied to a pet, so it's counted per item and used up one pet
  // at a time below -- 2 earlier "CBC" lines cover 2 pets' CBCs.
  const billedPetItemKeys = new Set();
  const billedUnlinkedCountByItem = new Map();
  if (activePriorTransactionIds.length) {
    const { data: priorItems, error: priorItemsError } = await supabase
      .from("transaction_items")
      .select("inventory_item_id,prescription_id")
      .in("transaction_id", activePriorTransactionIds);
    if (priorItemsError) throw new Error(`Unable to check this visit's billed items: ${priorItemsError.message}`);

    const priorRxIds = uniq((priorItems || []).map((row) => row.prescription_id));
    const rxPetById = new Map();
    if (priorRxIds.length) {
      const { data: priorRx, error: priorRxError } = await supabase
        .from("prescriptions")
        .select("id,pet_id")
        .in("id", priorRxIds);
      if (priorRxError) throw new Error(`Unable to check this visit's billed prescriptions: ${priorRxError.message}`);
      (priorRx || []).forEach((rx) => rxPetById.set(rx.id, rx.pet_id));
    }

    (priorItems || []).forEach((row) => {
      if (!row.inventory_item_id) return;
      const rxPetId = row.prescription_id ? rxPetById.get(row.prescription_id) : null;
      if (rxPetId) {
        billedPetItemKeys.add(`${rxPetId}:${row.inventory_item_id}`);
      } else {
        billedUnlinkedCountByItem.set(row.inventory_item_id, (billedUnlinkedCountByItem.get(row.inventory_item_id) || 0) + 1);
      }
    });
  }

  const [petsResult, profilesResult] = await Promise.all([
    supabase.from("pets").select("id,pet_name,species").in("id", petIds),
    supabase.from("profiles").select("id,full_name").in("id", uniq([entry.owner_id, entry.veterinarian_id])),
  ]);
  const profilesById = new Map((profilesResult.data || []).map((row) => [row.id, row]));
  const petsById = new Map((petsResult.data || []).map((row) => [row.id, row]));
  const pets = petIds.map((id) => petsById.get(id)).filter(Boolean);
  const petName = (id) => petsById.get(id)?.pet_name || "Pet";
  const isMultiPet = petIds.length > 1;

  // Records with no pet_id (older data) belong to the ticket's primary pet.
  const recordsByPet = new Map(petIds.map((id) => [id, []]));
  records.forEach((record) => {
    recordsByPet.get(record.pet_id || entry.pet_id)?.push(record);
  });

  // One entry per pet per item. Items are de-duplicated within one pet (its
  // several templates may list the same item) but never across pets: the
  // same vaccine for two dogs is two entries, each carrying its own pet and
  // medical record, so each becomes its own prescription and its own bill
  // line.
  const unlinkedLeft = new Map(billedUnlinkedCountByItem);
  const inventoryItems = [];
  recordsByPet.forEach((petRecords, petId) => {
    const seenForPet = new Set();
    petRecords.forEach((record) => {
      (record.template_data?.inventoryItems || []).forEach((item) => {
        if (!item?.id || item.isNA || seenForPet.has(item.id)) return;
        seenForPet.add(item.id);
        if (billedPetItemKeys.has(`${petId}:${item.id}`)) return;
        const unlinked = unlinkedLeft.get(item.id) || 0;
        if (unlinked > 0) { unlinkedLeft.set(item.id, unlinked - 1); return; }
        inventoryItems.push({
          ...item,
          quantity: Math.max(1, Math.round(Number(item.quantity) || 1)),
          petId,
          petName: petName(petId),
          petNames: [petName(petId)],
          medicalRecordId: record.id,
        });
      });
    });
  });

  // One checkup fee per pet that was actually seen (has a record), taken
  // from that pet's first record (default ₱500). A pet with several records
  // in the same visit is still counted once.
  const consultationFee = Array.from(recordsByPet.values())
    .filter((petRecords) => petRecords.length)
    .reduce((sum, petRecords) => sum + Number(petRecords[0].consultation_fee ?? 500), 0);

  const petsWithoutRecord = petIds
    .filter((id) => !recordsByPet.get(id)?.length)
    .map(petName);

  const joinField = (field) => records
    .map((record) => {
      const text = (record[field] || "").trim();
      if (!text) return "";
      return isMultiPet ? `${petName(record.pet_id || entry.pet_id)}: ${text}` : text;
    })
    .filter(Boolean)
    .join("\n\n");

  return {
    queueEntryId: entry.id,
    queueNumber: entry.queue_number,
    petId: entry.pet_id,
    ownerId: entry.owner_id,
    veterinarianId: entry.veterinarian_id,
    appointmentId: records[0].appointment_id || entry.appointment_id || null,
    primaryMedicalRecordId: records[0].id,
    pet: petsById.get(entry.pet_id) || pets[0] || null,
    pets,
    petsWithoutRecord,
    petsWithRecordCount: Array.from(recordsByPet.values()).filter((petRecords) => petRecords.length).length,
    owner: profilesById.get(entry.owner_id) || null,
    veterinarian: profilesById.get(entry.veterinarian_id) || null,
    consultationFee: alreadyBilled ? 0 : consultationFee,
    alreadyBilled,
    diagnosis: joinField("diagnosis"),
    treatment: joinField("treatment"),
    veterinarianNotes: joinField("veterinarian_notes"),
    inventoryItems,
  };
}

let pendingBillingChannelSeq = 0;
export function subscribeToPendingBilling(callback) {
  // The counter guarantees a unique channel name even when two callers
  // mount in the same tick (e.g. AppShell's Transactions (POS) badge and
  // PendingBillingQueue's own subscription both mounting on the
  // Transactions page) -- Date.now() alone is only millisecond-precision,
  // and supabase-js reuses a channel by name, which throws if a second
  // .on() lands on a channel the first caller already .subscribe()'d.
  const channel = supabase.channel(`pending-billing-${Date.now()}-${++pendingBillingChannelSeq}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "queue_entries" }, callback)
    .subscribe();
  return () => { supabase.removeChannel(channel); };
}

/**
 * The first time staff opens the checkout screen for a consultation, one
 * prescriptions row is created per pet per Medicine item, seeded with the
 * quantity the vet set on that pet's record (falling back to 1). Each item
 * carries its own petId / medicalRecordId (the medical record's pet), so two
 * pets in one visit prescribed the same item get two separate prescriptions
 * -- unique per (queue_entry_id, pet_id, inventory_item_id).
 * upsert with ignoreDuplicates so re-opening the same checkout never resets
 * progress already made on a prescription, and so a quantity typo can still
 * be corrected via updatePrescribedQuantity before any purchase is made.
 */
export async function syncPrescriptions({ queueEntryId, medicalRecordId, petId, ownerId, veterinarianId, medicineItems }, profile) {
  if (!queueEntryId || !medicineItems?.length) return getPrescriptionsForConsultation(queueEntryId);

  const rowsByKey = new Map();
  medicineItems.forEach((item) => {
    const rowPetId = item.petId || petId;
    if (!rowPetId || !item.id) return;
    const key = `${rowPetId}:${item.id}`;
    if (rowsByKey.has(key)) return;
    rowsByKey.set(key, {
      queue_entry_id: queueEntryId,
      medical_record_id: item.medicalRecordId || medicalRecordId || null,
      pet_id: rowPetId,
      owner_id: ownerId,
      veterinarian_id: veterinarianId || null,
      inventory_item_id: item.id,
      item_name: item.item_name,
      unit_price: Number(item.unit_price || 0),
      prescribed_quantity: Math.max(1, Math.round(Number(item.quantity) || 1)),
      sig: item.sig?.trim() || null,
      created_by: profile?.id || null,
    });
  });
  const rows = Array.from(rowsByKey.values());
  if (!rows.length) return getPrescriptionsForConsultation(queueEntryId);

  const { error } = await supabase
    .from("prescriptions")
    .upsert(rows, { onConflict: "queue_entry_id,pet_id,inventory_item_id", ignoreDuplicates: true });
  if (error) throw new Error(`Unable to prepare prescription tracking: ${error.message}`);

  return getPrescriptionsForConsultation(queueEntryId);
}

export async function getPrescriptionsForConsultation(queueEntryId) {
  if (!queueEntryId) return [];
  const { data, error } = await supabase
    .from("prescriptions")
    .select("id,queue_entry_id,medical_record_id,pet_id,owner_id,veterinarian_id,inventory_item_id,item_name,unit_price,prescribed_quantity,total_quantity_purchased,fulfillment_status,sig,created_at,updated_at")
    .eq("queue_entry_id", queueEntryId)
    .order("item_name", { ascending: true });
  if (error) throw new Error(`Unable to load prescriptions: ${error.message}`);
  return data || [];
}

// A prescription is unique per (visit, pet, item) -- the key to match a
// pet's billed item to its own prescription. Never match by item alone.
export function prescriptionKey(petId, inventoryItemId) {
  return `${petId}:${inventoryItemId}`;
}

/**
 * Bulk lookup for a whole History table's worth of records at once (one
 * query instead of one per row) -- keyed by medical_record_id so each row,
 * which is one template of one visit, only sees its own prescriptions, not
 * every template's from the same shared queue_entry_id.
 */
export async function getPrescriptionsByQueueEntryIds(queueEntryIds) {
  const ids = uniq(queueEntryIds || []);
  if (!ids.length) return {};
  const { data, error } = await supabase
    .from("prescriptions")
    .select("id,queue_entry_id,medical_record_id,item_name,unit_price,prescribed_quantity,sig")
    .in("queue_entry_id", ids);
  if (error) throw new Error(`Unable to load prescriptions: ${error.message}`);
  const byMedicalRecordId = {};
  (data || []).forEach((rx) => {
    const key = rx.medical_record_id || rx.queue_entry_id;
    (byMedicalRecordId[key] ||= []).push(rx);
  });
  return byMedicalRecordId;
}

// Only allowed before any purchase has been recorded against the
// prescription, so a partially-fulfilled baseline can never be rewritten.
export async function updatePrescribedQuantity(prescriptionId, prescribedQuantity) {
  const quantity = Number(prescribedQuantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error("Enter a valid prescribed quantity.");
  }
  const { data, error } = await supabase
    .from("prescriptions")
    .update({ prescribed_quantity: quantity })
    .eq("id", prescriptionId)
    .eq("total_quantity_purchased", 0)
    .select("id");
  if (error) throw new Error(`Unable to update the prescribed quantity: ${error.message}`);
  if (!data?.[0]) throw new Error("The prescribed quantity can no longer be changed once a purchase has been made against it.");
  return data[0];
}

export async function markPrescriptionElsewhere(prescriptionId, profile) {
  const { data, error } = await supabase
    .from("prescriptions")
    .update({ fulfillment_status: "Purchasing Elsewhere" })
    .eq("id", prescriptionId)
    .neq("fulfillment_status", "Fully Purchased")
    .select("id,queue_entry_id,pet_id,owner_id,item_name,prescribed_quantity,total_quantity_purchased");
  if (error) throw new Error(`Unable to update this prescription: ${error.message}`);
  if (!data?.[0]) throw new Error("This prescription is already fully purchased.");

  const rx = data[0];
  // Best-effort: a permanent, browsable record of the declaration itself
  // (not just the mutable status field), so it stays discoverable even
  // though no money changed hands. Never blocks the actual status update.
  await supabase.from("prescription_activity_log").insert({
    prescription_id: rx.id,
    queue_entry_id: rx.queue_entry_id,
    pet_id: rx.pet_id,
    owner_id: rx.owner_id,
    item_name: rx.item_name,
    action: "Purchasing Elsewhere",
    remaining_quantity: Math.max(0, Number(rx.prescribed_quantity) - Number(rx.total_quantity_purchased)),
    performed_by: profile?.id || null,
  }).then(({ error: logError }) => {
    if (logError) console.warn("Unable to write prescription activity log:", logError.message);
  });

  return rx;
}

/**
 * Every "Purchasing Elsewhere" declaration ever made, newest first -- a
 * permanent activity trail staff can browse without opening each item.
 */
export async function getPrescriptionElsewhereLog(limit = 100) {
  const { data, error } = await supabase
    .from("prescription_activity_log")
    .select("id,prescription_id,pet_id,owner_id,item_name,remaining_quantity,performed_by,created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Unable to load the purchasing-elsewhere log: ${error.message}`);

  const rows = data || [];
  if (!rows.length) return [];

  const petIds = uniq(rows.map((row) => row.pet_id));
  const profileIds = uniq([...rows.map((row) => row.owner_id), ...rows.map((row) => row.performed_by)]);

  const [petsResult, profilesResult] = await Promise.all([
    petIds.length ? supabase.from("pets").select("id,pet_name,species").in("id", petIds) : Promise.resolve({ data: [] }),
    profileIds.length ? supabase.from("profiles").select("id,full_name").in("id", profileIds) : Promise.resolve({ data: [] }),
  ]);
  const petsById = new Map((petsResult.data || []).map((pet) => [pet.id, pet]));
  const profilesById = new Map((profilesResult.data || []).map((profile) => [profile.id, profile]));

  return rows.map((row) => ({
    ...row,
    pet: petsById.get(row.pet_id) || null,
    owner: profilesById.get(row.owner_id) || null,
    performedByProfile: profilesById.get(row.performed_by) || null,
  }));
}

/**
 * The "Outstanding Prescriptions" section on the Staff Transactions page:
 * every prescribed medicine still owed to an owner (not fully purchased,
 * not marked as being bought elsewhere), across every consultation.
 */
export async function getOutstandingPrescriptions() {
  const { data, error } = await supabase
    .from("prescriptions")
    .select("id,queue_entry_id,pet_id,owner_id,veterinarian_id,inventory_item_id,item_name,unit_price,prescribed_quantity,total_quantity_purchased,fulfillment_status,created_at")
    .in("fulfillment_status", ["Not Purchased", "Partially Purchased"])
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Unable to load outstanding prescriptions: ${error.message}`);

  const rows = data || [];
  if (!rows.length) return [];

  const petIds = uniq(rows.map((row) => row.pet_id));
  const profileIds = uniq(rows.map((row) => row.owner_id));

  const [petsResult, profilesResult] = await Promise.all([
    petIds.length ? supabase.from("pets").select("id,pet_name,species").in("id", petIds) : Promise.resolve({ data: [] }),
    profileIds.length ? supabase.from("profiles").select("id,full_name").in("id", profileIds) : Promise.resolve({ data: [] }),
  ]);
  const petsById = new Map((petsResult.data || []).map((pet) => [pet.id, pet]));
  const profilesById = new Map((profilesResult.data || []).map((profile) => [profile.id, profile]));

  return rows.map((row) => ({
    ...row,
    pet: petsById.get(row.pet_id) || null,
    owner: profilesById.get(row.owner_id) || null,
    remainingQuantity: Number(row.prescribed_quantity) - Number(row.total_quantity_purchased),
  }));
}

// Used by the transaction detail panel to show prescribed/purchased/
// remaining quantity for the specific medicine lines an invoice billed.
export async function getPrescriptionsByIds(ids) {
  const uniqueIds = uniq(ids);
  if (!uniqueIds.length) return [];
  const { data, error } = await supabase
    .from("prescriptions")
    .select("id,item_name,prescribed_quantity,total_quantity_purchased,fulfillment_status")
    .in("id", uniqueIds);
  if (error) throw new Error(`Unable to load prescription details: ${error.message}`);
  return data || [];
}

/**
 * Purchase history for a set of prescriptions: one row per invoiced line
 * ever checked out against them (transaction_items already carries the
 * quantity + timestamp of that specific purchase), so partial buys made on
 * different visits accumulate into a real log instead of just a running
 * total.
 */
export async function getPrescriptionPurchaseHistory(prescriptionIds) {
  const ids = uniq(prescriptionIds);
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from("transaction_items")
    .select("id,prescription_id,quantity,unit_price,created_at")
    .in("prescription_id", ids)
    .order("created_at", { ascending: true });
  if (error) throw new Error(`Unable to load purchase history: ${error.message}`);
  return data || [];
}

/**
 * Read-only prescription fulfillment list for a veterinarian: every
 * medicine they prescribed, and whether the owner has fully, partially, or
 * not yet purchased it (or is buying it elsewhere). This never touches a
 * medical record or the queue -- it is purely a status view sourced from
 * the same prescriptions table the staff POS already maintains.
 */
export async function getPrescriptionsForVeterinarian(veterinarianId) {
  if (!veterinarianId) return [];
  const { data, error } = await supabase
    .from("prescriptions")
    .select("id,pet_id,owner_id,item_name,unit_price,prescribed_quantity,total_quantity_purchased,fulfillment_status,created_at,updated_at")
    .eq("veterinarian_id", veterinarianId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Unable to load prescriptions: ${error.message}`);

  const rows = data || [];
  if (!rows.length) return [];

  const petIds = uniq(rows.map((row) => row.pet_id));
  const profileIds = uniq(rows.map((row) => row.owner_id));

  const [petsResult, profilesResult] = await Promise.all([
    petIds.length ? supabase.from("pets").select("id,pet_name,species").in("id", petIds) : Promise.resolve({ data: [] }),
    profileIds.length ? supabase.from("profiles").select("id,full_name").in("id", profileIds) : Promise.resolve({ data: [] }),
  ]);
  const petsById = new Map((petsResult.data || []).map((pet) => [pet.id, pet]));
  const profilesById = new Map((profilesResult.data || []).map((profile) => [profile.id, profile]));

  return rows.map((row) => ({
    ...row,
    pet: petsById.get(row.pet_id) || null,
    owner: profilesById.get(row.owner_id) || null,
    remainingQuantity: Math.max(0, Number(row.prescribed_quantity) - Number(row.total_quantity_purchased)),
  }));
}

export function subscribeToPrescriptions(callback) {
  const channel = supabase.channel(`prescriptions-${Date.now()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "prescriptions" }, callback)
    .subscribe();
  return () => { supabase.removeChannel(channel); };
}

/**
 * Loads everything a "Continue Purchase" follow-up checkout needs: the one
 * prescription being fulfilled plus its pet/owner/veterinarian, matching
 * the shape getConsultationForBilling returns so NewTransaction can render
 * either with the same code paths.
 */
export async function getPrescriptionForFollowUp(prescriptionId) {
  if (!prescriptionId) return null;

  const { data: rx, error: rxError } = await supabase
    .from("prescriptions")
    .select("*")
    .eq("id", prescriptionId)
    .single();
  if (rxError) throw new Error(`Unable to load this prescription: ${rxError.message}`);

  const remaining = Number(rx.prescribed_quantity) - Number(rx.total_quantity_purchased);
  if (rx.fulfillment_status === "Purchasing Elsewhere" || remaining <= 0) {
    throw new Error("This prescription has no remaining quantity to purchase.");
  }

  const { data: entry } = await supabase
    .from("queue_entries")
    .select("id,queue_number,veterinarian_id")
    .eq("id", rx.queue_entry_id)
    .maybeSingle();

  const [petResult, profilesResult] = await Promise.all([
    supabase.from("pets").select("id,pet_name,species").eq("id", rx.pet_id).maybeSingle(),
    supabase.from("profiles").select("id,full_name").in("id", uniq([rx.owner_id, rx.veterinarian_id || entry?.veterinarian_id])),
  ]);
  const profilesById = new Map((profilesResult.data || []).map((row) => [row.id, row]));
  const veterinarianId = rx.veterinarian_id || entry?.veterinarian_id || null;

  return {
    queueEntryId: rx.queue_entry_id,
    queueNumber: entry?.queue_number || null,
    petId: rx.pet_id,
    ownerId: rx.owner_id,
    veterinarianId,
    appointmentId: null,
    primaryMedicalRecordId: rx.medical_record_id,
    pet: petResult.data || null,
    owner: profilesById.get(rx.owner_id) || null,
    veterinarian: profilesById.get(veterinarianId) || null,
    consultationFee: 0,
    diagnosis: "",
    treatment: "",
    veterinarianNotes: "",
    inventoryItems: [],
    followUpPrescription: rx,
  };
}

/** Sum of every unpaid/partially-paid invoice balance an owner still owes. */
export async function getOwnerOutstandingBalance(ownerId) {
  if (!ownerId) return 0;
  const { data, error } = await supabase
    .from("transactions")
    .select("total_amount,amount_paid")
    .eq("owner_id", ownerId)
    .in("payment_status", ["Unpaid", "Partially Paid"]);
  if (error) throw new Error(`Unable to load this owner's balance: ${error.message}`);
  return (data || []).reduce((sum, row) => sum + Math.max(0, Number(row.total_amount) - Number(row.amount_paid)), 0);
}

/**
 * Every invoice an owner still owes money on -- used by the Pet Owner
 * portal so they can see the same remaining-balance figure staff sees on
 * the Payment Transaction History table, per pet/visit.
 */
export async function getOwnerInvoices(ownerId) {
  if (!ownerId) return [];
  const { data, error } = await supabase
    .from("transactions")
    .select("id,or_number,pet_id,total_amount,amount_paid,payment_status,created_at")
    .eq("owner_id", ownerId)
    .in("payment_status", ["Unpaid", "Partially Paid"])
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Unable to load your invoices: ${error.message}`);

  const rows = data || [];
  if (!rows.length) return [];

  const petIds = uniq(rows.map((row) => row.pet_id));
  const { data: pets } = petIds.length
    ? await supabase.from("pets").select("id,pet_name,species").in("id", petIds)
    : { data: [] };
  const petsById = new Map((pets || []).map((pet) => [pet.id, pet]));

  return rows.map((row) => ({
    ...row,
    pet: petsById.get(row.pet_id) || null,
    remainingBalance: Math.max(0, Number(row.total_amount) - Number(row.amount_paid)),
  }));
}

/**
 * Every medicine an owner still has to pick up (not fully purchased, not
 * already marked as being bought elsewhere) -- the owner-facing mirror of
 * staff's Outstanding Prescriptions list. markPrescriptionElsewhere is the
 * same function staff use, so an owner declaring "I'll buy this elsewhere"
 * removes it from staff's list the instant it's saved, live.
 */
export async function getOwnerOutstandingPrescriptions(ownerId) {
  if (!ownerId) return [];
  const { data, error } = await supabase
    .from("prescriptions")
    .select("id,pet_id,item_name,prescribed_quantity,total_quantity_purchased,fulfillment_status,created_at")
    .eq("owner_id", ownerId)
    .in("fulfillment_status", ["Not Purchased", "Partially Purchased"])
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Unable to load your prescriptions: ${error.message}`);

  const rows = data || [];
  if (!rows.length) return [];

  const petIds = uniq(rows.map((row) => row.pet_id));
  const { data: pets } = petIds.length
    ? await supabase.from("pets").select("id,pet_name,species").in("id", petIds)
    : { data: [] };
  const petsById = new Map((pets || []).map((pet) => [pet.id, pet]));

  return rows.map((row) => ({
    ...row,
    pet: petsById.get(row.pet_id) || null,
    remainingQuantity: Math.max(0, Number(row.prescribed_quantity) - Number(row.total_quantity_purchased)),
  }));
}
