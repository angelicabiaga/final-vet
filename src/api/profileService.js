// src/api/profileService.js (Expo / React Native)
//
// Profile photo upload for the mobile app. Same bucket, path pattern and
// file rules as the web app's uploadProfileAvatar (src/services/
// profileService.js), so a photo set on either app shows on both.

import * as SecureStore from "expo-secure-store";
import { supabase } from "../config/supabaseClient";
import {
  IMAGE_TOO_LARGE_MESSAGE,
  MAX_IMAGE_BYTES,
  validateImageFile,
} from "../utils/validators";

const SESSION_KEY = "pawcruz_session";
const AVATAR_BUCKET = "profile-avatars";
const EXTENSION_BY_TYPE = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp" };

// ImagePicker assets carry fileName/fileSize, DocumentPicker assets carry
// name/size; both may carry mimeType. Fill the gaps from the file name.
function describeAsset(asset) {
  const uri = asset?.uri || "";
  const name = asset?.fileName || asset?.name || uri.split("/").pop()?.split("?")[0] || "";
  const extension = (name.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
  const guessedType = extension ? `image/${extension === "jpg" ? "jpeg" : extension}` : "";
  const type = String(asset?.mimeType || guessedType).toLowerCase();
  return { uri, name, type, size: Number(asset?.fileSize ?? asset?.size ?? 0) };
}

async function refreshStoredProfile(profile) {
  try {
    const stored = JSON.parse((await SecureStore.getItemAsync(SESSION_KEY)) || "null");
    if (stored?.profile?.id !== profile.id) return;
    stored.profile = { ...stored.profile, ...profile };
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(stored));
  } catch (error) {
    console.warn("Unable to refresh the stored profile after a photo change:", error);
  }
}

// The saved photo, so a change made on the web shows here too.
export async function getProfilePhotoUrl(profileId) {
  if (!profileId) return "";
  const { data, error } = await supabase.from("profiles").select("avatar_url").eq("id", profileId).maybeSingle();
  if (error) throw new Error(`Unable to load your profile photo: ${error.message}`);
  return data?.avatar_url || "";
}

// Uploads a picked photo and saves it as the account's profile photo.
// Returns the new public URL.
export async function uploadProfilePhoto(profileId, asset) {
  if (!profileId) throw new Error("Your login session is incomplete. Please log in again.");
  const file = describeAsset(asset);
  if (!file.uri) throw new Error("No photo was selected.");
  validateImageFile(file);

  const body = await (await fetch(file.uri)).arrayBuffer();
  if (body.byteLength > MAX_IMAGE_BYTES) throw new Error(IMAGE_TOO_LARGE_MESSAGE);

  const contentType = EXTENSION_BY_TYPE[file.type] ? file.type : "image/jpeg";
  const path = `${profileId}/avatar-${Date.now()}.${EXTENSION_BY_TYPE[contentType]}`;
  const { error: uploadError } = await supabase.storage
    .from(AVATAR_BUCKET)
    .upload(path, body, { contentType, upsert: true });
  if (uploadError) throw new Error(`Unable to upload profile photo: ${uploadError.message}`);

  const avatarUrl = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl;
  const updatedAt = new Date().toISOString();
  const { error: updateError } = await supabase
    .from("profiles")
    .update({ avatar_url: avatarUrl, updated_at: updatedAt })
    .eq("id", profileId);
  if (updateError) throw new Error(`Unable to save profile photo: ${updateError.message}`);

  await refreshStoredProfile({ id: profileId, avatar_url: avatarUrl, updated_at: updatedAt });
  return avatarUrl;
}
