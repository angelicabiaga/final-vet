import { supabase } from "../config/supabaseClient";

// Pet owners may message a veterinarian only while that veterinarian is
// assigned to one of their Confirmed appointments. The database enforces the
// same rule (supabase/PET_OWNER_VET_MESSAGING_RESTRICTION.sql); these helpers
// keep the web and mobile apps in step with it and explain a block before
// anything is uploaded or sent.

// SQLSTATE raised by the database triggers when they reject a write.
export const VET_MESSAGING_BLOCKED_CODE = "PCV01";
export const VET_MESSAGING_BLOCKED_MESSAGE =
  "You can only message a veterinarian who is assigned to one of your confirmed appointments.";

const roleOf = (person) =>
  String(person?.role || "").trim().toLowerCase().replace(/\s+/g, "_");

export const isPetOwner = (person) => roleOf(person) === "pet_owner";
export const isVeterinarian = (person) => roleOf(person) === "veterinarian";

export function vetMessagingBlockedError() {
  const error = new Error(VET_MESSAGING_BLOCKED_MESSAGE);
  error.code = VET_MESSAGING_BLOCKED_CODE;
  return error;
}

export function isVetMessagingBlockedError(error) {
  return error?.code === VET_MESSAGING_BLOCKED_CODE;
}

// IDs of the veterinarians assigned to the owner's Confirmed appointments.
export async function getMessageableVeterinarianIds(ownerId) {
  const { data, error } = await supabase
    .from("appointments")
    .select("veterinarian_id")
    .eq("owner_id", ownerId)
    .eq("status", "Confirmed");

  if (error) {
    console.error("Unable to load confirmed appointments for messaging:", error);
    throw new Error("We couldn't check your confirmed appointments. Please try again.");
  }
  return new Set((data || []).map((row) => row.veterinarian_id).filter(Boolean));
}

// For a pet owner, drops the veterinarians they can't message from a contact
// list. Anyone else's list is returned unchanged. If appointments can't be
// read, veterinarians are left out rather than shown and then refused.
export async function filterContactsForOwner(profile, contacts) {
  if (!isPetOwner(profile)) return contacts;
  if (!contacts.some(isVeterinarian)) return contacts;

  let allowedVetIds;
  try {
    allowedVetIds = await getMessageableVeterinarianIds(profile.id);
  } catch {
    allowedVetIds = new Set();
  }
  return contacts.filter(
    (contact) => !isVeterinarian(contact) || allowedVetIds.has(contact.id)
  );
}

// Throws unless a pet owner may message every veterinarian among
// recipientIds. Does nothing for other roles.
export async function assertOwnerCanMessage(profile, recipientIds) {
  if (!isPetOwner(profile)) return;
  const ids = [...new Set((recipientIds || []).filter(Boolean))].filter(
    (id) => id !== profile.id
  );
  if (!ids.length) return;

  const { data: people, error } = await supabase
    .from("profiles")
    .select("id,role")
    .in("id", ids);
  if (error) {
    console.error("Unable to check message recipients:", error);
    throw new Error("We couldn't check who this message is going to. Please try again.");
  }

  const vetIds = (people || []).filter(isVeterinarian).map((person) => person.id);
  if (!vetIds.length) return;

  const allowedVetIds = await getMessageableVeterinarianIds(profile.id);
  if (vetIds.some((id) => !allowedVetIds.has(id))) throw vetMessagingBlockedError();
}

// Same check for an existing conversation: every other participant counts
// as a recipient.
export async function assertOwnerCanMessageConversation(profile, conversationId) {
  if (!isPetOwner(profile)) return;

  const { data, error } = await supabase
    .from("conversation_participants")
    .select("profile_id")
    .eq("conversation_id", conversationId);
  if (error) {
    console.error("Unable to check conversation participants:", error);
    throw new Error("We couldn't check who this message is going to. Please try again.");
  }

  await assertOwnerCanMessage(
    profile,
    (data || []).map((row) => row.profile_id)
  );
}

// Veterinarians in a conversation that a pet owner can't currently message,
// judged against the contacts the owner was offered (which already exclude
// them). Empty for anyone who isn't a pet owner.
export function blockedVeterinariansIn(profile, participants, contacts) {
  if (!isPetOwner(profile)) return [];
  const contactIds = new Set((contacts || []).map((contact) => contact.id));
  return (participants || []).filter(
    (person) =>
      person.id !== profile.id && isVeterinarian(person) && !contactIds.has(person.id)
  );
}
