// Turns a browser's user agent into a name people recognize, like
// "Chrome on Windows" or "Safari on iPhone", for trusted devices and
// login approval requests.

function browserOf(ua, isBrave) {
  if (isBrave) return "Brave";
  if (/Edg(e|A|iOS)?\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/SamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/CriOS\//.test(ua)) return "Chrome";
  if (/Chrome\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "Browser";
}

function systemOf(ua) {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) {
    // e.g. "Android 13; SM-A546E" -> "Android phone (SM-A546E)"
    const model = (ua.match(/Android [\d.]+; ([^;)]+)\)/) || [])[1];
    const cleanModel = model && !/^(K|wv|Linux)$/i.test(model.trim()) ? model.trim() : "";
    const kind = /Mobile/.test(ua) ? "Android phone" : "Android tablet";
    return cleanModel ? `${kind} (${cleanModel})` : kind;
  }
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
  if (/Linux/.test(ua)) return "Linux";
  return "";
}

export function deviceNameFromUserAgent(userAgent, { isBrave = false } = {}) {
  const ua = String(userAgent || "");
  if (!ua) return "Unknown device";
  const browser = browserOf(ua, isBrave);
  const system = systemOf(ua);
  return system ? `${browser} on ${system}` : browser;
}

/** Name of the device this page is running on. */
export function currentDeviceName() {
  if (typeof navigator === "undefined") return "Unknown device";
  return deviceNameFromUserAgent(navigator.userAgent, { isBrave: Boolean(navigator.brave) });
}

/** Saved name if there is one, otherwise worked out from the user agent. */
export function displayDeviceName(device) {
  return device?.name || device?.device_name || deviceNameFromUserAgent(device?.userAgent || device?.user_agent);
}
