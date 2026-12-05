import { supabase } from "../config/supabaseClient";

// Optional clinical photos on a medical record (e.g. skin condition before
// and after treatment). The list of photos lives in the record's own
// template_data.photos (so every existing save path -- Save as Draft,
// switching templates, Complete -- saves them with no extra step); the image
// files live in a PRIVATE storage bucket and are only ever shown through
// short-lived signed links, never a public URL.
//   template_data.photos = [{ path, caption, uploadedAt, uploadedBy }]

export const RECORD_PHOTO_BUCKET = "medical-record-photos";
export const MAX_PHOTOS_PER_RECORD = 5;

const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
const MAX_DIMENSION = 1600;
const JPEG_QUALITY = 0.82;
const SIGNED_URL_SECONDS = 60 * 60;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`"${file.name}" could not be read. Use a JPG, PNG, or WEBP photo.`));
    };
    image.src = url;
  });
}

// Phone photos are often 5-10 MB. Shrink to at most 1600px on the long side
// and re-encode as JPEG (~200-500 KB) before upload, to save storage.
export async function compressPhoto(file) {
  if (!file?.type?.startsWith("image/")) {
    throw new Error(`"${file?.name || "This file"}" is not a photo.`);
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error(`"${file.name}" is larger than 15 MB.`);
  }
  const image = await loadImage(file);
  const scale = Math.min(1, MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  if (!blob) throw new Error(`"${file.name}" could not be processed.`);
  return blob;
}

export async function uploadRecordPhoto(file, { petId, profileId }) {
  if (!petId) throw new Error("Choose a pet before adding photos.");
  const blob = await compressPhoto(file);
  const random = Math.random().toString(36).slice(2, 10);
  const path = `${petId}/${Date.now()}-${random}.jpg`;
  const { error } = await supabase.storage
    .from(RECORD_PHOTO_BUCKET)
    .upload(path, blob, { contentType: "image/jpeg", cacheControl: "3600", upsert: false });
  if (error) {
    if (/bucket not found/i.test(error.message || "")) {
      throw new Error("Photo storage is not set up yet. Run supabase/MEDICAL_RECORD_PHOTOS.sql in Supabase first.");
    }
    throw new Error(`Unable to upload the photo: ${error.message}`);
  }
  return {
    path,
    caption: "",
    uploadedAt: new Date().toISOString(),
    uploadedBy: profileId || null,
  };
}

// Temporary view links for a set of stored photo paths: { [path]: url }.
export async function getRecordPhotoUrls(paths) {
  const unique = [...new Set((paths || []).filter(Boolean))];
  if (!unique.length) return {};
  const { data, error } = await supabase.storage
    .from(RECORD_PHOTO_BUCKET)
    .createSignedUrls(unique, SIGNED_URL_SECONDS);
  if (error) throw new Error(`Unable to load photos: ${error.message}`);
  const urls = {};
  (data || []).forEach((row) => { if (row?.signedUrl && row.path) urls[row.path] = row.signedUrl; });
  return urls;
}

export function photosOf(record) {
  const list = record?.template_data?.photos ?? record?.templateData?.photos;
  return Array.isArray(list) ? list.filter((photo) => photo?.path) : [];
}
