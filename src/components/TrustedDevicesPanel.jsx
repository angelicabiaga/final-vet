import React, { useCallback, useEffect, useState } from "react";
import { Laptop, Loader2, MonitorSmartphone, Smartphone, Trash2 } from "lucide-react";
import { listTrustedDevices, revokeTrustedDevice, TRUSTED_DEVICE_DAYS } from "../services/authService";
import { displayDeviceName } from "../utils/deviceName";
import ConfirmDialog from "./ConfirmDialog";

function formatDate(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "Trusted Devices" card in My Profile: readable names + Remove. */
export default function TrustedDevicesPanel({ profile }) {
  const userId = profile?.id;
  const [devices, setDevices] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [removingId, setRemovingId] = useState("");
  const [confirmDevice, setConfirmDevice] = useState(null);

  const load = useCallback(async () => {
    if (!userId) return;
    try {
      setLoadError("");
      setDevices(await listTrustedDevices(userId));
    } catch (error) {
      setLoadError(error.message || "Unable to load your trusted devices.");
      setDevices([]);
    }
  }, [userId]);

  useEffect(() => { load(); }, [load]);

  async function remove(device) {
    setConfirmDevice(null);
    setRemovingId(device.id);
    try {
      await revokeTrustedDevice(userId, device.id);
      await load();
    } catch (error) {
      setLoadError(error.message || "Unable to remove the device.");
    } finally {
      setRemovingId("");
    }
  }

  return (
    <section className="pfPanel tdp">
      <header className="pfPanelHead"><MonitorSmartphone size={18} /> Trusted Devices</header>
      <div className="tdp-body">
        <p className="tdp-intro">
          These devices can log in without email verification for {TRUSTED_DEVICE_DAYS} days.
          To trust a device, check "Trust this device" when you log in on it.
        </p>
        {devices === null ? (
          <p className="tdp-muted"><Loader2 size={15} className="tdp-spin" /> Loading…</p>
        ) : devices.length === 0 ? (
          <p className="tdp-muted">{loadError || "No trusted devices yet."}</p>
        ) : (
          <ul className="tdp-list">
            {devices.map((device) => {
              const name = displayDeviceName(device);
              const phone = /iPhone|Android phone|iPad|tablet/i.test(name);
              return (
                <li key={device.id} className="tdp-row">
                  <span className="tdp-icon">{phone ? <Smartphone size={19} /> : <Laptop size={19} />}</span>
                  <span className="tdp-info">
                    <strong>{name}{device.current && <em className="tdp-this">This device</em>}</strong>
                    <small>
                      {device.location ? `${device.location} · ` : ""}
                      Last used {formatDate(device.lastUsedAt || device.createdAt)} · Trusted until {formatDate(device.expiresAt)}
                    </small>
                  </span>
                  <button type="button" className="tdp-remove" disabled={removingId === device.id} onClick={() => setConfirmDevice(device)} title="Remove trusted device">
                    {removingId === device.id ? <Loader2 size={15} className="tdp-spin" /> : <Trash2 size={15} />} Remove
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {loadError && devices?.length > 0 && <p className="tdp-muted">{loadError}</p>}
      </div>
      <ConfirmDialog
        open={Boolean(confirmDevice)}
        title="Remove trusted device?"
        description={confirmDevice ? `"${displayDeviceName(confirmDevice)}" will need email approval on its next login.` : ""}
        confirmLabel="Remove"
        onConfirm={() => confirmDevice && remove(confirmDevice)}
        onCancel={() => setConfirmDevice(null)}
      />
      <style>{`
        .tdp-body{padding:18px 26px 22px;display:grid;gap:12px}
        .tdp-intro{margin:0;color:#5f7884;font-size:13.5px;line-height:1.55}
        .tdp-muted{margin:0;color:#7b909b;font-size:13.5px;display:flex;align-items:center;gap:7px}
        .tdp-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
        .tdp-row{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid #dcebf2;border-radius:14px;background:#fbfdfe}
        .tdp-icon{width:40px;height:40px;border-radius:11px;display:grid;place-items:center;background:#e7f4fa;color:#2c7fb8;flex-shrink:0}
        .tdp-info{flex:1;min-width:0;display:grid;gap:3px}
        .tdp-info strong{color:#1d3a4a;font-size:14.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .tdp-info small{color:#6f8793;font-size:12.5px}
        .tdp-this{font-style:normal;font-size:11px;font-weight:800;color:#1f8550;background:#e6f7ee;border-radius:999px;padding:2px 8px}
        .tdp-remove{display:inline-flex;align-items:center;gap:6px;border:1px solid #f1d3d0;background:#fff6f5;color:#c0392b;border-radius:10px;padding:8px 12px;font-weight:700;font-size:13px;cursor:pointer;flex-shrink:0}
        .tdp-remove:disabled{opacity:.6;cursor:not-allowed}
        .tdp-spin{animation:tdp-spin 1s linear infinite}
        @keyframes tdp-spin{to{transform:rotate(360deg)}}
        @media(max-width:560px){.tdp-body{padding:16px 18px}.tdp-row{flex-wrap:wrap}.tdp-remove{margin-left:52px}}
      `}</style>
    </section>
  );
}
