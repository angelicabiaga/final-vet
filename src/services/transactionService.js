import { supabase } from "../config/supabaseClient";

const TRANSACTION_FIELDS =
  "id,or_number,pet_id,owner_id,medical_record_id,appointment_id,queue_entry_id,staff_id,checkup_fee,items_subtotal,subtotal,discount_amount,total_amount,amount_paid,change_amount,payment_method,payment_status,split_payment_details,notes,paymongo_source_id,paymongo_payment_id,paymongo_checkout_url,created_by,created_at,updated_at";

const TRANSACTION_ITEM_FIELDS =
  "id,transaction_id,inventory_item_id,item_type,item_name,quantity,unit_price,line_total,inventory_transaction_id,prescription_id,created_at";

const PAYMENT_METHODS = [
  "Cash",
  "GCash",
  "Split Payment",
];

function friendly(error, fallback) {
  console.error(fallback, error);

  if (error?.code === "PGRST205" || error?.code === "42P01") {
    return new Error(
      "Transactions are not ready yet. Apply supabase/pos_transaction_history_module.sql first."
    );
  }

  if (error?.message?.includes("Insufficient stock")) {
    return new Error(error.message);
  }

  return new Error(error?.message || fallback);
}

function normalizeCartItem(item) {
  const quantity = Number(item.quantity);
  const unitPrice = Number(item.unit_price ?? item.unitPrice ?? 0);
  const inventoryItemId = item.inventory_item_id || item.inventoryItemId || null;
  const itemType = item.item_type || item.itemType || "Product";
  const deductInventory = item.deduct_inventory ?? item.deductInventory ?? Boolean(inventoryItemId);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error(
      `Enter a valid quantity for ${item.item_name || item.itemName || "the selected item"}.`
    );
  }

  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw new Error(
      `Enter a valid price for ${item.item_name || item.itemName || "the selected item"}.`
    );
  }

  if (deductInventory && !inventoryItemId) {
    throw new Error(
      `${item.item_name || item.itemName || "The selected item"} must be linked to inventory before it can be sold.`
    );
  }

  return {
    inventory_item_id: inventoryItemId,
    item_type: itemType,
    item_name: String(item.item_name || item.itemName || "").trim(),
    quantity,
    unit_price: unitPrice,
    deduct_inventory: Boolean(deductInventory),
    prescription_id: item.prescription_id || item.prescriptionId || null,
  };
}

async function decorateTransactions(rows) {
  const transactionRows = rows || [];
  if (!transactionRows.length) return [];

  // A multi-pet visit shares one queue ticket but the transaction row only
  // carries its first pet -- the rest are linked through queue_entry_pets,
  // so every pet the payment covered can be shown.
  const queueEntryIds = [...new Set(transactionRows.map((row) => row.queue_entry_id).filter(Boolean))];
  const [linksResult, queueResult] = queueEntryIds.length
    ? await Promise.all([
        supabase.from("queue_entry_pets").select("queue_entry_id,pet_id").in("queue_entry_id", queueEntryIds),
        supabase.from("queue_entries").select("id,queue_number").in("id", queueEntryIds),
      ])
    : [{ data: [] }, { data: [] }];
  const linkedPetIdsByEntry = new Map();
  (linksResult.data || []).forEach((link) => {
    const list = linkedPetIdsByEntry.get(link.queue_entry_id) || [];
    list.push(link.pet_id);
    linkedPetIdsByEntry.set(link.queue_entry_id, list);
  });
  const queueNumberById = new Map((queueResult.data || []).map((entry) => [entry.id, entry.queue_number]));
  const transactionPetIds = (row) => [...new Set([row.pet_id, ...(linkedPetIdsByEntry.get(row.queue_entry_id) || [])].filter(Boolean))];

  const petIds = [...new Set(transactionRows.flatMap(transactionPetIds))];
  const profileIds = [
    ...new Set(
      transactionRows
        .flatMap((row) => [row.owner_id, row.staff_id, row.created_by])
        .filter(Boolean)
    ),
  ];

  const [petsResult, profilesResult] = await Promise.all([
    petIds.length
      ? supabase.from("pets").select("id,pet_name,species,owner_id").in("id", petIds)
      : Promise.resolve({ data: [], error: null }),
    profileIds.length
      ? supabase.from("profiles").select("id,full_name").in("id", profileIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (petsResult.error || profilesResult.error) {
    throw friendly(petsResult.error || profilesResult.error, "Unable to load transaction contacts.");
  }

  const petsById = new Map((petsResult.data || []).map((pet) => [pet.id, pet]));
  const profilesById = new Map((profilesResult.data || []).map((profile) => [profile.id, profile]));

  return transactionRows.map((transaction) => ({
    ...transaction,
    pet: petsById.get(transaction.pet_id) || null,
    pets: transactionPetIds(transaction).map((id) => petsById.get(id)).filter(Boolean),
    queue_number: queueNumberById.get(transaction.queue_entry_id) || null,
    owner: profilesById.get(transaction.owner_id) || null,
    cashier: profilesById.get(transaction.staff_id || transaction.created_by) || null,
  }));
}

/**
 * Creates a POS transaction and its audit/inventory records in one database
 * operation. Pending GCash transactions are only deducted when the confirmed
 * PayMongo webhook settles them as Paid.
 */
export async function checkoutTransaction(values, profile) {
  const checkupFee = Number(values.checkupFee ?? 0);
  const discountAmount = Number(values.discountAmount ?? 0);
  const paymentMethod = values.paymentMethod || "Cash";
  const paymentStatus = values.paymentStatus || "Paid";
  const amountPaid = Number(values.amountPaid ?? 0);
  const changeAmount = Number(values.changeAmount ?? 0);

  if (!values.petId || !values.ownerId) {
    throw new Error("Select a pet and owner before completing the transaction.");
  }

  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    throw new Error("Select a supported payment method.");
  }

  if (!Number.isFinite(checkupFee) || checkupFee < 0) {
    throw new Error("Enter a valid checkup fee.");
  }

  if (!Number.isFinite(discountAmount) || discountAmount < 0) {
    throw new Error("Enter a valid discount amount.");
  }

  if (!Number.isFinite(amountPaid) || amountPaid < 0 || !Number.isFinite(changeAmount) || changeAmount < 0) {
    throw new Error("Enter valid payment and change amounts.");
  }

  const items = Array.isArray(values.items) ? values.items.map(normalizeCartItem) : [];
  const { data, error } = await supabase.rpc("pawcruz_checkout_pos_transaction", {
    p_pet_id: values.petId,
    p_owner_id: values.ownerId,
    p_checkup_fee: checkupFee,
    p_items: items,
    p_medical_record_id: values.medicalRecordId || null,
    p_appointment_id: values.appointmentId || null,
    p_staff_id: profile?.id || null,
    p_payment_method: paymentMethod,
    p_payment_status: paymentStatus,
    p_discount_amount: discountAmount,
    p_amount_paid: amountPaid,
    p_change_amount: changeAmount,
    p_split_payment_details: values.splitPaymentDetails || null,
    p_notes: values.notes?.trim() || null,
    p_created_by: profile?.id || null,
    p_queue_entry_id: values.queueEntryId || null,
    p_invoice_kind: values.invoiceKind || "Consultation",
  });

  if (error) throw friendly(error, "Unable to complete the transaction.");
  return data;
}

// Where PayMongo sends the customer's phone after GCash. That phone usually
// isn't the staff computer, so:
//  - it goes to the PUBLIC /gcash-return page (no login needed), and
//  - "localhost" is swapped for the real site, since on a phone "localhost"
//    means the phone itself ("refused to connect"). Set
//    REACT_APP_PUBLIC_SITE_URL to override the site used.
const DEFAULT_PUBLIC_SITE_URL = "https://www.pawcruz.business";
function gcashReturnBaseUrl() {
  const origin = window.location.origin;
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin);
  if (!isLocal) return origin;
  return (process.env.REACT_APP_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).replace(/\/+$/, "");
}

// Backup for the PayMongo webhook: asks PayMongo directly whether this GCash
// QR has been paid, and if so collects it and marks the bill Paid. Called
// every few seconds while the QR is open. Never throws -- a failed check
// just means "try again on the next tick".
export async function checkGcashPayment(transactionId) {
  if (!transactionId) return null;
  try {
    const { data, error } = await supabase.functions.invoke("check-gcash-payment", {
      body: { transactionId },
    });
    if (error) return null;
    return data || null;
  } catch {
    return null;
  }
}

export async function initiateGcashPayment(transactionId, amount) {
  const base = gcashReturnBaseUrl();
  const successUrl = `${base}/gcash-return?tx=${transactionId}&result=success`;
  const failedUrl = `${base}/gcash-return?tx=${transactionId}&result=failed`;
  const { data, error } = await supabase.functions.invoke("create-gcash-source", {
    body: {
      transactionId,
      amount,
      successUrl,
      failedUrl,
      description: "PawCruz checkup & inventory charges",
    },
  });

  if (error) {
    // On a non-2xx reply supabase-js only says "Edge Function returned a
    // non-2xx status code"; the function's real reason (missing PayMongo
    // key, PayMongo's own error, ...) is in the response body.
    let reason = "";
    try {
      const body = await error.context?.json?.();
      reason = body?.error || "";
    } catch {
      // Body wasn't JSON -- fall back to the generic message below.
    }
    console.error("GCash payment could not be started.", error, reason);
    throw new Error(reason ? `GCash could not be started: ${reason}` : "GCash could not be started. Please try again or use another payment method.");
  }
  if (data?.error) throw new Error(`GCash could not be started: ${data.error}`);
  return data;
}

export async function getTransactionById(transactionId) {
  const { data, error } = await supabase
    .from("transactions")
    .select(`${TRANSACTION_FIELDS},transaction_items(${TRANSACTION_ITEM_FIELDS})`)
    .eq("id", transactionId)
    .single();

  if (error) throw friendly(error, "Unable to load the transaction.");
  const [transaction] = await decorateTransactions([data]);
  return transaction;
}

export async function getTransactionAuditTrail(transactionId) {
  const { data, error } = await supabase
    .from("transaction_audit_log")
    .select("id,transaction_id,action,previous_status,next_status:new_status,reason,details,performed_by,created_at")
    .eq("transaction_id", transactionId)
    .order("created_at", { ascending: false });

  // Older clinic databases keep their audit entries in a differently named
  // table. History and receipt details still work when that optional trail is
  // unavailable.
  if (error?.code === "42P01" || error?.code === "PGRST205") return [];
  if (error) throw friendly(error, "Unable to load the transaction audit trail.");

  const actorIds = [...new Set((data || []).map((entry) => entry.performed_by).filter(Boolean))];
  if (!actorIds.length) return data || [];
  const { data: profiles, error: profileError } = await supabase
    .from("profiles")
    .select("id,full_name")
    .in("id", actorIds);
  if (profileError) throw friendly(profileError, "Unable to load audit staff.");
  const profilesById = new Map((profiles || []).map((profile) => [profile.id, profile]));
  return (data || []).map((entry) => ({ ...entry, performer: profilesById.get(entry.performed_by) || null }));
}

/**
 * Every invoice tied to one specific consultation (a queue_entry_id) --
 * normally just one, but a consultation with a partially-purchased
 * prescription can have a primary invoice plus later "Continue Purchase"
 * follow-up invoices, all sharing the same queue_entry_id.
 */
export async function getTransactionsForQueueEntry(queueEntryId) {
  if (!queueEntryId) return [];
  const { data, error } = await supabase
    .from("transactions")
    .select(`${TRANSACTION_FIELDS},transaction_items(${TRANSACTION_ITEM_FIELDS})`)
    .eq("queue_entry_id", queueEntryId)
    .order("created_at", { ascending: true });
  if (error) throw friendly(error, "Unable to load billing for this consultation.");
  return decorateTransactions(data || []);
}

export async function getTransactions({
  from = "",
  to = "",
  paymentMethod = "",
  paymentStatus = "",
  ownerId = "",
  limit = 100,
} = {}) {
  let query = supabase
    .from("transactions")
    .select(`${TRANSACTION_FIELDS},transaction_items(${TRANSACTION_ITEM_FIELDS})`)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (from) query = query.gte("created_at", `${from}T00:00:00`);
  if (to) query = query.lte("created_at", `${to}T23:59:59.999`);
  if (paymentMethod) query = query.eq("payment_method", paymentMethod);
  if (paymentStatus) {
    query = query.eq("payment_status", paymentStatus);
  } else {
    // Default view: only a transaction that's currently "Paid", or that had
    // real money collected against it at some point (amount_paid > 0 --
    // covers Partially Paid, and a Voided transaction that really was paid
    // before being voided), is a completed payment event worth showing
    // here. Everything else -- Unpaid ($0 collected), Pending (a GCash
    // checkout still awaiting payment), or a GCash attempt voided before it
    // was ever paid -- was never a real transaction from the customer's
    // point of view, so it's left out of the default view. Still fully
    // findable via an explicit Payment Status filter (e.g. "Unpaid" for
    // Collect Balance follow-up).
    query = query.or("amount_paid.gt.0,payment_status.eq.Paid");
  }
  if (ownerId) query = query.eq("owner_id", ownerId);

  const { data, error } = await query;
  if (error) throw friendly(error, "Unable to load payment history.");
  return decorateTransactions(data || []);
}

export async function reverseTransaction({ transactionId, reason }, profile) {
  if (!transactionId || !reason?.trim()) {
    throw new Error("A reason is required to void this transaction.");
  }

  const { data, error } = await supabase.rpc("pawcruz_reverse_pos_transaction", {
    p_transaction_id: transactionId,
    p_reason: reason.trim(),
    p_actor_id: profile?.id || null,
  });

  if (error) throw friendly(error, "Unable to void this transaction.");
  return data;
}

// A GCash/Split-GCash checkout that's abandoned without going through the
// QR modal's own Cancel button (tab closed, browser back, page refreshed)
// leaves its transaction row stuck on "Pending" forever -- nothing else
// ever cleans it up. getConsultationForBilling() treats ANY active
// (non-Voided/Cancelled) transaction for a visit as "already billed" and
// zeroes the checkup fee / excludes its items from the cart -- by design,
// so a genuinely in-flight payment can't be double-processed. A truly
// abandoned attempt is indistinguishable from that at a glance, so this
// only cleans up ones older than the GCash QR's own expiry window, never a
// payment that could still be legitimately in progress right now.
const STALE_PENDING_MINUTES = 5;
// A Pending bill that never got a GCash link (PayMongo failed, or the page
// was closed mid-way) can never be paid. Give an in-progress one a minute to
// get its link, then treat it as abandoned too.
const NO_LINK_PENDING_SECONDS = 60;

export async function voidStalePendingTransactions(queueEntryId, profile) {
  if (!queueEntryId) return;
  const now = Date.now();
  const { data: pending } = await supabase
    .from("transactions")
    .select("id,created_at,paymongo_checkout_url")
    .eq("queue_entry_id", queueEntryId)
    .eq("payment_status", "Pending");
  const stale = (pending || []).filter((row) => {
    const ageMs = now - new Date(row.created_at).getTime();
    return ageMs > STALE_PENDING_MINUTES * 60 * 1000
      || (!row.paymongo_checkout_url && ageMs > NO_LINK_PENDING_SECONDS * 1000);
  });
  if (!stale.length) return;
  await Promise.all(stale.map((row) =>
    reverseTransaction({ transactionId: row.id, reason: "Abandoned GCash/Split payment attempt." }, profile).catch(() => {})
  ));
}

// GCash checkout failed or was cancelled on the customer's side. Cancels the
// still-Pending transaction so it never shows as a payment, and (via the
// database trigger) puts the visit back in the Pending Billing Queue. A
// transaction that's no longer Pending is left alone.
export async function cancelPendingGcashTransaction(transactionId, reason) {
  const { error } = await supabase.rpc("pawcruz_cancel_pos_transaction", {
    p_transaction_id: transactionId,
    p_reason: reason,
  });
  if (error) throw friendly(error, "Unable to cancel the GCash payment.");
}

export async function pollTransactionStatus(transactionId, { intervalMs = 2000, timeoutMs = 60000 } = {}) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const transaction = await getTransactionById(transactionId);
    if (["Paid", "Partially Paid", "Cancelled", "Voided"].includes(transaction.payment_status)) return transaction;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return getTransactionById(transactionId);
}

/**
 * Adds a payment to an existing invoice (never creates a new transaction
 * row). The RPC recalculates amount_paid / payment_status and rejects a
 * payment larger than the remaining balance.
 */
export async function collectBalancePayment({ transactionId, amount, paymentMethod }, profile) {
  const amountValue = Number(amount);
  if (!transactionId) throw new Error("A transaction is required to collect a payment.");
  if (!Number.isFinite(amountValue) || amountValue <= 0) throw new Error("Enter a valid payment amount.");

  const { data, error } = await supabase.rpc("pawcruz_collect_balance_payment", {
    p_transaction_id: transactionId,
    p_amount: amountValue,
    p_payment_method: paymentMethod || "Cash",
    p_actor_id: profile?.id || null,
  });

  if (error) throw friendly(error, "Unable to collect this payment.");
  return data;
}

export async function getTransactionPayments(transactionId) {
  const { data, error } = await supabase
    .from("transaction_payments")
    .select("id,transaction_id,amount,payment_method,cashier_id,created_at")
    .eq("transaction_id", transactionId)
    .order("created_at", { ascending: false });
  if (error) throw friendly(error, "Unable to load this invoice's payment history.");

  const cashierIds = [...new Set((data || []).map((row) => row.cashier_id).filter(Boolean))];
  if (!cashierIds.length) return data || [];
  const { data: profiles, error: profileError } = await supabase
    .from("profiles")
    .select("id,full_name")
    .in("id", cashierIds);
  if (profileError) throw friendly(profileError, "Unable to load cashier names.");
  const profilesById = new Map((profiles || []).map((profile) => [profile.id, profile]));
  return (data || []).map((row) => ({ ...row, cashier: profilesById.get(row.cashier_id) || null }));
}

let transactionsChannelSeq = 0;
export function subscribeToTransactions(callback) {
  // The counter guarantees a unique channel name even when two callers
  // mount in the same tick (e.g. AppShell's Transactions badge and
  // TransactionManagement's own subscription both mounting on the
  // Transactions page) -- Date.now() alone is only millisecond-precision,
  // and supabase-js reuses a channel by name, which throws if a second
  // .on() lands on a channel the first caller already .subscribe()'d.
  const channel = supabase.channel(`transactions-${Date.now()}-${++transactionsChannelSeq}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "transactions" }, callback)
    .subscribe();
  return () => { supabase.removeChannel(channel); };
}
