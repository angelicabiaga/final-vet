import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import QRCode from "qrcode";
import {
  ArrowLeft,
  Banknote,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  Eye,
  Loader2,
  Minus,
  PackageSearch,
  Pill,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingCart,
  Stethoscope,
  Trash2,
  TriangleAlert,
  Wallet,
  X,
} from "lucide-react";

import AppShell from "../../components/AppShell";
import ConfirmDialog from "../../components/ConfirmDialog";
import PrintPreviewModal from "../../components/PrintPreviewModal";
import usePrintPreview from "../../hooks/usePrintPreview";
import { getInventoryItems, getInventoryItemsByIds } from "../../services/inventoryService";
import { getActiveVeterinarians } from "../../services/medicalRecordService";
import { downloadPrescriptionNoticePdf } from "../../utils/invoicePdf";
import { formatDateTime12h } from "../../utils/timeFormat";
import { focusFirstInvalidField, invalidClass } from "../../utils/formValidation";
import { withDrTitle } from "../../utils/vetName";
import {
  getConsultationForBilling,
  getOutstandingPrescriptions,
  getOwnerOutstandingBalance,
  getPendingBillingQueue,
  getPrescriptionForFollowUp,
  getPrescriptionsByIds,
  getPrescriptionElsewhereLog,
  getPrescriptionsForConsultation,
  markPrescriptionElsewhere,
  prescriptionKey,
  startBillingProcessing,
  subscribeToPendingBilling,
  subscribeToPrescriptions,
  syncPrescriptions,
} from "../../services/billingService";
import {
  checkGcashPayment,
  checkoutTransaction,
  collectBalancePayment,
  getTransactionAuditTrail,
  getTransactionById,
  getTransactionPayments,
  getTransactions,
  getTransactionsForQueueEntry,
  initiateGcashPayment,
  pollTransactionStatus,
  reverseTransaction,
  subscribeToTransactions,
  voidStalePendingTransactions,
} from "../../services/transactionService";
import { pageItems, PAGE_GAP_STYLE } from "../../utils/pagination";
import DateInput from "../../components/ui/DateInput";

const GCASH_EXPIRY_SECONDS = 5 * 60;
const PAYMENT_METHODS = ["Cash", "GCash", "Split Payment"];
const PAYMENT_STATUSES = ["", "Unpaid", "Paid", "Voided", "Purchasing Elsewhere"];
const HISTORY_PAGE_SIZE = 15;

// Prices are VAT-inclusive (12% Philippine VAT), so the total never changes:
// VATable sales = total / 1.12 and VAT = total - VATable sales.
const VAT_RATE = 0.12;
function vatBreakdown(total) {
  const amount = Number(total || 0);
  const vatableSales = Math.round((amount / (1 + VAT_RATE)) * 100) / 100;
  return { vatableSales, vat: Math.round((amount - vatableSales) * 100) / 100 };
}

function money(value) {
  return Number(value || 0).toLocaleString("en-PH", {
    style: "currency",
    currency: "PHP",
  });
}

function formatDateTime(value) {
  return value ? formatDateTime12h(value) : "—";
}

// Anything the vet dispenses/administers with a meaningful purchase
// quantity is treated as "Medicine" so it gets prescription tracking and an
// adjustable quantity at POS -- only lab tests (one-time services, no
// partial-purchase concept) and unrecognized categories stay out of it.
function guessItemType(inventoryItem) {
  const haystack = `${inventoryItem.category || ""} ${inventoryItem.item_name || ""}`.toLowerCase();
  if (haystack.includes("test") || haystack.includes("lab") || haystack.includes("diagnostic")) return "Test";
  if (
    haystack.includes("medic") || haystack.includes("drug") || haystack.includes("vaccine") ||
    haystack.includes("antibiotic") || haystack.includes("supplement") || haystack.includes("parasite") ||
    haystack.includes("inflammat") || haystack.includes("eye drop") || haystack.includes("ear drop") ||
    haystack.includes("injection") || haystack.includes("ointment") || haystack.includes("tablet") ||
    haystack.includes("capsule") || haystack.includes("syrup")
  ) return "Medicine";
  return "Product";
}

function statusClass(status) {
  return String(status || "Unpaid").toLowerCase().replace(/\s+/g, "-");
}

// The stored value stays "Purchasing Elsewhere" (the pet owner side and old
// records use it); the POS only shows it as "Void".
const STATUS_LABELS = { "Purchasing Elsewhere": "Void" };
function statusLabel(status) {
  return STATUS_LABELS[status] || status || "Unpaid";
}

function StatusPill({ status }) {
  return <span className={`payment-status status-${statusClass(status)}`}>{statusLabel(status)}</span>;
}

// Every pet a transaction paid for -- a multi-pet visit shares one queue
// ticket, so its one payment covers all of them.
function transactionPetNames(transaction) {
  const pets = transaction?.pets?.length ? transaction.pets : [transaction?.pet].filter(Boolean);
  return pets.map((pet) => pet.pet_name).filter(Boolean);
}

function remainingBalance(transaction) {
  return Math.max(0, Number(transaction?.total_amount || 0) - Number(transaction?.amount_paid || 0));
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function receiptRows(transaction) {
  const serviceRows = Number(transaction.checkup_fee || 0) > 0
    ? [{ id: "checkup", item_name: "Checkup / consultation service", quantity: 1, unit_price: transaction.checkup_fee, line_total: transaction.checkup_fee }]
    : [];
  return [...serviceRows, ...(transaction.transaction_items || [])];
}

// Pure HTML builder -- no window.open/print here. The caller shows this
// inside the shared PrintPreviewModal so the user reviews the invoice
// before printing, instead of a print dialog firing immediately.
function buildReceiptHtml(transaction) {
  const rows = receiptRows(transaction).map((item) => `
    <tr><td>${escapeHtml(item.item_name)} × ${escapeHtml(item.quantity)}</td><td>${escapeHtml(money(item.line_total))}</td></tr>
  `).join("");
  // Discount is only ever shown for older transactions that already carry a
  // stored discount_amount from before this feature was removed -- new
  // transactions always have 0, so the line never appears for them.
  const hasDiscount = Number(transaction.discount_amount) > 0;
  const discountRow = hasDiscount ? `<div class="row"><span>Discount</span><span>-${escapeHtml(money(transaction.discount_amount))}</span></div>` : "";
  const receiptVat = vatBreakdown(transaction.total_amount);
  const vatRows = `<div class="row muted"><span>VATable sales</span><span>${escapeHtml(money(receiptVat.vatableSales))}</span></div><div class="row muted"><span>VAT (12%)</span><span>${escapeHtml(money(receiptVat.vat))}</span></div>`;
  const balance = remainingBalance(transaction);
  const balanceRow = balance > 0 ? `<div class="row balance"><span>Remaining Balance</span><span>${escapeHtml(money(balance))}</span></div>` : "";
  const splitRows = transaction.payment_method === "Split Payment" && transaction.split_payment_details
    ? Object.entries(transaction.split_payment_details)
      .filter(([, value]) => Number(value) > 0)
      .map(([method, value]) => `<div class="row split"><span>${escapeHtml(method)} portion</span><span>${escapeHtml(money(value))}</span></div>`)
      .join("")
    : "";
  return `<!doctype html><html><head><title>Invoice ${escapeHtml(transaction.or_number)}</title><style>@page{size:A4;margin:16mm}body{font-family:Arial,sans-serif;color:#1e313a;margin:28px}.center{text-align:center}.muted{color:#617681;font-size:12px}table{width:100%;border-collapse:collapse;margin:18px 0}td{padding:8px 0;border-bottom:1px dashed #bfd0d7}td:last-child{text-align:right;white-space:nowrap}.total{font-size:18px;font-weight:700}.row{display:flex;justify-content:space-between;padding:5px 0}.row.balance{font-weight:700;color:#b0620a}.row.split{padding-left:14px;color:#536b78;font-size:13.5px}</style></head><body><div class="center"><h2>PawCruz Veterinary Clinic</h2><p class="muted">Official POS Invoice</p><strong>${escapeHtml(transaction.or_number || transaction.id)}</strong><p class="muted">${escapeHtml(formatDateTime(transaction.created_at))}</p></div><div class="row"><span>Pet owner</span><b>${escapeHtml(transaction.owner?.full_name || "—")}</b></div><div class="row"><span>${transactionPetNames(transaction).length > 1 ? "Pets" : "Pet"}</span><b>${escapeHtml(transactionPetNames(transaction).join(", ") || "—")}</b></div>${transactionPetNames(transaction).length > 1 && transaction.queue_number ? `<div class="row"><span>Shared queue ticket</span><b>${escapeHtml(transaction.queue_number)}</b></div>` : ""}<div class="row"><span>Cashier</span><b>${escapeHtml(transaction.cashier?.full_name || "—")}</b></div><table>${rows}</table>${discountRow}${vatRows}<div class="row total"><span>Total</span><span>${escapeHtml(money(transaction.total_amount))}</span></div><div class="row"><span>Amount paid</span><span>${escapeHtml(money(transaction.amount_paid))}</span></div><div class="row"><span>Change</span><span>${escapeHtml(money(transaction.change_amount))}</span></div>${balanceRow}<div class="row"><span>Method</span><span>${escapeHtml(transaction.payment_method)}</span></div>${splitRows}<p class="center muted">Status: ${escapeHtml(transaction.payment_status)}</p></body></html>`;
}

const styles = `
      .pos-grid,.history-module,.billing-queue-module{width:100%;max-width:1280px;box-sizing:border-box;margin-left:auto;margin-right:auto}.card,.history-module{background:#fff;border-radius:16px;padding:20px;box-shadow:0 8px 24px rgba(47,117,150,.09)}.card h2,.history-heading h2{display:flex;align-items:center;gap:9px;margin:0 0 14px;color:#213944;font-size:23px}.pos-card-head{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:14px}.pos-card-head h2{margin:0}.pos-back-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid #cfe4ed;background:#fff;color:#536b78;border-radius:10px;padding:9px 14px;font-size:14px;font-weight:700;cursor:pointer;white-space:nowrap}.pos-back-btn:hover{background:#f5f9fb;border-color:#b8d2dc}.field-label{display:flex;align-items:center;gap:6px;font-size:15px;font-weight:700;color:#536b78;text-transform:uppercase;letter-spacing:.45px;margin:14px 0 6px}.search-box,.history-search{display:flex;align-items:center;gap:10px;border:1px solid #dbe7ec;border-radius:12px;padding:13px 14px;background:#f8fbfc}.search-box input,.history-search input{border:0;background:transparent;outline:0;width:100%;font-size:17px;color:#213944}.search-box input::placeholder,.history-search input::placeholder,.notes-input::placeholder{font-size:17px;color:#80929b;opacity:1}.results-list{margin-top:8px;border:1px solid #eef3f5;border-radius:12px;overflow:hidden}.result-row{display:flex;justify-content:space-between;gap:16px;width:100%;padding:13px 14px;background:#fff;border:0;border-bottom:1px solid #f2f6f8;cursor:pointer;text-align:left;font-size:16px}.result-row:last-child{border-bottom:0}.result-row:hover{background:#f5fbfd}.result-row:disabled{opacity:.45;cursor:not-allowed}.results-empty{padding:14px 10px;color:#71858f;font-size:16px;display:flex;align-items:center;gap:8px}.cart-empty{border:1px dashed #dbe7ec;border-radius:12px;justify-content:center}.muted{color:#71858f;font-size:14px}.selected-pet{display:flex;justify-content:space-between;align-items:center;border:1px solid #dbe7ec;border-radius:12px;padding:15px;background:#f5fbfd;font-size:17px}.selected-pet span{display:block;color:#6F7F88;font-size:14px;margin-top:3px}.link-btn{display:flex;align-items:center;gap:5px;background:none;border:0;color:#318fbe;cursor:pointer;font-size:15px}.history-table-wrap{overflow-x:auto}.cart-grid{display:flex;flex-direction:column;margin-top:6px;font-size:16px}.cart-grid-row{display:grid;grid-template-columns:minmax(0,2fr) 84px 190px 116px 116px 108px;align-items:center;gap:10px;padding:8px;border-top:1px solid #f2f6f8}.cart-grid-row>*{min-width:0}.cart-grid-row.cart-grid-header{border-top:0;color:#536b78;font-size:13px;text-transform:uppercase;font-weight:700;padding:7px 8px}.cart-cell-price,.cart-cell-total{white-space:nowrap;font-variant-numeric:tabular-nums}.cart-cell-action{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap}.qty-cell{display:flex;flex-direction:column;align-items:flex-start;gap:5px;min-width:0}.qty-stepper{display:flex;flex-direction:row;flex-wrap:nowrap;align-items:center;gap:8px;width:178px;max-width:100%}.qty-limit-note{display:block;margin-top:4px;color:#b45309;font-size:12px;font-weight:700;line-height:1.35}.history-table td.history-pet-cell{white-space:normal;overflow:hidden;padding-right:14px}.history-pet-names{display:block;overflow-wrap:anywhere}.skip-toggle{display:flex;align-items:center;gap:5px;font-size:12px;color:#71858f;font-weight:700;cursor:pointer;white-space:nowrap}.skip-toggle input{width:auto!important;accent-color:#318fbe;cursor:pointer}.qty-stepper button{flex:0 0 auto;border:1px solid #dbe7ec;background:#fff;border-radius:8px;width:40px;height:40px;padding:0;display:flex;align-items:center;justify-content:center;cursor:pointer}.qty-stepper input{flex:1 1 auto;min-width:70px;max-width:90px;box-sizing:border-box;height:40px;text-align:center;padding:0 4px;border:1px solid #dbe7ec;border-radius:8px;font-size:15px}.icon-btn{border:0;background:none;color:#bf4b42;cursor:pointer}.locked-items{display:flex;flex-direction:column;gap:8px;border:1px solid #dbe7ec;border-radius:12px;padding:12px 14px;background:#f5fbfd}.locked-item{display:flex;justify-content:space-between;gap:12px;font-size:16px;color:#213944;font-weight:700}.locked-badge{display:inline-block;padding:5px 9px;border-radius:999px;background:#eaf6fb;color:#21697f;font-size:12px;font-weight:800;white-space:nowrap;margin-left:6px}.extra-items-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:21px 0 8px}.extra-items-row .field-label{margin:0}.add-toggle-btn{display:flex;align-items:center;gap:6px;border:1px solid #cfe4ed;border-radius:10px;padding:8px 13px;background:#fff;color:#257fa9;font-weight:700;cursor:pointer;white-space:nowrap}.add-toggle-btn:disabled{opacity:.5;cursor:not-allowed}.fee-row{display:grid;grid-template-columns:1fr 1fr;gap:18px}.fee-row .field-label{margin-top:8px}.field-label.cart-section-label{margin-top:8px}.field-label.notes-section-label{margin-top:8px}.toggle-label{cursor:pointer}.inline-checkbox{width:auto!important;accent-color:#318fbe;cursor:pointer}.fee-off-note{display:block;margin-top:5px}input:disabled{background:#f2f6f8;color:#9fb0b8;cursor:not-allowed}input.fee-disabled{background:#e9eef1!important;color:#9aa8b0!important;border-color:#dce4e8!important}input[type=number],input[type=text],select,textarea{width:100%;box-sizing:border-box;border:1px solid #dbe7ec;border-radius:10px;padding:11px 12px;font-size:17px;color:#213944;background:#fff}.split-payment-form{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;padding:14px;border:1px solid #dbe7ec;border-radius:12px;background:#f8fbfc;margin-top:12px}.split-payment-form label,.payment-amount-row label{display:grid;gap:7px;color:#536b78;font-size:15px;font-weight:700}.split-payment-form p{grid-column:1/-1;margin:0;color:#536b78;font-size:16px}.online-payment-note{display:flex;align-items:center;gap:8px;margin-top:17px;padding:14px;border-radius:12px;background:#edfaff;color:#286f91;font-size:16px}.payment-amount-row{display:grid;grid-template-columns:1fr 1fr;align-items:end;gap:18px;margin-top:17px}.payment-amount-row>div{padding:11px 12px;border:1px solid #dbe7ec;border-radius:10px;min-height:24px;display:flex;justify-content:space-between;align-items:center;color:#536b78;font-size:16px}.payment-amount-row strong{color:#213944;font-size:19px}.notes-input{margin-top:6px;min-height:80px;resize:vertical}.totals{margin-top:14px;border-top:1px solid #eef3f5;padding-top:10px;max-width:520px;margin-left:auto}.totals div{display:flex;justify-content:space-between;font-size:16px;color:#536b78;padding:5px 0}.grand-total{font-size:21px!important;color:#267fa8!important;font-weight:800}.checkout-btn,.receipt-print{margin-top:20px;width:100%;display:flex;align-items:center;justify-content:center;gap:9px;background:linear-gradient(135deg,#318fbe,#2c5c74);color:#fff;border:0;border-radius:12px;padding:15px;font-size:17px;font-weight:700;cursor:pointer}.checkout-btn:disabled{opacity:.6;cursor:wait}.history-module{margin-top:16px}.history-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;margin-bottom:14px}.history-heading h2{margin:0;font-size:24px}.history-heading p{margin:6px 0 0;color:#627985;font-size:16px}.history-heading-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.new-transaction-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;border:0;background:linear-gradient(135deg,#318fbe,#2c5c74);color:#fff;border-radius:10px;padding:11px 15px;font-size:15px;font-weight:700;cursor:pointer;white-space:nowrap}.history-refresh,.table-action{display:inline-flex;align-items:center;justify-content:center;gap:7px;border:1px solid #c7e4ef;background:#effaff;color:#247fa8;border-radius:10px;padding:11px 13px;font-size:15px;font-weight:700;cursor:pointer}.history-refresh:disabled{opacity:.6;cursor:wait}.history-filters{display:grid;grid-template-columns:2.4fr repeat(4,1fr);gap:10px;padding:14px;border-radius:14px;background:#f8fbfc;border:1px solid #edf3f5}.history-filters>label:not(.history-search){display:grid;gap:6px;color:#536b78;font-size:13px;font-weight:800;text-transform:uppercase}.history-filters input,.history-filters select{font-size:15px;padding:10px}.history-search{padding:9px 11px}.history-search input{font-size:15px}.history-error{margin-top:15px;padding:13px 15px;border-radius:10px;background:#fff0f0;color:#a33c3c;font-size:16px}.history-table{width:100%;min-width:1020px;table-layout:fixed;border-collapse:collapse;margin-top:18px;font-size:15px}.history-table th{padding:12px 13px;text-align:left;color:#536b78;font-size:12px;text-transform:uppercase;letter-spacing:.4px;border-bottom:1px solid #dce9ed}.history-table td{padding:14px 13px;color:#334f5d;border-bottom:1px solid #edf3f5;vertical-align:middle;line-height:1.45;white-space:nowrap}.history-table tbody tr:last-child td{border-bottom:0}.or-number{font-weight:800;color:#287ea5!important;white-space:nowrap}.amount-cell{font-weight:800;white-space:nowrap;color:#213944!important}.payment-status{display:inline-block;padding:5px 10px;border-radius:999px;font-size:13px;font-weight:800;white-space:nowrap}.status-paid{background:#e6f7ee;color:#1f8550}.status-pending{background:#fff6e0;color:#9a7000}.status-voided,.status-cancelled{background:#fbe9e9;color:#b33d35}.row-actions{display:flex;gap:7px;flex-wrap:wrap}.table-action{padding:7px 9px;font-size:13px;white-space:nowrap}.action-details{background:#e7f0ff!important;border-color:#c3d7fb!important;color:#2c5ab5!important}.action-details:hover{background:#d9e6ff!important}.action-reprint{background:#eef4f0!important;border-color:#cfe0d5!important;color:#3d7a55!important}.action-reprint:hover{background:#e0ede4!important}.table-message{text-align:center!important;padding:35px!important;color:#71858f!important;font-size:16px!important}.history-summary{margin-top:16px;color:#536b78;font-size:14px;font-weight:700}.history-pagination{display:flex;align-items:center;justify-content:center;gap:14px;margin-top:20px;padding-top:18px;border-top:1px solid #edf3f6}.page-nav{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;flex-shrink:0;border:1px solid #cfe4ed;border-radius:50%;background:#fff;color:#2b6f8f;cursor:pointer}.page-nav:hover:not(:disabled){background:#eaf6fb;border-color:#a9dff0}.page-nav:disabled{cursor:not-allowed;opacity:.4}.history-pagination-pages{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center}.history-pagination-pages button{min-width:40px;min-height:40px;border:1px solid transparent;border-radius:10px;background:transparent;color:#536b78;font-weight:700;font-size:15px;cursor:pointer}.history-pagination-pages button:hover{background:#eaf6fb}.history-pagination-pages button.active{border-color:#318fbe;background:#318fbe;color:#fff}.receipt-overlay{position:fixed;inset:0;background:rgba(20,40,50,.5);display:flex;align-items:center;justify-content:center;z-index:500;padding:20px}.receipt-card,.gcash-modal,.transaction-detail-card,.reversal-card,.balance-card{background:#fff;border-radius:16px;padding:18px;position:relative;box-shadow:0 18px 44px rgba(16,50,67,.24)}.receipt-card{width:min(390px,100%)}.receipt-close,.detail-close{position:absolute;right:14px;top:14px}.receipt-card h2{margin:0 0 8px;color:#213944}.receipt-or{color:#267fa8;font-size:17px}.receipt-line{display:flex;justify-content:space-between;gap:15px;font-size:16px;padding:8px 0;border-bottom:1px dashed #eef3f5}.receipt-total{font-weight:800;color:#267fa8;font-size:19px;border-bottom:0}.receipt-balance{font-weight:800;color:#b0620a}.receipt-print{margin-top:16px;padding:12px;font-size:15px}.receipt-redirect{text-align:center;color:#536b78;font-size:14px;font-weight:600;margin:17px 0 0}.gcash-modal{width:min(400px,100%);text-align:center;display:flex;flex-direction:column;align-items:center;padding:0;overflow:hidden}.gcash-modal-header{width:100%;box-sizing:border-box;display:flex;justify-content:space-between;align-items:center;padding:16px 20px;background:linear-gradient(135deg,#0057b8,#0091d5);color:#fff}.gcash-badge{display:inline-flex;align-items:center;gap:8px;font-weight:800;font-size:16px;letter-spacing:.2px}.gcash-close{color:#fff!important;background:rgba(255,255,255,.18)!important;border-radius:8px;padding:6px}.gcash-close:hover{background:rgba(255,255,255,.3)!important}.gcash-amount{margin:20px 0 2px;display:grid;gap:4px;justify-items:center}.gcash-amount span{color:#71858f;font-size:12px;text-transform:uppercase;letter-spacing:.5px;font-weight:800}.gcash-amount strong{font-size:30px;color:#213944;font-weight:800;line-height:1.1}.gcash-amount small{color:#9fb0b8;font-size:12.5px;font-weight:700}.gcash-instruction{margin:10px 0 16px;color:#536b78;font-size:14.5px;padding:0 24px}.gcash-qr-frame{width:216px;height:216px;box-sizing:border-box;padding:12px;background:#fff;border:1.5px solid #cfe6f5;border-radius:16px;box-shadow:0 8px 20px rgba(0,114,206,.14)}.gcash-qr{width:100%;height:100%;display:block;border-radius:6px}.gcash-timer{width:100%;box-sizing:border-box;padding:0 28px;margin:18px 0 4px;display:grid;gap:9px}.gcash-timer-track{width:100%;height:5px;border-radius:99px;background:#e9f2f8;overflow:hidden}.gcash-timer-fill{height:100%;background:linear-gradient(90deg,#0057b8,#0091d5);border-radius:99px;transition:width 1s linear}.gcash-timer span{display:flex;align-items:center;justify-content:center;gap:7px;font-size:13.5px;color:#318fbe;font-weight:700}.gcash-cancel{margin:8px 0 20px;color:#71858f}.gcash-result{padding:28px 26px 24px;display:flex;flex-direction:column;align-items:center;gap:12px}.gcash-result-icon{width:54px;height:54px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#fbe9e9;color:#b33d35}.gcash-status-text{font-size:15px;margin:0 0 6px;color:#536b78}.gcash-status-text.err{color:#b33d35}.transaction-detail-card{width:min(1180px,96vw);max-height:94vh;overflow:auto}.detail-top{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;padding-right:32px}.detail-eyebrow{color:#647b87;text-transform:uppercase;letter-spacing:.5px;font-size:13px;font-weight:800}.detail-top h2{margin:3px 0;color:#213944}.detail-top p{margin:0;color:#71858f}.detail-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}.detail-grid>div{display:grid;gap:4px;padding:12px;border:1px solid #e4eff3;border-radius:11px;background:#fbfeff}.detail-grid span,.detail-totals span:first-child{color:#647b87;font-size:13px;text-transform:uppercase;font-weight:700}.detail-grid strong{color:#213944;font-size:16px}.detail-items h3,.audit-trail h3{margin:18px 0 9px;color:#213944;font-size:17px}.detail-item{display:grid;grid-template-columns:1fr auto auto;gap:12px;align-items:center;padding:11px 0;border-top:1px solid #eef3f5}.detail-item span{display:grid;gap:3px}.detail-item small{color:#71858f;font-size:13px}.detail-totals{margin-top:16px;border-top:1px solid #dce9ed;padding-top:10px;margin-left:auto;max-width:400px}.detail-totals div{display:flex;justify-content:space-between;padding:5px 0;color:#415a66;font-size:16px}.detail-totals strong{color:#267fa8;font-size:19px}.split-breakdown{margin-top:10px;padding-top:10px}.split-breakdown-label{color:#647b87;font-size:12.5px;text-transform:uppercase;font-weight:700;letter-spacing:.3px;margin-bottom:2px}.split-summary,.detail-note{margin-top:16px;padding:12px;border-radius:10px;background:#f7fbfd;color:#536b78;display:flex;gap:9px;flex-wrap:wrap}.audit-trail{margin-top:18px;border-top:1px solid #e5eef1}.audit-trail p{margin:7px 0;color:#5e7480;font-size:14px}.detail-actions{display:flex;gap:9px;flex-wrap:wrap;margin-top:20px}.detail-actions button{width:auto;margin:0;padding:11px 13px;font-size:14px}.void-button{border:0;border-radius:10px;display:inline-flex;align-items:center;gap:7px;color:#fff;font-weight:700;cursor:pointer;background:#b33d35}.reversal-card{width:min(420px,100%)}.reversal-card h2{margin:0;color:#213944}.reversal-card p{color:#71858f}.reversal-card label{display:grid;gap:7px;color:#536b78;font-weight:700}.reversal-card textarea{min-height:100px;margin-bottom:15px}.reversal-card>div:last-child{display:flex;gap:10px}.modal-cancel,.modal-confirm{flex:1;border-radius:10px;padding:11px;border:0;font-size:15px;font-weight:700;cursor:pointer}.modal-cancel{background:#eff4f6;color:#536b78}.modal-confirm{background:#b33d35;color:#fff}.modal-confirm:disabled{opacity:.55;cursor:not-allowed}.spin{animation:spin 1s linear infinite}@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}.pending-billing-module{margin-bottom:16px}.pending-billing-heading{display:flex;align-items:center;flex-wrap:wrap;gap:14px;margin-bottom:14px}.pending-billing-heading>div:first-child{flex:1;min-width:220px}.pending-billing-heading h2{margin:0;font-size:24px;display:flex;align-items:center;gap:10px;color:#213944}.pending-billing-heading p{margin:6px 0 0;color:#627985;font-size:16px}.pending-billing-table{width:100%;min-width:900px;border-collapse:collapse;margin-top:10px;font-size:15px}.pending-billing-table th{padding:12px 13px;text-align:left;color:#536b78;font-size:12px;text-transform:uppercase;letter-spacing:.4px;border-bottom:1px solid #dce9ed}.pending-billing-table td{padding:14px 13px;color:#334f5d;border-bottom:1px solid #edf3f5;vertical-align:top}.pending-billing-table tbody tr:last-child td{border-bottom:0}.rank-cell{font-weight:800;color:#318fbe;text-align:center;width:36px}.status-pending-billing{background:#fff6e0;color:#9a7000}.status-processing{background:#e7f0ff;color:#2c5ab5}.process-payment-btn{display:inline-flex;align-items:center;gap:7px;border:0;border-radius:10px;padding:10px 14px;font-size:14px;font-weight:700;cursor:pointer;color:#fff;background:linear-gradient(135deg,#318fbe,#2c5c74);white-space:nowrap}.process-payment-btn:hover{opacity:.92}.consult-summary{display:grid;grid-template-columns:1fr 1fr;gap:12px;border:1px solid #dbe7ec;border-radius:12px;padding:15px;background:#f5fbfd}.consult-summary-row{display:flex;flex-direction:column;gap:3px;font-size:15px}.consult-summary-row span{color:#6F7F88;font-size:13px;text-transform:uppercase;letter-spacing:.3px}.consult-notes{display:grid;gap:14px;margin:21px 0 8px;padding:15px;border:1px solid #dbe7ec;border-radius:12px;background:#fbfeff}.consult-notes>div span{display:block;color:#536b78;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;margin-bottom:5px}.consult-notes>div p{margin:0;color:#334f5d;font-size:15px;white-space:pre-wrap}.locked-badge.rx{background:#e6f7ee;color:#1f8550}.locked-badge.pet{background:#f1ecfb;color:#5b3fa0}.locked-pet-head{font-size:13px;font-weight:800;color:#536b78;text-transform:uppercase;letter-spacing:.4px;padding-top:4px;border-top:1px dashed #dbe7ec}.locked-pet-head:first-child{border-top:0;padding-top:0}.status-unpaid{background:#fff6e0;color:#9a7000}.status-partially-paid{background:#fff0da;color:#b0620a}.status-not-purchased{background:#fff6e0;color:#9a7000}.status-partially-purchased{background:#fff0da;color:#b0620a}.status-fully-purchased{background:#e6f7ee;color:#1f8550}.status-purchasing-elsewhere{background:#eef1f4;color:#5b6b76}.collect-balance-btn{background:#fff2e2!important;border-color:#f3d7ae!important;color:#a5650f!important}.collect-balance-btn:hover{background:#fbe8cd!important}.history-row-actions{flex-direction:column;flex-wrap:nowrap;max-width:170px}.history-row-actions .table-action{box-sizing:border-box;width:100%;min-width:0;height:34px;white-space:nowrap}.balance-cell{white-space:nowrap}.balance-cell.owed{color:#b0620a!important;font-weight:800}.balance-card{width:min(420px,100%)}.balance-card h2{margin:0;color:#213944}.balance-card p{color:#71858f}.balance-card label{display:grid;gap:7px;color:#536b78;font-weight:700;margin-top:14px}.balance-card-actions{display:flex;gap:10px;margin-top:18px}.balance-confirm-btn{background:#318fbe;color:#fff}.balance-summary{display:flex;justify-content:space-between;gap:12px;padding:13px 15px;border-radius:12px;background:#f5fbfd;border:1px solid #dbe7ec;margin-top:10px}.balance-summary div{display:grid;gap:2px}.balance-summary span{color:#6F7F88;font-size:12px;text-transform:uppercase}.balance-summary strong{font-size:17px;color:#213944}.payment-history-list{display:grid;gap:8px;margin-top:10px}.payment-history-row{display:flex;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid #eef3f5;border-radius:10px;background:#fbfeff;font-size:14px;color:#415a66}.payment-history-row b{color:#213944}.outstanding-rx-module{margin-bottom:25px}.rx-search{margin:0;flex:0 1 340px;min-width:340px;max-width:380px}.outstanding-rx-table{width:100%;min-width:760px;border-collapse:collapse;margin-top:10px;font-size:14.5px}.outstanding-rx-table th{padding:12px 13px;text-align:left;color:#536b78;font-size:12px;text-transform:uppercase;letter-spacing:.4px;border-bottom:1px solid #dce9ed}.outstanding-rx-table td{padding:14px 13px;color:#334f5d;border-bottom:1px solid #edf3f5;vertical-align:top}.outstanding-rx-table tbody tr:last-child td{border-bottom:0}.continue-purchase-btn{display:inline-flex;align-items:center;gap:7px;border:0;border-radius:10px;padding:10px 14px;font-size:14px;font-weight:700;cursor:pointer;color:#fff;background:linear-gradient(135deg,#318fbe,#2c5c74);white-space:nowrap}.continue-purchase-btn:hover{opacity:.92}.rx-panel{display:grid;gap:10px;border:1px solid #dbe7ec;border-radius:12px;padding:14px;background:#fbfeff;margin:8px 0 16px}.rx-row{display:grid;grid-template-columns:1.6fr repeat(4,1fr) auto;gap:12px;align-items:center;font-size:14px}.rx-row.head{color:#536b78;font-size:12px;text-transform:uppercase;font-weight:800}.rx-qty-input{width:100%;padding:7px 8px;font-size:14px}.rx-actions{display:flex;gap:6px;justify-content:flex-end}.elsewhere-btn{border:1px solid #e4d3ba;background:#fff8ee;color:#8a6414;border-radius:8px;padding:7px 10px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}.elsewhere-btn:hover{background:#fbeeda}.elsewhere-btn:disabled{opacity:.5;cursor:not-allowed}.other-rx-items{padding-top:6px;border-top:1px dashed #dce9ed}.other-rx-row{align-items:flex-start!important}.other-rx-status{display:flex;flex-direction:column;align-items:flex-end;gap:8px}.owner-balance-note{display:flex;align-items:center;gap:8px;margin-top:10px;padding:12px 14px;border-radius:12px;background:#fff2e2;color:#a5650f;font-size:15px;font-weight:700}.rx-meta{margin-top:4px;color:#6F7F88}.rx-meta small{display:flex;align-items:center;gap:6px;flex-wrap:wrap}.rx-qty-inline{width:64px!important;display:inline-block;padding:4px 6px!important;font-size:13px!important}@media(max-width:900px){.rx-row{grid-template-columns:1fr}.rx-row.head{display:none}.fee-row,.payment-amount-row,.split-payment-form,.detail-grid{grid-template-columns:1fr}.history-filters{grid-template-columns:1fr 1fr}.history-search{grid-column:1/-1}.split-payment-form p{grid-column:auto}}@media(max-width:650px){.card,.history-module{padding:18px}.pos-card-head{flex-direction:column;align-items:flex-start;gap:10px}.pos-back-btn{width:100%;justify-content:center}.history-heading{flex-direction:column}.history-heading-actions{width:100%}.history-refresh{flex:1}.history-filters{grid-template-columns:1fr}.history-search{grid-column:auto}.result-row{flex-direction:column;gap:3px}.detail-item{grid-template-columns:1fr auto}.detail-actions>*{flex:1}.payment-amount-row{gap:9px}.consult-summary{grid-template-columns:1fr}.cart-grid-row{grid-template-columns:1fr;gap:6px;padding:12px 8px}.cart-grid-header{display:none}.cart-cell-price::before{content:"Unit Price: ";color:#71858f;font-weight:600}.cart-cell-total::before{content:"Amount: ";color:#71858f;font-weight:600}.cart-cell-action{justify-content:flex-start}}.billing-queue-tabs{position:relative;display:flex;margin-bottom:20px;padding:4px;border-radius:12px;background:#eaf3f7}.billing-queue-tabs-slider{position:absolute;top:4px;bottom:4px;border-radius:9px;background:#fff;box-shadow:0 2px 8px rgba(33,105,127,.18);transition:left .22s ease}.billing-queue-tab{position:relative;z-index:1;flex:1;display:flex;align-items:center;justify-content:center;gap:8px;border:0;background:none;padding:11px 10px;font-size:15px;font-weight:800;color:#627985;cursor:pointer;border-radius:9px}.billing-queue-tab.active{color:#21697f}.pending-billing-module.embedded,.outstanding-rx-module.embedded{margin:0}.rx-progress-cell{font-weight:700;color:#213944;white-space:nowrap}.rx-progress-cell span{display:block;color:#8096a1;font-weight:600;font-size:11.5px;margin-top:2px}.rx-row-actions{display:flex;gap:6px}.rx-row-actions .continue-purchase-btn,.rx-row-actions .table-action{padding:8px 10px;font-size:12px;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}.locked-qty-cell{display:flex;align-items:center;gap:6px}.locked-qty-cell strong{color:#213944;font-size:16px}.locked-qty-cell .locked-badge{margin-left:0}.elsewhere-row{background:#fbfcfd}.elsewhere-note{color:#71858f;font-size:12.5px;white-space:normal;line-height:1.4}@media(max-width:900px){.billing-queue-tab{font-size:13px;padding:10px 6px}}
    
/* Checkout panel polish (styles only). */
.fee-row{gap:18px;margin-top:18px;padding-top:18px;border-top:1px solid #edf3f6}
.fee-row .field-label,.payment-amount-row label,.notes-section-label{font-size:12.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#5f7884}
.fee-row .field-label{margin:0 0 8px;min-height:20px}
.fee-row input,.fee-row select,.payment-amount-row input{box-sizing:border-box;height:50px;padding:0 15px;border:1px solid #d6e7ee;border-radius:12px;background:#fbfeff;font:inherit;font-size:16px;font-weight:600;color:#1d3a4a;text-transform:none;letter-spacing:0;transition:border-color .15s ease,box-shadow .15s ease}
.fee-row input:focus,.fee-row select:focus,.payment-amount-row input:focus,.notes-input:focus{outline:0;border-color:#4DA8DA;box-shadow:0 0 0 3px rgba(77,168,218,.15)}
.fee-row input.fee-disabled{background:#f3f6f8;color:#93a4ac}
.fee-row input[readonly]:not(.fee-disabled){background:#f4fafd;color:#1d3a4a}
.fee-off-note{font-size:12.5px;margin-top:6px}
.payment-amount-row{margin-top:16px;gap:18px}
.payment-amount-row label{gap:8px}
.payment-amount-row>div{box-sizing:border-box;height:50px;padding:0 16px;border:1px solid #cfe6f2;border-radius:12px;background:linear-gradient(135deg,#f1f9fd,#e8f4fa);color:#4b6a78;font-size:14px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}
.payment-amount-row>div strong{color:#1f6f99;font-size:20px;letter-spacing:0;text-transform:none}
.notes-section-label{margin-top:18px!important;margin-bottom:8px}
.notes-section-label .optional-mark{font-weight:600;letter-spacing:.02em;text-transform:none;color:#8aa0ab}
.notes-input{box-sizing:border-box;width:100%;min-height:84px;padding:12px 15px;border:1px solid #d6e7ee;border-radius:12px;background:#fbfeff;font:inherit;font-size:15px;color:#1d3a4a}
.notes-input::placeholder{font-size:14px}
.totals{margin-top:20px;max-width:440px;padding:16px 20px;border:1px solid #e1eef4;border-top:1px solid #e1eef4;border-radius:16px;background:#f7fbfd;box-shadow:0 6px 18px rgba(47,117,150,.06)}
.totals div{font-size:14.5px;padding:6px 0;color:#5f7884}
.totals div span:last-child{font-weight:700;color:#2f4a56;font-variant-numeric:tabular-nums}
.totals div:nth-child(3){margin-top:4px;padding-top:10px;border-top:1px dashed #d3e4eb}
.totals .vat-row{font-size:13.5px!important;padding:4px 0!important}
.totals .vat-row span:last-child{font-weight:600!important;color:#5f7884!important}
.totals .vat-note{display:block!important;font-size:11.5px!important;color:#8aa0aa!important;padding:2px 0 0!important}
.totals .grand-total{align-items:center;margin-top:8px;padding:12px 14px!important;border-radius:12px;background:#e8f4fa;font-size:18px!important}
.totals .grand-total span:first-child{color:#1f6f99;font-weight:800}
.totals .grand-total span:last-child{color:#1f6f99;font-size:22px;font-weight:800}
.checkout-btn{margin-top:22px;height:56px;padding:0 20px;border-radius:14px;font-size:16.5px;letter-spacing:.01em;box-shadow:0 10px 24px rgba(44,106,140,.25);transition:transform .15s ease,box-shadow .15s ease,filter .15s ease}
.checkout-btn:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 14px 28px rgba(44,106,140,.32);filter:brightness(1.04)}
.checkout-btn:active:not(:disabled){transform:translateY(0)}
@media(max-width:900px){.totals{max-width:none}}
.fee-row>div{display:flex;flex-direction:column}
.fee-row .field-label{display:flex;align-items:center;gap:8px;height:22px;min-height:0;margin:0 0 8px!important;line-height:1}
.fee-row input.inline-checkbox{flex:none;width:16px!important;height:16px;margin:0;padding:0;border-radius:4px;box-shadow:none}

`;

function PendingBillingQueue({ profile, embedded }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [processingId, setProcessingId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setRows(await getPendingBillingQueue());
    } catch (loadError) {
      setError(loadError.message || "Unable to load the pending billing queue.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const off = subscribeToPendingBilling(load);
    return () => off();
  }, [load]);

  async function handleProcessPayment(row) {
    if (processingId) return;
    setError("");
    setProcessingId(row.id);
    try {
      await startBillingProcessing(row.id, profile);
      navigate(`/staff/transactions/new?billing=${row.id}`);
    } catch (processError) {
      setError(processError.message || "Unable to start processing this payment.");
      setProcessingId(null);
    }
  }

  return (
    <section className={embedded ? "pending-billing-module embedded" : "card pending-billing-module"} id="pending-billing">
      <div className="pending-billing-heading">
        <div>
          <h2><Clock size={22} /> Pending Billing Queue</h2>
          <p>Consultations the veterinarian has finalized and sent here for payment.</p>
        </div>
        <button type="button" className="history-refresh" onClick={load} disabled={loading}>
          <RefreshCw size={18} className={loading ? "spin" : ""} /> Refresh
        </button>
      </div>

      {error && <div className="history-error">{error}</div>}

      <div className="history-table-wrap">
        <table className="pending-billing-table">
          <thead><tr><th>#</th><th>Queue No.</th><th>Time Received</th><th>Pet Owner</th><th>Pet</th><th>Veterinarian</th><th>Billing Status</th><th>Action</th></tr></thead>
          <tbody>
            {loading && <tr><td className="table-message" colSpan="8">Loading the pending billing queue…</td></tr>}
            {!loading && rows.length === 0 && <tr><td className="table-message" colSpan="8">No consultations are currently awaiting billing.</td></tr>}
            {!loading && rows.map((row, index) => <tr key={row.id}>
              <td className="rank-cell">{index + 1}</td>
              <td><b>{row.queue_number}</b></td>
              <td>{formatDateTime(row.consultation_finalized_at)}</td>
              <td>{row.owner?.full_name || "—"}</td>
              <td>{row.pets?.length ? row.pets.map((pet) => pet.pet_name).join(", ") : row.pet?.pet_name || "—"}</td>
              <td>{row.veterinarian?.full_name || "—"}</td>
              <td><StatusPill status={row.billing_status} /></td>
              <td>
                <button
                  type="button"
                  className="process-payment-btn"
                  disabled={processingId === row.id}
                  onClick={() => handleProcessPayment(row)}
                >
                  <CreditCard size={16} />
                  {processingId === row.id ? "Opening…" : row.billing_status === "Processing" ? "Resume Payment" : "Process Payment"}
                </button>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const RX_PAGE_SIZE = 10;

function OutstandingPrescriptions({ profile, embedded }) {
  const navigate = useNavigate();
  const printPreview = usePrintPreview();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [vetsById, setVetsById] = useState({});

  // Resolved by veterinarian_id only, never by name; read live for the
  // printed prescription notice rather than stored on the prescription row.
  useEffect(() => {
    getActiveVeterinarians()
      .then((list) => setVetsById(Object.fromEntries(list.map((vet) => [vet.id, vet]))))
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setRows(await getOutstandingPrescriptions());
    } catch (loadError) {
      setError(loadError.message || "Unable to load outstanding prescriptions.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const off = subscribeToPrescriptions(load);
    return () => off();
  }, [load]);

  const visibleRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((row) => [row.owner?.full_name, row.pet?.pet_name, row.item_name]
      .filter(Boolean).join(" ").toLowerCase().includes(query));
  }, [rows, search]);

  useEffect(() => {
    setPage(1);
  }, [search]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / RX_PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paginatedRows = useMemo(
    () => visibleRows.slice((currentPage - 1) * RX_PAGE_SIZE, currentPage * RX_PAGE_SIZE),
    [visibleRows, currentPage]
  );

  return (
    <section className={embedded ? "outstanding-rx-module embedded" : "card outstanding-rx-module"} id="outstanding-prescriptions">
      <div className="pending-billing-heading">
        <div>
          <h2><Pill size={22} /> Veterinarian Outstanding Prescriptions</h2>
          <p>Prescribed medicine that has not been fully purchased yet.</p>
        </div>
        <div className="history-search rx-search"><Search size={19} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search owner, pet, or medicine" /></div>
        <button type="button" className="history-refresh" onClick={load} disabled={loading}>
          <RefreshCw size={18} className={loading ? "spin" : ""} /> Refresh
        </button>
      </div>

      {error && <div className="history-error">{error}</div>}

      {!loading && visibleRows.length > 0 && (
        <div className="history-summary">
          Showing {(currentPage - 1) * RX_PAGE_SIZE + 1}–{Math.min(currentPage * RX_PAGE_SIZE, visibleRows.length)} of {visibleRows.length} prescriptions
        </div>
      )}

      <div className="history-table-wrap">
        <table className="outstanding-rx-table">
          <thead><tr><th>Date</th><th>Pet Owner</th><th>Pet</th><th>Medicine</th><th>Progress</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            {loading && <tr><td className="table-message" colSpan="7">Loading outstanding prescriptions…</td></tr>}
            {!loading && visibleRows.length === 0 && <tr><td className="table-message" colSpan="7">No outstanding prescriptions match this search.</td></tr>}
            {!loading && paginatedRows.map((row) => <tr key={row.id}>
              <td>{formatDateTime(row.created_at)}</td>
              <td>{row.owner?.full_name || "—"}</td>
              <td>{row.pet?.pet_name || "—"}</td>
              <td>{row.item_name}</td>
              <td className="rx-progress-cell">{row.total_quantity_purchased}/{row.prescribed_quantity} <span>{row.remainingQuantity} left</span></td>
              <td><StatusPill status={row.fulfillment_status} /></td>
              <td>
                <div className="rx-row-actions">
                  <button type="button" className="continue-purchase-btn" title="Continue purchase" aria-label="Continue purchase" onClick={() => navigate(`/staff/transactions/new?prescription=${row.id}`)}>
                    <ShoppingCart size={14} />
                  </button>
                  <button type="button" className="table-action action-details" title="Download" aria-label="Download" onClick={() => {
                    const { url, download } = downloadPrescriptionNoticePdf(row, { petName: row.pet?.pet_name, ownerName: row.owner?.full_name, veterinarianName: withDrTitle(vetsById[row.veterinarian_id]?.full_name, ""), veterinarianPhone: vetsById[row.veterinarian_id]?.phone || "", veterinarianLicense: vetsById[row.veterinarian_id]?.license_number || "" });
                    printPreview.showPdf(url, "Prescription Notice", { onDownload: download, showPrint: false });
                  }}>
                    <Download size={14} />
                  </button>
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>

      {!loading && totalPages > 1 && (
        <div className="history-pagination">
          <button type="button" className="page-nav" aria-label="Previous page" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>
            <ChevronLeft size={18} />
          </button>
          <div className="history-pagination-pages">
            {pageItems(currentPage, totalPages).map((pageNumber, index) => pageNumber === "gap" ? (
                <span key={`gap-${index}`} style={PAGE_GAP_STYLE} aria-hidden="true">…</span>
              ) : (
                <button
                key={pageNumber}
                type="button"
                className={pageNumber === currentPage ? "active" : ""}
                onClick={() => setPage(pageNumber)}
              >
                {pageNumber}
              </button>
            ))}
          </div>
          <button type="button" className="page-nav" aria-label="Next page" disabled={currentPage === totalPages} onClick={() => setPage(currentPage + 1)}>
            <ChevronRight size={18} />
          </button>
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
    </section>
  );
}

const BILLING_QUEUE_TABS = ["Pending Billing Queue", "Veterinarian Outstanding Prescriptions"];

function PendingBillingAndOutstanding({ profile }) {
  const [tab, setTab] = useState(BILLING_QUEUE_TABS[0]);
  const activeIndex = BILLING_QUEUE_TABS.indexOf(tab);

  return (
    <section className="card billing-queue-module">
      <div className="billing-queue-tabs" role="tablist" aria-label="Billing queue view">
        <div
          className="billing-queue-tabs-slider"
          style={{ width: `${100 / BILLING_QUEUE_TABS.length}%`, left: `${(activeIndex * 100) / BILLING_QUEUE_TABS.length}%` }}
        />
        {BILLING_QUEUE_TABS.map((label) => (
          <button
            key={label}
            type="button"
            role="tab"
            aria-selected={tab === label}
            className={`billing-queue-tab${tab === label ? " active" : ""}`}
            onClick={() => setTab(label)}
          >
            {label === "Pending Billing Queue" ? <Clock size={16} /> : <Pill size={16} />} {label}
          </button>
        ))}
      </div>

      <div style={{ display: tab === "Pending Billing Queue" ? "block" : "none" }}>
        <PendingBillingQueue profile={profile} embedded />
      </div>
      <div style={{ display: tab === "Veterinarian Outstanding Prescriptions" ? "block" : "none" }}>
        <OutstandingPrescriptions profile={profile} embedded />
      </div>
    </section>
  );
}

function PaymentTransactionHistory({ profile }) {
  const navigate = useNavigate();
  const printPreview = usePrintPreview();
  const [filters, setFilters] = useState({ search: "", from: "", to: "", paymentMethod: "", paymentStatus: "" });
  const [transactions, setTransactions] = useState([]);
  const [elsewhereLog, setElsewhereLog] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [details, setDetails] = useState(null);
  const [auditTrail, setAuditTrail] = useState([]);
  const [payments, setPayments] = useState([]);
  const [prescriptionsById, setPrescriptionsById] = useState(new Map());
  const [otherPrescriptions, setOtherPrescriptions] = useState([]);
  const [otherRxBusyId, setOtherRxBusyId] = useState(null);
  const [ownerBalance, setOwnerBalance] = useState(0);
  const [actionDialog, setActionDialog] = useState(null);
  const [reversalReason, setReversalReason] = useState("");
  const [reversalFieldError, setReversalFieldError] = useState("");
  const reversalReasonRef = useRef(null);
  const [reversing, setReversing] = useState(false);
  const [balanceDialog, setBalanceDialog] = useState(null);
  const [balanceAmount, setBalanceAmount] = useState("");
  const [balanceFieldError, setBalanceFieldError] = useState("");
  const balanceAmountRef = useRef(null);
  const [balanceMethod, setBalanceMethod] = useState("Cash");
  const [collecting, setCollecting] = useState(false);
  const [vetsById, setVetsById] = useState({});

  // Resolved by veterinarian_id only, never by name; read live for the
  // printed prescription notice rather than stored on the prescription row.
  useEffect(() => {
    getActiveVeterinarians()
      .then((list) => setVetsById(Object.fromEntries(list.map((vet) => [vet.id, vet]))))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!details && !actionDialog) return;
    const original = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = original; };
  }, [details, actionDialog]);

  const canReverse = ["staff", "admin"].includes(profile?.role);
  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setTransactions(await getTransactions({
        from: filters.from,
        to: filters.to,
        paymentMethod: filters.paymentMethod,
        paymentStatus: filters.paymentStatus,
        limit: 200,
      }));
    } catch (loadError) {
      setError(loadError.message || "Unable to load payment history.");
    } finally {
      setLoading(false);
    }

    // Best-effort and independent of the transactions load above -- if the
    // elsewhere-log table isn't set up yet (or errors for any reason), the
    // real transaction history must still load and render normally.
    try {
      setElsewhereLog(await getPrescriptionElsewhereLog());
    } catch (logError) {
      console.warn("Unable to load the purchasing-elsewhere log:", logError.message);
      setElsewhereLog([]);
    }
  }, [filters.from, filters.paymentMethod, filters.paymentStatus, filters.to]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    const off = subscribeToTransactions(loadHistory);
    return () => off();
  }, [loadHistory]);

  // "Purchasing Elsewhere" declarations never touch the transactions table
  // (nothing was billed), but staff still need them visible in the same
  // permanent history a real sale shows up in -- merged in as their own row
  // type, respecting the same date/method/status filters a transaction
  // would.
  const combinedRows = useMemo(() => {
    const dateInRange = (value) => {
      if (!value) return true;
      const day = value.slice(0, 10);
      if (filters.from && day < filters.from) return false;
      if (filters.to && day > filters.to) return false;
      return true;
    };
    const includeElsewhere =
      !filters.paymentMethod &&
      (!filters.paymentStatus || filters.paymentStatus === "Purchasing Elsewhere");

    const txRows = transactions.map((row) => ({ type: "transaction", key: `tx-${row.id}`, date: row.created_at, data: row }));
    const rxRows = includeElsewhere
      ? elsewhereLog
          .filter((row) => dateInRange(row.created_at))
          .map((row) => ({ type: "elsewhere", key: `rx-${row.id}`, date: row.created_at, data: row }))
      : [];

    return [...txRows, ...rxRows].sort((a, b) => new Date(b.date) - new Date(a.date));
  }, [transactions, elsewhereLog, filters.from, filters.to, filters.paymentMethod, filters.paymentStatus]);

  const visibleTransactions = useMemo(() => {
    const query = filters.search.trim().toLowerCase();
    if (!query) return combinedRows;
    return combinedRows.filter((row) => (
      row.type === "transaction"
        ? [row.data.or_number, row.data.id, row.data.owner?.full_name, ...transactionPetNames(row.data), row.data.queue_number, row.data.cashier?.full_name]
            .filter(Boolean).join(" ").toLowerCase().includes(query)
        : [row.data.owner?.full_name, row.data.pet?.pet_name, row.data.item_name]
            .filter(Boolean).join(" ").toLowerCase().includes(query)
    ));
  }, [filters.search, combinedRows]);

  useEffect(() => {
    setPage(1);
  }, [filters.search, filters.from, filters.to, filters.paymentMethod, filters.paymentStatus]);

  const totalPages = Math.max(1, Math.ceil(visibleTransactions.length / HISTORY_PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paginatedTransactions = useMemo(
    () => visibleTransactions.slice((currentPage - 1) * HISTORY_PAGE_SIZE, currentPage * HISTORY_PAGE_SIZE),
    [visibleTransactions, currentPage]
  );

  async function openDetails(transaction) {
    setDetails(transaction);
    setAuditTrail([]);
    setPayments([]);
    setPrescriptionsById(new Map());
    setOtherPrescriptions([]);
    setOwnerBalance(0);
    try {
      const [completeTransaction, audit, paymentRows] = await Promise.all([
        getTransactionById(transaction.id),
        getTransactionAuditTrail(transaction.id),
        getTransactionPayments(transaction.id),
      ]);
      setDetails(completeTransaction);
      setAuditTrail(audit);
      setPayments(paymentRows);

      const prescriptionIds = (completeTransaction.transaction_items || [])
        .map((item) => item.prescription_id)
        .filter(Boolean);
      if (prescriptionIds.length) {
        const rxRows = await getPrescriptionsByIds(prescriptionIds);
        setPrescriptionsById(new Map(rxRows.map((row) => [row.id, row])));
      }

      if (completeTransaction.queue_entry_id) {
        const allRx = await getPrescriptionsForConsultation(completeTransaction.queue_entry_id);
        setOtherPrescriptions(allRx.filter((rx) => !prescriptionIds.includes(rx.id)));
      }

      if (completeTransaction.owner_id) {
        getOwnerOutstandingBalance(completeTransaction.owner_id)
          .then(setOwnerBalance)
          .catch(() => {});
      }
    } catch (detailError) {
      setError(detailError.message || "Unable to load transaction details.");
    }
  }

  async function handleOtherElsewhere(prescriptionId) {
    if (otherRxBusyId) return;
    setOtherRxBusyId(prescriptionId);
    try {
      await markPrescriptionElsewhere(prescriptionId, profile);
      setOtherPrescriptions((current) => current.map((rx) => (
        rx.id === prescriptionId ? { ...rx, fulfillment_status: "Purchasing Elsewhere" } : rx
      )));
    } catch (elsewhereError) {
      setError(elsewhereError.message || "Unable to update this prescription.");
    } finally {
      setOtherRxBusyId(null);
    }
  }

  async function confirmReversal() {
    if (!actionDialog || !reversalReason.trim()) return;
    setReversing(true);
    try {
      await reverseTransaction({
        transactionId: actionDialog.transaction.id,
        reason: reversalReason,
      }, profile);
      setActionDialog(null);
      setReversalReason("");
      setDetails(null);
      await loadHistory();
    } catch (reversalError) {
      setError(reversalError.message || "Unable to void this transaction.");
    } finally {
      setReversing(false);
    }
  }

  function openCollectBalance(transaction) {
    setBalanceDialog({ transaction });
    setBalanceAmount(remainingBalance(transaction).toFixed(2));
    setBalanceFieldError("");
    setBalanceMethod("Cash");
  }

  async function confirmCollectBalance() {
    if (!balanceDialog) return;
    setCollecting(true);
    setError("");
    try {
      await collectBalancePayment({
        transactionId: balanceDialog.transaction.id,
        amount: balanceAmount,
        paymentMethod: balanceMethod,
      }, profile);
      const wasDetailTransaction = details?.id === balanceDialog.transaction.id;
      setBalanceDialog(null);
      setBalanceAmount("");
      await loadHistory();
      if (wasDetailTransaction) await openDetails(balanceDialog.transaction);
    } catch (collectError) {
      setError(collectError.message || "Unable to collect this payment.");
    } finally {
      setCollecting(false);
    }
  }

  return (
    <section className="history-module" id="payment-history">
      <div className="history-heading">
        <div>
          <h2><Receipt size={22} /> Payment Transaction History</h2>
          <p>Permanent POS audit records. Completed transactions are never deleted.</p>
        </div>
        <div className="history-heading-actions">
          <button type="button" className="history-refresh" onClick={loadHistory} disabled={loading}>
            <RefreshCw size={18} className={loading ? "spin" : ""} /> Refresh
          </button>
        </div>
      </div>

      <div className="history-filters">
        <label className="history-search"><Search size={19} /><input value={filters.search} onChange={(event) => setFilters((current) => ({ ...current, search: event.target.value }))} placeholder="Search OR#, owner, pet, or cashier" /></label>
        <label>From<DateInput value={filters.from} onChange={(event) => setFilters((current) => ({ ...current, from: event.target.value }))} /></label>
        <label>To<DateInput value={filters.to} onChange={(event) => setFilters((current) => ({ ...current, to: event.target.value }))} /></label>
        <label>Payment method<select value={filters.paymentMethod} onChange={(event) => setFilters((current) => ({ ...current, paymentMethod: event.target.value }))}><option value="">All methods</option>{PAYMENT_METHODS.map((method) => <option key={method}>{method}</option>)}</select></label>
        <label>Status<select value={filters.paymentStatus} onChange={(event) => setFilters((current) => ({ ...current, paymentStatus: event.target.value }))}>{PAYMENT_STATUSES.map((status) => <option key={status} value={status}>{status ? statusLabel(status) : "All statuses"}</option>)}</select></label>
      </div>

      {error && <div className="history-error">{error}</div>}

      {!loading && visibleTransactions.length > 0 && (
        <div className="history-summary">
          Showing {(currentPage - 1) * HISTORY_PAGE_SIZE + 1}–{Math.min(currentPage * HISTORY_PAGE_SIZE, visibleTransactions.length)} of {visibleTransactions.length} records
        </div>
      )}

      <div className="history-table-wrap">
        <table className="history-table">
          <colgroup>
            <col style={{ width: "18%" }} />
            <col style={{ width: "13%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "13%" }} />
            <col style={{ width: "23%" }} />
          </colgroup>
          <thead><tr><th>Date &amp; Time</th><th>Owner</th><th>Pet</th><th>Total</th><th>Paid</th><th>Balance</th><th>Payment Status</th><th>Actions</th></tr></thead>
          <tbody>
            {loading && <tr><td className="table-message" colSpan="8">Loading payment history…</td></tr>}
            {!loading && visibleTransactions.length === 0 && <tr><td className="table-message" colSpan="8">No payment transactions match these filters.</td></tr>}
            {!loading && paginatedTransactions.map((row) => {
              if (row.type === "elsewhere") {
                const rx = row.data;
                return <tr key={row.key} className="elsewhere-row">
                  <td>{formatDateTime(rx.created_at)}</td>
                  <td>{rx.owner?.full_name || "—"}</td>
                  <td>{rx.pet?.pet_name || "—"}</td>
                  <td className="amount-cell">—</td>
                  <td className="amount-cell">—</td>
                  <td>—</td>
                  <td><StatusPill status="Purchasing Elsewhere" /></td>
                  <td><small className="elsewhere-note">{rx.item_name} · {rx.remaining_quantity} remaining · recorded by {rx.performedByProfile?.full_name || "—"}</small></td>
                </tr>;
              }

              const transaction = row.data;
              return <tr key={row.key}>
              <td>{formatDateTime(transaction.created_at)}</td>
              <td className="history-pet-cell"><span className="history-pet-names">{transaction.owner?.full_name || "—"}</span></td>
              <td className="history-pet-cell"><span className="history-pet-names">{transactionPetNames(transaction).join(", ") || "—"}</span></td>
              <td className="amount-cell">{money(transaction.total_amount)}</td>
              <td className="amount-cell">{money(transaction.amount_paid)}</td>
              <td className={`balance-cell${remainingBalance(transaction) > 0 ? " owed" : ""}`}>{money(remainingBalance(transaction))}</td>
              <td><StatusPill status={transaction.payment_status} /></td>
              <td><div className="row-actions history-row-actions">
                <button type="button" className="table-action action-details" onClick={() => openDetails(transaction)}><Eye size={16} /> Details</button>
                <button type="button" className="table-action action-reprint" onClick={() => printPreview.showHtml(buildReceiptHtml(transaction), `Invoice ${transaction.or_number || ""}`)}><Printer size={16} /> Print Invoice</button>
                {["Unpaid", "Partially Paid"].includes(transaction.payment_status) && <button type="button" className="table-action collect-balance-btn" onClick={() => openCollectBalance(transaction)}><Wallet size={16} /> Collect Balance</button>}
              </div></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>

      {!loading && totalPages > 1 && (
        <div className="history-pagination">
          <button type="button" className="page-nav" aria-label="Previous page" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>
            <ChevronLeft size={18} />
          </button>

          <div className="history-pagination-pages">
            {pageItems(currentPage, totalPages).map((pageNumber, index) => pageNumber === "gap" ? (
                <span key={`gap-${index}`} style={PAGE_GAP_STYLE} aria-hidden="true">…</span>
              ) : (
                <button
                key={pageNumber}
                type="button"
                className={pageNumber === currentPage ? "active" : ""}
                onClick={() => setPage(pageNumber)}
              >
                {pageNumber}
              </button>
            ))}
          </div>

          <button type="button" className="page-nav" aria-label="Next page" disabled={currentPage === totalPages} onClick={() => setPage(currentPage + 1)}>
            <ChevronRight size={18} />
          </button>
        </div>
      )}

      {details && <div className="receipt-overlay" role="dialog" aria-modal="true" aria-label="Transaction details">
        <div className="transaction-detail-card">
          <button type="button" className="icon-btn detail-close" onClick={() => setDetails(null)} aria-label="Close transaction details"><X size={19} /></button>
          <div className="detail-top"><div><span className="detail-eyebrow">Payment Transaction</span><h2>{details.or_number || details.id}</h2><p>{formatDateTime(details.created_at)}</p></div><StatusPill status={details.payment_status} /></div>
          <div className="detail-grid"><div><span>Pet owner</span><strong>{details.owner?.full_name || "—"}</strong></div><div><span>{transactionPetNames(details).length > 1 ? `Pets (${transactionPetNames(details).length})` : "Pet"}</span><strong>{transactionPetNames(details).join(", ") || "—"}</strong></div><div><span>Cashier / staff</span><strong>{details.cashier?.full_name || "—"}</strong></div><div><span>Payment method</span><strong>{details.payment_method}</strong></div></div>
          {ownerBalance > 0 && <div className="owner-balance-note"><Wallet size={18} /> {details.owner?.full_name || "This owner"} owes {money(ownerBalance)} across all invoices.</div>}
          <div className="detail-items"><h3>Items & services</h3>{receiptRows(details).map((item) => {
            const rx = item.prescription_id ? prescriptionsById.get(item.prescription_id) : null;
            return <div className="detail-item" key={item.id}>
              <span>
                <b>{item.item_name}</b>
                <small>{item.quantity} × {money(item.unit_price)}</small>
                {rx && <small>Prescribed {rx.prescribed_quantity} · Purchased {rx.total_quantity_purchased} · Remaining {Math.max(0, Number(rx.prescribed_quantity) - Number(rx.total_quantity_purchased))} · {rx.fulfillment_status}</small>}
              </span>
              <strong>{money(item.line_total)}</strong>
            </div>;
          })}</div>
          {otherPrescriptions.length > 0 && <div className="detail-items other-rx-items">
            <h3>Prescribed for this visit, not on this invoice</h3>
            {otherPrescriptions.map((rx) => <div className="detail-item other-rx-row" key={rx.id}>
              <span>
                <b>{rx.item_name}</b>
                <small>Prescribed {rx.prescribed_quantity} · Purchased {rx.total_quantity_purchased} · Remaining {Math.max(0, Number(rx.prescribed_quantity) - Number(rx.total_quantity_purchased))}</small>
              </span>
              <div className="other-rx-status">
                <StatusPill status={rx.fulfillment_status} />
                <div className="row-actions">
                  {!["Fully Purchased", "Purchasing Elsewhere"].includes(rx.fulfillment_status) && <>
                    <button type="button" className="continue-purchase-btn" onClick={() => navigate(`/staff/transactions/new?prescription=${rx.id}`)}><ShoppingCart size={15} /> Continue Purchase</button>
                    <button type="button" className="elsewhere-btn" disabled={otherRxBusyId === rx.id} onClick={() => handleOtherElsewhere(rx.id)}>Purchasing Elsewhere</button>
                  </>}
                  <button type="button" className="table-action action-details" onClick={() => {
                    const { url, download } = downloadPrescriptionNoticePdf(rx, { petName: details.pet?.pet_name, ownerName: details.owner?.full_name, veterinarianName: withDrTitle(vetsById[rx.veterinarian_id]?.full_name, ""), veterinarianPhone: vetsById[rx.veterinarian_id]?.phone || "", veterinarianLicense: vetsById[rx.veterinarian_id]?.license_number || "" });
                    printPreview.showPdf(url, "Prescription Notice", { onDownload: download, showPrint: false });
                  }}><Download size={15} /> Download</button>
                </div>
              </div>
            </div>)}
          </div>}
          <div className="detail-totals">{Number(details.discount_amount) > 0 && <div><span>Discount</span><span>-{money(details.discount_amount)}</span></div>}<div><span>VATable sales</span><span>{money(vatBreakdown(details.total_amount).vatableSales)}</span></div><div><span>VAT (12%)</span><span>{money(vatBreakdown(details.total_amount).vat)}</span></div><div><span>Original invoice total</span><strong>{money(details.total_amount)}</strong></div><div><span>Total amount paid</span><span>{money(details.amount_paid)}</span></div><div><span>Remaining balance</span><span>{money(remainingBalance(details))}</span></div><div><span>Change</span><span>{money(details.change_amount)}</span></div></div>
          {details.split_payment_details && <div className="detail-totals split-breakdown"><div className="split-breakdown-label">Split payment breakdown</div>{Object.entries(details.split_payment_details).filter(([, value]) => Number(value) > 0).map(([method, value]) => <div key={method}><span>{method} portion</span><span>{money(value)}</span></div>)}</div>}
          {details.notes && <p className="detail-note"><b>Notes:</b> {details.notes}</p>}
          <div className="audit-trail"><h3>Payment history</h3>{payments.length ? <div className="payment-history-list">{payments.map((payment) => <div className="payment-history-row" key={payment.id}><span>{formatDateTime(payment.created_at)} · {payment.payment_method}{payment.cashier?.full_name ? ` · ${payment.cashier.full_name}` : ""}</span><b>{money(payment.amount)}</b></div>)}</div> : <p>No payments recorded yet.</p>}</div>
          <div className="audit-trail"><h3>Audit trail</h3>{auditTrail.length ? auditTrail.map((entry) => <p key={entry.id}><b>{entry.action}</b> · {formatDateTime(entry.created_at)}{entry.performer?.full_name ? ` by ${entry.performer.full_name}` : ""}{entry.reason ? ` — ${entry.reason}` : ""}</p>) : <p>No audit activity recorded yet.</p>}</div>
          <div className="detail-actions">
            <button type="button" className="receipt-print" onClick={() => printPreview.showHtml(buildReceiptHtml(details), `Invoice ${details.or_number || ""}`)}><Printer size={17} /> Print Invoice</button>
            {["Unpaid", "Partially Paid"].includes(details.payment_status) && <button type="button" className="process-payment-btn" onClick={() => openCollectBalance(details)}><Wallet size={17} /> Collect Balance</button>}
            {canReverse && ["Paid", "Pending", "Unpaid", "Partially Paid"].includes(details.payment_status) && <button type="button" className="void-button" onClick={() => { setActionDialog({ transaction: details, label: "Void transaction" }); setReversalReason(""); setReversalFieldError(""); }}><RotateCcw size={17} /> Void</button>}
          </div>
        </div>
      </div>}

      {actionDialog && <div className="receipt-overlay" role="dialog" aria-modal="true" aria-label="Void transaction"><div className="reversal-card"><h2>{actionDialog.label}</h2><p>{actionDialog.transaction.or_number} · {money(actionDialog.transaction.total_amount)}</p><label>Reason<span className="required-mark"> *</span> <textarea ref={reversalReasonRef} className={reversalFieldError ? "field-invalid" : ""} value={reversalReason} onChange={(event) => { setReversalReason(event.target.value); if (reversalFieldError && event.target.value.trim()) setReversalFieldError(""); }} onBlur={() => setReversalFieldError(reversalReason.trim() ? "" : "A reason is required for this audit action.")} placeholder="Required reason for this audit action" autoFocus />{reversalFieldError && <span className="field-error-text">{reversalFieldError}</span>}</label><div><button type="button" className="modal-cancel" onClick={() => setActionDialog(null)}>Cancel</button><button type="button" className="modal-confirm" disabled={!reversalReason.trim() || reversing} onClick={confirmReversal}>{reversing ? "Saving…" : "Confirm Void"}</button></div></div></div>}

      {balanceDialog && <div className="receipt-overlay" role="dialog" aria-modal="true" aria-label="Collect balance">
        <div className="balance-card">
          <h2>Collect Balance</h2>
          <p>{balanceDialog.transaction.or_number} · {balanceDialog.transaction.owner?.full_name || "—"}</p>
          <div className="balance-summary">
            <div><span>Invoice total</span><strong>{money(balanceDialog.transaction.total_amount)}</strong></div>
            <div><span>Already paid</span><strong>{money(balanceDialog.transaction.amount_paid)}</strong></div>
            <div><span>Remaining balance</span><strong>{money(remainingBalance(balanceDialog.transaction))}</strong></div>
          </div>
          <label>Amount to collect<span className="required-mark"> *</span><input ref={balanceAmountRef} className={balanceFieldError ? "field-invalid" : ""} type="number" min="0.01" step="0.01" max={remainingBalance(balanceDialog.transaction)} value={balanceAmount} onChange={(event) => { const value = event.target.value; setBalanceAmount(value); if (balanceFieldError && Number(value) > 0 && Number(value) <= remainingBalance(balanceDialog.transaction)) setBalanceFieldError(""); }} onBlur={() => { const amount = Number(balanceAmount); if (!amount || amount <= 0) setBalanceFieldError("Enter an amount greater than 0."); else if (amount > remainingBalance(balanceDialog.transaction)) setBalanceFieldError("Amount cannot exceed the remaining balance."); else setBalanceFieldError(""); }} autoFocus />{balanceFieldError && <span className="field-error-text">{balanceFieldError}</span>}</label>
          <label>Payment method<select value={balanceMethod} onChange={(event) => setBalanceMethod(event.target.value)}>{PAYMENT_METHODS.filter((method) => method !== "Split Payment").map((method) => <option key={method}>{method}</option>)}</select></label>
          <div className="balance-card-actions">
            <button type="button" className="modal-cancel" onClick={() => setBalanceDialog(null)} disabled={collecting}>Cancel</button>
            <button type="button" className="modal-confirm balance-confirm-btn" disabled={collecting || !Number(balanceAmount) || Number(balanceAmount) <= 0} onClick={confirmCollectBalance}>{collecting ? "Saving…" : "Collect Payment"}</button>
          </div>
        </div>
      </div>}

      <PrintPreviewModal
        open={!!printPreview.preview}
        title={printPreview.preview?.title}
        src={printPreview.preview?.src}
        html={printPreview.preview?.html}
        onDownload={printPreview.preview?.onDownload}
        showPrint={printPreview.preview?.showPrint}
        onClose={printPreview.close}
      />
    </section>
  );
}

export function NewTransaction({ profile }) {
  const navigate = useNavigate();
  const printPreview = usePrintPreview();
  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const billingId = searchParams.get("billing");
  const prescriptionId = searchParams.get("prescription");
  const invoiceKind = prescriptionId ? "Prescription Follow-up" : "Consultation";
  const entryId = billingId || prescriptionId;
  const [billing, setBilling] = useState(null);
  const [loadingBilling, setLoadingBilling] = useState(true);
  const [billingError, setBillingError] = useState("");
  const [prescriptions, setPrescriptions] = useState([]);
  const [ownerBalance, setOwnerBalance] = useState(0);
  const [rxBusyId, setRxBusyId] = useState(null);
  const [itemSearchOpen, setItemSearchOpen] = useState(false);
  const [itemSearch, setItemSearch] = useState("");
  const [itemResults, setItemResults] = useState([]);
  const [itemLoading, setItemLoading] = useState(false);
  const [itemFocused, setItemFocused] = useState(false);
  const [cart, setCart] = useState([]);
  const [includeCheckupFee, setIncludeCheckupFee] = useState(true);
  const [checkupFee, setCheckupFee] = useState("500");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [amountPaid, setAmountPaid] = useState("");
  const [amountTouched, setAmountTouched] = useState(false);
  const [splitPayment, setSplitPayment] = useState({ cash: "", digital: "", digitalMethod: "GCash" });
  const [notes, setNotes] = useState("");
  const [paymentFieldErrors, setPaymentFieldErrors] = useState({});
  const amountPaidFieldRef = useRef(null);
  const splitCashFieldRef = useRef(null);
  const splitDigitalFieldRef = useRef(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [successReceipt, setSuccessReceipt] = useState(null);
  const [redirectSeconds, setRedirectSeconds] = useState(5);
  const [gcashModal, setGcashModal] = useState(null);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const gcashPollRef = useRef(null);
  const gcashTimerRef = useRef(null);
  const gcashPendingTransactionRef = useRef(null);
  const gcashStatus = gcashModal?.status;

  useEffect(() => {
    if (!successReceipt && !gcashModal) return;
    const original = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = original; };
  }, [successReceipt, gcashModal]);
  const gcashTransactionId = gcashModal?.transactionId;

  useEffect(() => {
    if (!entryId) { navigate("/staff/transactions", { replace: true }); }
  }, [entryId, navigate]);

  useEffect(() => {
    if (!itemSearch.trim() && !itemFocused) { setItemResults([]); return undefined; }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setItemLoading(true);
      try { const data = await getInventoryItems({ search: itemSearch.trim() }); if (!cancelled) setItemResults(data.slice(0, 8)); }
      catch (searchError) { if (!cancelled) console.error("Unable to search inventory.", searchError); }
      finally { if (!cancelled) setItemLoading(false); }
    }, 200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [itemFocused, itemSearch]);

  // Two entry modes, both landing on this same screen:
  //  - "Consultation": the normal Pending Billing Queue checkout. Owner,
  //    pet, veterinarian, consultation fee, and every test/medicine/vaccine
  //    the vet recorded are loaded from the consultation. Medicine items
  //    become prescriptions -- the vet never records a quantity, so staff
  //    sets the Prescribed Quantity the first time (defaults to 1), and
  //    each medicine line defaults to purchasing whatever remains of it.
  //  - "Prescription Follow-up": staff clicked Continue Purchase on an
  //    Outstanding Prescriptions row. The cart is just that one medicine,
  //    quantity defaulted to what's left, with no checkup fee.
  useEffect(() => {
    if (!entryId) return undefined;
    let cancelled = false;
    setItemSearchOpen(false);
    (async () => {
      setLoadingBilling(true);
      setBillingError("");
      try {
        // Clean up any abandoned GCash/Split payment attempt for this visit
        // first -- otherwise it's indistinguishable from a real completed
        // charge and getConsultationForBilling() would wrongly zero the
        // checkup fee and drop its items from the cart, exactly as if this
        // visit had already been billed.
        if (invoiceKind === "Consultation" && billingId) {
          await voidStalePendingTransactions(billingId, profile).catch(() => {});
        }
        const data = invoiceKind === "Prescription Follow-up"
          ? await getPrescriptionForFollowUp(prescriptionId)
          : await getConsultationForBilling(billingId);
        if (cancelled) return;
        if (!data) { setBillingError("This could not be loaded for billing."); return; }
        setBilling(data);
        setCheckupFee(String(data.consultationFee ?? 500));
        // Already collected on an earlier transaction for this same visit
        // (a vet completed a second template after the first was already
        // paid) -- off by default so it's never charged twice.
        setIncludeCheckupFee(invoiceKind === "Consultation" && !data.alreadyBilled);

        if (data.ownerId) {
          getOwnerOutstandingBalance(data.ownerId)
            .then((balance) => { if (!cancelled) setOwnerBalance(balance); })
            .catch(() => {});
        }

        if (invoiceKind === "Prescription Follow-up") {
          const rx = data.followUpPrescription;
          const freshItems = await getInventoryItemsByIds([rx.inventory_item_id]);
          if (cancelled) return;
          const fresh = freshItems[0];
          const remaining = Number(rx.prescribed_quantity) - Number(rx.total_quantity_purchased);
          setCart([{
            lineKey: `rx:${rx.id}`,
            inventory_item_id: rx.inventory_item_id,
            petId: rx.pet_id,
            item_name: fresh?.item_name || rx.item_name,
            item_type: "Medicine",
            quantity: remaining,
            unit_price: Number((fresh?.unit_price ?? rx.unit_price) || 0),
            available: Number(fresh?.quantity || 0),
            deduct_inventory: true,
            locked: true,
            qtyLocked: false,
            prescriptionId: rx.id,
            prescribedQuantity: Number(rx.prescribed_quantity),
            totalPurchased: Number(rx.total_quantity_purchased),
            remainingQuantity: remaining,
          }]);
          setPrescriptions([rx]);
          return;
        }

        const chosen = data.inventoryItems || [];
        if (!chosen.length) { setCart([]); setPrescriptions([]); return; }
        const freshItems = await getInventoryItemsByIds(chosen.map((entry) => entry.id));
        if (cancelled) return;
        const freshById = new Map(freshItems.map((item) => [item.id, item]));
        const classified = chosen.map((entry) => {
          const fresh = freshById.get(entry.id);
          return { entry, fresh, itemType: guessItemType(fresh || entry) };
        });
        const medicineEntries = classified.filter((c) => c.itemType === "Medicine");
        const otherEntries = classified.filter((c) => c.itemType !== "Medicine");

        // One line per pet per item: the same test for two pets is two lines.
        const otherLines = otherEntries.map(({ entry, fresh, itemType }) => ({
          lineKey: `vet:${entry.petId || data.petId}:${entry.id}`,
          inventory_item_id: entry.id,
          item_name: fresh?.item_name || entry.item_name,
          petId: entry.petId || data.petId,
          petName: entry.petName || "",
          petNames: entry.petNames || [],
          item_type: itemType,
          quantity: Math.max(1, Math.round(Number(entry.quantity) || 1)),
          unit_price: Number((fresh?.unit_price ?? entry.unit_price) || 0),
          available: Number(fresh?.quantity || 0),
          deduct_inventory: true,
          locked: true,
          qtyLocked: false,
        }));

        let rxRows = [];
        let medicineLines = [];
        if (medicineEntries.length) {
          rxRows = await syncPrescriptions({
            queueEntryId: data.queueEntryId,
            medicalRecordId: data.primaryMedicalRecordId,
            petId: data.petId,
            ownerId: data.ownerId,
            veterinarianId: data.veterinarianId,
            // Each prescription belongs to the pet whose medical record
            // prescribed it -- never the ticket's first pet for everyone.
            medicineItems: medicineEntries.map(({ entry, fresh }) => ({
              id: entry.id,
              petId: entry.petId || data.petId,
              medicalRecordId: entry.medicalRecordId || data.primaryMedicalRecordId,
              item_name: fresh?.item_name || entry.item_name,
              unit_price: Number((fresh?.unit_price ?? entry.unit_price) || 0),
              quantity: Number(entry.quantity || 1),
              sig: entry.sig || "",
            })),
          }, profile);
          if (cancelled) return;

          // Match each pet's line to THAT pet's prescription (visit + pet +
          // item), so two dogs on VANGUARD get two lines, one per dog.
          const rxByKey = new Map(rxRows.map((row) => [prescriptionKey(row.pet_id, row.inventory_item_id), row]));
          medicineLines = medicineEntries.map(({ entry, fresh }) => {
            const linePetId = entry.petId || data.petId;
            const rx = rxByKey.get(prescriptionKey(linePetId, entry.id));
            if (!rx || rx.fulfillment_status === "Purchasing Elsewhere") return null;
            const remaining = Number(rx.prescribed_quantity) - Number(rx.total_quantity_purchased);
            if (remaining <= 0) return null;
            return {
              lineKey: `rx:${rx.id}`,
              inventory_item_id: entry.id,
              item_name: fresh?.item_name || entry.item_name,
              petId: linePetId,
              petName: entry.petName || "",
              petNames: entry.petNames || [],
              item_type: "Medicine",
              quantity: remaining,
              unit_price: Number((fresh?.unit_price ?? entry.unit_price) || 0),
              available: Number(fresh?.quantity || 0),
              deduct_inventory: true,
              locked: true,
              qtyLocked: false,
              prescriptionId: rx.id,
              prescribedQuantity: Number(rx.prescribed_quantity),
              totalPurchased: Number(rx.total_quantity_purchased),
              remainingQuantity: remaining,
            };
          }).filter(Boolean);
        }

        setCart([...otherLines, ...medicineLines]);
        setPrescriptions(rxRows);
      } catch (loadError) {
        if (!cancelled) setBillingError(loadError.message || "Unable to load this consultation.");
      } finally {
        if (!cancelled) setLoadingBilling(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [billingId, prescriptionId, invoiceKind]);

  // Multi-pet visit: the vet's items are shown grouped under each pet.
  const isMultiPetBill = invoiceKind === "Consultation" && (billing?.pets?.length || 0) > 1;
  const petNameById = useMemo(() => new Map((billing?.pets || []).map((pet) => [pet.id, pet.pet_name])), [billing]);
  const lockedLinesByPet = useMemo(() => {
    const groups = new Map();
    cart.filter((line) => line.locked).forEach((line) => {
      const key = line.petId || "";
      if (!groups.has(key)) groups.set(key, { petId: key, petName: line.petName || petNameById.get(key) || "", lines: [] });
      groups.get(key).lines.push(line);
    });
    return Array.from(groups.values());
  }, [cart, petNameById]);

  const itemsSubtotal = useMemo(() => cart.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_price || 0), 0), [cart]);
  const effectiveCheckupFee = includeCheckupFee ? Number(checkupFee || 0) : 0;
  const subtotal = effectiveCheckupFee + itemsSubtotal;
  // The PWD/Senior Citizen discount has been removed. No discount is ever
  // applied automatically or otherwise -- total always equals subtotal.
  const totalAmount = subtotal;
  const splitTotal = Number(splitPayment.cash || 0) + Number(splitPayment.digital || 0);
  const isGcash = paymentMethod === "GCash";
  // A Split Payment whose digital portion is GCash needs a real PayMongo QR
  // for that portion too -- the Cash portion is still collected up front by
  // staff as today, only the GCash slice goes through PayMongo.
  const splitGcashAmount = paymentMethod === "Split Payment" && splitPayment.digitalMethod === "GCash" ? Number(splitPayment.digital || 0) : 0;
  const isSplitWithGcash = splitGcashAmount > 0;
  const recordedAmountPaid = paymentMethod === "Split Payment" ? splitTotal : Number(amountPaid || 0);
  const changeAmount = paymentMethod === "Cash" ? Math.max(0, recordedAmountPaid - totalAmount) : 0;

  useEffect(() => {
    if (!isGcash && paymentMethod !== "Split Payment" && !amountTouched) setAmountPaid(totalAmount.toFixed(2));
  }, [amountTouched, isGcash, paymentMethod, totalAmount]);

  function addToCart(inventoryItem) {
    setCart((current) => {
      const currentLine = current.find((line) => line.inventory_item_id === inventoryItem.id && !line.locked);
      if (currentLine) return current.map((line) => line.inventory_item_id === inventoryItem.id && !line.locked ? { ...line, quantity: Number(line.quantity) + 1 } : line);
      return [...current, { lineKey: `extra:${inventoryItem.id}`, inventory_item_id: inventoryItem.id, item_name: inventoryItem.item_name, item_type: guessItemType(inventoryItem), quantity: 1, unit_price: Number(inventoryItem.unit_price || 0), available: Number(inventoryItem.quantity || 0), deduct_inventory: true, locked: false }];
    });
    setItemSearch(""); setItemResults([]); setItemFocused(false);
  }
  // A locked line stays vet-selected and can never be removed. Its quantity
  // is only editable when it is a prescribed Medicine -- services and lab
  // tests the vet actually rendered stay fixed at qty 1.
  // Lines are addressed by lineKey, not item id: one item can appear on
  // several lines (one per pet), and each must change on its own.
  function updateCartLine(lineKey, patch) { setCart((current) => current.map((line) => line.lineKey === lineKey && (!line.locked || !line.qtyLocked) ? { ...line, ...patch } : line)); }
  function removeCartLine(lineKey) { setCart((current) => current.filter((line) => line.lineKey !== lineKey || line.locked)); }
  function resetForm() { setIncludeCheckupFee(invoiceKind === "Consultation" && !billing?.alreadyBilled); setCheckupFee(String(billing?.consultationFee ?? 500)); setPaymentMethod("Cash"); setAmountPaid(""); setAmountTouched(false); setSplitPayment({ cash: "", digital: "", digitalMethod: "GCash" }); setNotes(""); setError(""); setPaymentFieldErrors({}); setItemSearchOpen(false); }

  // The medicine will be picked up from elsewhere -- drop it from this cart
  // and stop asking about it until staff re-opens this consultation.
  async function handleElsewhere(line) {
    if (rxBusyId) return;
    setError("");
    setRxBusyId(line.prescriptionId);
    try {
      await markPrescriptionElsewhere(line.prescriptionId, profile);
      setCart((current) => current.filter((entry) => entry.prescriptionId !== line.prescriptionId));
      setPrescriptions((current) => current.map((rx) => (rx.id === line.prescriptionId ? { ...rx, fulfillment_status: "Purchasing Elsewhere" } : rx)));
    } catch (elsewhereError) {
      setError(elsewhereError.message || "Unable to update this prescription.");
    } finally {
      setRxBusyId(null);
    }
  }

  function handleBack() {
    if (billing || cart.length > 0) { setShowLeaveConfirm(true); return; }
    navigate("/staff/transactions");
  }

  function stopGcashTimers() { if (gcashPollRef.current) window.clearInterval(gcashPollRef.current); if (gcashTimerRef.current) window.clearInterval(gcashTimerRef.current); gcashPollRef.current = null; gcashTimerRef.current = null; }
  function closeGcashModal() {
    const pendingId = gcashModal?.transactionId;
    stopGcashTimers();
    gcashPendingTransactionRef.current = null;
    setGcashModal(null);
    // The transaction row was already created (status "Pending") so the
    // PayMongo webhook has something to settle -- closing here without a
    // completed payment must void it, not leave it looking like a still-
    // active sale in Payment Transaction History. Nothing was ever deducted
    // from stock yet (pawcruz_checkout_pos_transaction only deducts
    // inventory once payment_status is already 'Paid'), so there's nothing
    // for the void to restore. Best-effort: the modal is already closed
    // either way, so a failure here just logs instead of blocking the user.
    if (pendingId) {
      reverseTransaction({ transactionId: pendingId, reason: "GCash payment was not completed." }, profile).catch((voidError) => {
        console.error("Unable to void the abandoned GCash transaction.", voidError);
      });
    }
  }

  async function handleCheckout() {
    if (submitting) return;
    setError("");
    setPaymentFieldErrors({});
    if (!billing) { setError("This consultation could not be loaded."); return; }
    // The same item can be on several lines (one per pet), so check stock
    // against the total quantity of that item across the whole cart.
    const qtyByItem = new Map();
    cart.forEach((line) => { if (line.inventory_item_id) qtyByItem.set(line.inventory_item_id, (qtyByItem.get(line.inventory_item_id) || 0) + Number(line.quantity || 0)); });
    const overStock = cart.find((line) => line.inventory_item_id && qtyByItem.get(line.inventory_item_id) > Number(line.available));
    if (overStock) { setError(`Only ${overStock.available} ${overStock.item_name} left in stock for all pets in this bill. Reduce the quantity.`); return; }
    const overPrescribed = cart.find((line) => line.prescriptionId && Number(line.quantity) > Number(line.remainingQuantity));
    if (overPrescribed) { setError(`Only ${overPrescribed.remainingQuantity} ${overPrescribed.item_name} remaining on this prescription.`); return; }
    // A typed-in amount is required -- an explicit 0 is still allowed (the
    // invoice is then recorded as Unpaid and the balance collected later via
    // Collect Balance), but the field can no longer be left blank.
    if (!isGcash && paymentMethod !== "Split Payment" && !String(amountPaid ?? "").trim()) {
      setPaymentFieldErrors({ amountPaid: "Amount paid is required." });
      setError("Please enter the amount paid before completing the transaction.");
      focusFirstInvalidField({ amountPaid: amountPaidFieldRef.current }, { amountPaid: true });
      return;
    }
    if (!isGcash && paymentMethod !== "Split Payment" && (!Number.isFinite(recordedAmountPaid) || recordedAmountPaid < 0)) {
      setPaymentFieldErrors({ amountPaid: "Enter a valid payment amount." });
      setError("Please fix the highlighted field before continuing.");
      focusFirstInvalidField({ amountPaid: amountPaidFieldRef.current }, { amountPaid: true });
      return;
    }
    if (paymentMethod === "Split Payment" && (!splitPayment.digitalMethod || Number(splitPayment.cash || 0) < 0 || Number(splitPayment.digital || 0) < 0)) {
      setPaymentFieldErrors({ split: "Enter valid split-payment amounts and a digital payment method." });
      setError("Please fix the highlighted field(s) before continuing.");
      focusFirstInvalidField({ split: splitCashFieldRef.current }, { split: true });
      return;
    }

    const needsGcashQr = isGcash || isSplitWithGcash;
    const paymentStatus = needsGcashQr
      ? "Pending"
      : recordedAmountPaid <= 0 ? "Unpaid" : recordedAmountPaid < totalAmount ? "Partially Paid" : "Paid";

    setSubmitting(true);
    try {
      // One bill per visit. If another bill for this visit appeared after
      // this screen was loaded (double-click, a second staff member, a
      // retry), reuse it instead of creating a second one.
      if (invoiceKind === "Consultation" && billing.queueEntryId) {
        const visitBills = await getTransactionsForQueueEntry(billing.queueEntryId);
        const activeBills = visitBills.filter((bill) => !["Voided", "Cancelled"].includes(bill.payment_status));
        const pendingBills = activeBills.filter((bill) => bill.payment_status === "Pending");
        const payablePending = pendingBills.find((bill) => bill.paymongo_checkout_url);
        if (payablePending) {
          // A real GCash QR for this visit is still open -- show that one
          // instead of charging the owner twice. Closing it cancels it.
          const qrDataUrl = await QRCode.toDataURL(payablePending.paymongo_checkout_url, { width: 320, margin: 1 });
          gcashPendingTransactionRef.current = payablePending;
          setGcashModal({ transactionId: payablePending.id, qrDataUrl, secondsLeft: GCASH_EXPIRY_SECONDS, status: "waiting", amount: Number(payablePending.split_payment_details?.GCash ?? payablePending.total_amount ?? 0), orNumber: payablePending.or_number });
          setError(`A GCash payment for this visit is already waiting (${payablePending.or_number}). Showing it again — close it to cancel and choose another payment method.`);
          return;
        }
        // A Pending bill with no GCash link was a failed attempt: it can never
        // be paid, so cancel it and carry on with this checkout.
        for (const bill of pendingBills) {
          // eslint-disable-next-line no-await-in-loop
          await reverseTransaction({ transactionId: bill.id, reason: "GCash payment link was never created (failed attempt)." }, profile);
        }
        const settledBills = activeBills.filter((bill) => bill.payment_status !== "Pending");
        if (!billing.alreadyBilled && settledBills.length) {
          const existing = settledBills[settledBills.length - 1];
          setError(`This visit was already billed (${existing.or_number}, ${existing.payment_status}). No new bill was created.`);
          return;
        }
      }

      const transactionId = await checkoutTransaction({
        petId: billing.petId,
        ownerId: billing.ownerId,
        checkupFee: effectiveCheckupFee,
        paymentMethod,
        paymentStatus,
        discountAmount: 0,
        amountPaid: needsGcashQr ? 0 : recordedAmountPaid,
        changeAmount: needsGcashQr ? 0 : changeAmount,
        splitPaymentDetails: paymentMethod === "Split Payment" ? { Cash: Number(splitPayment.cash || 0), [splitPayment.digitalMethod]: Number(splitPayment.digital || 0) } : null,
        notes,
        items: cart.filter((line) => Number(line.quantity) > 0),
        medicalRecordId: billing.primaryMedicalRecordId,
        appointmentId: billing.appointmentId,
        queueEntryId: billing.queueEntryId,
        invoiceKind,
      }, profile);
      const savedTransaction = await getTransactionById(transactionId);

      if (needsGcashQr) {
        // The Split Payment case only charges its GCash portion through
        // PayMongo -- the Cash portion was already collected up front by
        // staff, exactly as it is today.
        const gcashChargeAmount = isGcash ? totalAmount : splitGcashAmount;
        let checkoutUrl;
        try {
          ({ checkoutUrl } = await initiateGcashPayment(transactionId, gcashChargeAmount));
        } catch (gcashError) {
          // The bill was created but no GCash link was made -- cancel it now
          // so it can't block or zero out the next attempt for this visit.
          await reverseTransaction({ transactionId, reason: "GCash payment could not be started." }, profile).catch(() => {});
          throw gcashError;
        }
        const qrDataUrl = await QRCode.toDataURL(checkoutUrl, { width: 320, margin: 1 });
        gcashPendingTransactionRef.current = savedTransaction;
        setGcashModal({ transactionId, qrDataUrl, secondsLeft: GCASH_EXPIRY_SECONDS, status: "waiting", amount: gcashChargeAmount, orNumber: savedTransaction.or_number });
        // Not reset here -- only once the payment is actually confirmed
        // (below, alongside setSuccessReceipt), same as the Cash path. If
        // the QR is cancelled or expires, the form must still show exactly
        // what was there before -- cart, checkup fee, notes, everything.
        return;
      }

      setSuccessReceipt(savedTransaction);
      resetForm();
    } catch (checkoutError) {
      setError(checkoutError.message || "Unable to complete the transaction.");
    } finally {
      setSubmitting(false);
    }
  }

  useEffect(() => {
    if (gcashStatus !== "waiting" || !gcashTransactionId) return undefined;
    let tick = 0;
    gcashPollRef.current = window.setInterval(async () => {
      try {
        // Backup for the PayMongo webhook: every other tick (~7s), ask
        // PayMongo directly whether the customer has paid. If so this marks
        // the bill Paid, and the status read just below picks it up.
        tick += 1;
        if (tick % 2 === 0) await checkGcashPayment(gcashTransactionId);
        const transaction = await pollTransactionStatus(gcashTransactionId, { timeoutMs: 2500, intervalMs: 1000 });
        if (["Paid", "Partially Paid"].includes(transaction.payment_status)) { stopGcashTimers(); setGcashModal((current) => current ? { ...current, status: "paid" } : current); }
        if (["Cancelled", "Voided"].includes(transaction.payment_status)) { stopGcashTimers(); setGcashModal((current) => current ? { ...current, status: "cancelled" } : current); }
      } catch (pollError) { console.error("Unable to poll GCash payment status.", pollError); }
    }, 3500);
    gcashTimerRef.current = window.setInterval(() => setGcashModal((current) => { if (!current || current.status !== "waiting") return current; if (current.secondsLeft <= 1) { stopGcashTimers(); return { ...current, secondsLeft: 0, status: "expired" }; } return { ...current, secondsLeft: current.secondsLeft - 1 }; }), 1000);
    return () => stopGcashTimers();
  }, [gcashStatus, gcashTransactionId]);

  useEffect(() => {
    if (gcashStatus !== "paid" || !gcashPendingTransactionRef.current) return;
    const transactionId = gcashPendingTransactionRef.current.id;
    getTransactionById(transactionId).then((transaction) => {
      setSuccessReceipt(transaction);
      resetForm();
    }).catch((loadError) => setError(loadError.message || "Payment was confirmed but the receipt could not be loaded."));
    gcashPendingTransactionRef.current = null;
    setGcashModal(null);
  }, [gcashStatus]);

  useEffect(() => stopGcashTimers, []);

  useEffect(() => {
    if (!successReceipt) return undefined;
    setRedirectSeconds(5);
    const countdown = window.setInterval(() => setRedirectSeconds((seconds) => Math.max(0, seconds - 1)), 1000);
    const redirect = window.setTimeout(() => {
      navigate("/staff/transactions");
    }, 5000);
    return () => { window.clearInterval(countdown); window.clearTimeout(redirect); };
  }, [navigate, successReceipt]);

  return <AppShell profile={profile} title="Process Payment"><div className="transaction-module">
    {error && <div className="error">{error}</div>}
    <div className="pos-grid"><section className="card pos-main">
      <div className="pos-card-head">
        <h2><Stethoscope size={22} /> Process Payment</h2>
        <button type="button" className="pos-back-btn" onClick={handleBack}><ArrowLeft size={16} /> Back to Transactions</button>
      </div>

      {invoiceKind === "Prescription Follow-up" && <div className="consult-notes"><div><span>Continue Purchase</span><p>This invoice covers only the remaining quantity of one previously prescribed medicine. No checkup fee is applied.</p></div></div>}

      <label className="field-label">{invoiceKind === "Prescription Follow-up" ? "Veterinarian prescription being purchased" : "Consultation being billed"}</label>
      {loadingBilling ? <div className="results-empty">Loading…</div> :
       billingError ? <div className="error">{billingError}</div> :
       billing && <div className="consult-summary">
        <div className="consult-summary-row"><span>Pet owner</span><strong>{billing.owner?.full_name || "—"}</strong></div>
        <div className="consult-summary-row"><span>{billing.pets?.length > 1 ? `Pets (${billing.pets.length})` : "Pet"}</span><strong>{billing.pets?.length > 1 ? billing.pets.map((pet) => `${pet.pet_name}${pet.species ? ` · ${pet.species}` : ""}`).join(", ") : <>{billing.pet?.pet_name || "—"}{billing.pet?.species ? ` · ${billing.pet.species}` : ""}</>}</strong></div>
        <div className="consult-summary-row"><span>Veterinarian</span><strong>{billing.veterinarian?.full_name || "—"}</strong></div>
        <div className="consult-summary-row"><span>Queue No.</span><strong>{billing.queueNumber || "—"}</strong></div>
      </div>}

      {billing?.petsWithoutRecord?.length > 0 && <div className="owner-balance-note"><TriangleAlert size={18} /> No medical record yet for {billing.petsWithoutRecord.join(", ")}. Their checkup fee and items are not included in this bill.</div>}

      {billing && ownerBalance > 0 && <div className="owner-balance-note"><Wallet size={18} /> This owner has an outstanding balance of {money(ownerBalance)} on other invoices.</div>}

      {billing && (billing.diagnosis || billing.treatment || billing.veterinarianNotes) && <div className="consult-notes">
        {billing.diagnosis && <div><span>Diagnosis</span><p>{billing.diagnosis}</p></div>}
        {billing.treatment && <div><span>Treatment</span><p>{billing.treatment}</p></div>}
        {billing.veterinarianNotes && <div><span>Veterinarian Notes</span><p>{billing.veterinarianNotes}</p></div>}
      </div>}

      {invoiceKind === "Consultation" && <>
        <label className="field-label"><PackageSearch size={16} /> Services, lab tests &amp; prescribed medicines from the consultation</label>
        {loadingBilling ? <div className="results-empty">Loading the veterinarian's chosen items…</div> : cart.filter((line) => line.locked).length === 0 ? <div className="results-empty">No items were recorded for this consultation.</div> : <div className="locked-items">{lockedLinesByPet.map((group) => <React.Fragment key={group.petId || "visit"}>{isMultiPetBill && <div className="locked-pet-head">{group.petName || "Pet"}</div>}{group.lines.map((line) => <div className="locked-item" key={line.lineKey}><span>{line.item_name}{!line.qtyLocked && " (prescribed — quantity adjustable below)"}</span><span>{money(line.unit_price)}</span></div>)}</React.Fragment>)}</div>}
      </>}

      <div className="extra-items-row">
        <label className="field-label"><PackageSearch size={16} /> Additional products</label>
        <button type="button" className="add-toggle-btn" onClick={() => setItemSearchOpen((open) => !open)} disabled={!billing}><Plus size={15} /> {itemSearchOpen ? "Hide" : "Add"}</button>
      </div>
      {itemSearchOpen && <>
        <div className="search-box"><Search size={18} /><input placeholder="Search inventory by item name or asset code" value={itemSearch} onChange={(event) => setItemSearch(event.target.value)} onFocus={() => setItemFocused(true)} onBlur={() => window.setTimeout(() => setItemFocused(false), 150)} autoFocus /></div>
        {(itemSearch.trim() || itemFocused) && <div className="results-list">{itemLoading && <div className="results-empty">Searching…</div>}{!itemLoading && itemResults.length === 0 && <div className="results-empty">No inventory items found.</div>}{itemResults.map((item) => <button type="button" key={item.id} className="result-row" disabled={Number(item.quantity) <= 0} onMouseDown={() => addToCart(item)}><span><strong>{item.item_name}</strong> · {item.category}</span><span className="muted">{money(item.unit_price)} · {item.quantity} {item.unit} in stock</span></button>)}</div>}
      </>}

      <label className="field-label cart-section-label"><ShoppingCart size={16} /> Cart</label>
      {cart.length === 0 ? <div className="results-empty cart-empty"><ShoppingCart size={18} /> No tests, medicines, or products added yet.</div> : <div className="cart-grid"><div className="cart-grid-row cart-grid-header"><div>Item</div><div>Type</div><div>Qty</div><div>Unit Price</div><div>Amount</div><div /></div>{cart.map((line) => {
        const isMedicine = Boolean(line.prescriptionId);
        const qtyMax = isMedicine ? Math.min(line.remainingQuantity, line.available) : line.available;
        return <div className="cart-grid-row" key={line.lineKey}>
          <div className="cart-cell-item">
            {line.item_name}
            {isMultiPetBill && line.locked && line.petName && <span className="locked-badge pet">For {line.petName}</span>}
            {isMedicine && <span className="locked-badge rx">Prescribed</span>}
            {isMedicine && <div className="rx-meta">
              <small>Prescribed {line.prescribedQuantity} · Purchased {line.totalPurchased} · Remaining {line.remainingQuantity}</small>
            </div>}
          </div>
          <div className="cart-cell-type">{line.item_type}</div>
          <div className="cart-cell-qty">{(!line.locked || !line.qtyLocked) ? <div className="qty-cell"><div className="qty-stepper"><button type="button" disabled={isMedicine && Number(line.quantity) <= 0} onClick={() => updateCartLine(line.lineKey, { quantity: Math.max(isMedicine ? 0 : 1, Number(line.quantity) - 1) })}><Minus size={14} /></button><input type="number" min={isMedicine ? 0 : 1} max={qtyMax} value={line.quantity} onChange={(event) => updateCartLine(line.lineKey, { quantity: event.target.value })} /><button type="button" disabled={Number(line.quantity) >= qtyMax} title={Number(line.available) <= 0 ? "Out of stock" : Number(line.quantity) >= qtyMax ? `Maximum is ${qtyMax}` : undefined} onClick={() => { updateCartLine(line.lineKey, { quantity: Math.min(qtyMax, Number(line.quantity) + 1) }); setAmountTouched(false); }}><Plus size={14} /></button></div>{isMedicine && <label className="skip-toggle"><input type="checkbox" checked={Number(line.quantity) <= 0} disabled={qtyMax <= 0} onChange={(event) => { updateCartLine(line.lineKey, { quantity: event.target.checked ? 0 : Math.min(qtyMax, 1) }); setAmountTouched(false); }} /> Skip for now</label>}{Number(line.available) <= 0 ? <small className="qty-limit-note">Out of stock. Restock it in Inventory or mark it Elsewhere.</small> : Number(line.quantity) >= qtyMax && qtyMax > 0 && <small className="qty-limit-note">Max {qtyMax} ({qtyMax === Number(line.available) && qtyMax < Number(line.remainingQuantity ?? Infinity) ? "in stock" : "remaining"})</small>}</div> : <div className="locked-qty-cell"><strong>{line.quantity}</strong><span className="locked-badge">Vet-selected</span></div>}</div>
          <div className="cart-cell-price">{money(line.unit_price)}</div>
          <div className="cart-cell-total">{money(Number(line.quantity) * Number(line.unit_price))}</div>
          <div className="cart-cell-action">
            {!line.locked && <button type="button" className="icon-btn" onClick={() => removeCartLine(line.lineKey)} aria-label={`Remove ${line.item_name}`}><Trash2 size={17} /></button>}
            {isMedicine && invoiceKind === "Consultation" && <button type="button" className="elsewhere-btn" disabled={rxBusyId === line.prescriptionId} onClick={() => handleElsewhere(line)} title="Void this prescribed item from the cart" aria-label={`Void ${line.item_name}`}>Void</button>}
          </div>
        </div>;
      })}</div>}

      {invoiceKind === "Consultation" && prescriptions.some((rx) => ["Fully Purchased", "Purchasing Elsewhere"].includes(rx.fulfillment_status)) && <>
        <label className="field-label">Other prescriptions from this visit</label>
        <div className="locked-items">
          {prescriptions.filter((rx) => ["Fully Purchased", "Purchasing Elsewhere"].includes(rx.fulfillment_status)).map((rx) => (
            <div className="locked-item" key={rx.id}><span>{rx.item_name}{isMultiPetBill && petNameById.get(rx.pet_id) ? ` (${petNameById.get(rx.pet_id)})` : ""} — {rx.fulfillment_status}</span><span>{rx.total_quantity_purchased}/{rx.prescribed_quantity}</span></div>
          ))}
        </div>
      </>}

      <div className="fee-row"><div><label className="field-label toggle-label"><input type="checkbox" className="inline-checkbox" checked={includeCheckupFee} disabled={billing?.alreadyBilled} onChange={(event) => setIncludeCheckupFee(event.target.checked)} /> Checkup fee (PHP){invoiceKind === "Consultation" && billing?.pets?.length > 1 ? ` — ${billing.petsWithRecordCount ?? (billing.pets.length - (billing.petsWithoutRecord?.length || 0))} pets` : ""}</label><input type="number" min="0" step="0.01" value={checkupFee} disabled={!includeCheckupFee} readOnly className={!includeCheckupFee ? "fee-disabled" : ""} />{billing?.alreadyBilled ? <span className="muted fee-off-note">Already collected earlier for this visit.</span> : !includeCheckupFee && <span className="muted fee-off-note">Off — product-only POS sale.</span>}</div><div><label className="field-label">Payment method</label><select value={paymentMethod} onChange={(event) => { setPaymentMethod(event.target.value); setAmountTouched(false); }}>{PAYMENT_METHODS.map((method) => <option key={method}>{method}</option>)}</select></div></div>

      {paymentMethod === "Split Payment" ? <div className="split-payment-form"><label>Cash portion<input ref={splitCashFieldRef} className={invalidClass(paymentFieldErrors, "split")} type="number" min="0" step="0.01" value={splitPayment.cash} onChange={(event) => { setSplitPayment((current) => ({ ...current, cash: event.target.value })); if (paymentFieldErrors.split) setPaymentFieldErrors({}); }} placeholder="0.00" /></label><label>{splitPayment.digitalMethod} portion<input ref={splitDigitalFieldRef} className={invalidClass(paymentFieldErrors, "split")} type="number" min="0" step="0.01" value={splitPayment.digital} onChange={(event) => { setSplitPayment((current) => ({ ...current, digital: event.target.value })); if (paymentFieldErrors.split) setPaymentFieldErrors({}); }} placeholder="0.00" /></label><label>Digital method<select value={splitPayment.digitalMethod} onChange={(event) => setSplitPayment((current) => ({ ...current, digitalMethod: event.target.value }))}>{PAYMENT_METHODS.filter((method) => !["Cash", "Split Payment"].includes(method)).map((method) => <option key={method}>{method}</option>)}</select></label>{paymentFieldErrors.split && <span className="field-error-text">{paymentFieldErrors.split}</span>}<p>Total received: <b>{money(splitTotal)}</b></p></div> : isGcash ? <div className="online-payment-note"><CreditCard size={18} /> GCash is saved as <b>Pending</b>; inventory is deducted only after PayMongo confirms payment.</div> : <div className="payment-amount-row"><label>Amount paid<input ref={amountPaidFieldRef} className={invalidClass(paymentFieldErrors, "amountPaid")} type="number" min="0" max={totalAmount.toFixed(2)} step="0.01" value={amountPaid} onChange={(event) => { const raw = event.target.value; const numeric = Number(raw); const clamped = Number.isFinite(numeric) && numeric > totalAmount ? totalAmount.toFixed(2) : raw; setAmountPaid(clamped); setAmountTouched(true); if (paymentFieldErrors.amountPaid) setPaymentFieldErrors({}); }} placeholder="0.00" />{paymentFieldErrors.amountPaid && <span className="field-error-text">{paymentFieldErrors.amountPaid}</span>}</label><div><span>Change</span><strong>{money(changeAmount)}</strong></div></div>}
      <label className="field-label notes-section-label">Notes<span className="optional-mark"> (Optional)</span></label>
      <textarea className="notes-input" value={notes} onChange={(event) => setNotes(event.target.value)} />
      <div className="totals"><div><span>Checkup fee</span><span>{money(effectiveCheckupFee)}</span></div><div><span>Items</span><span>{money(itemsSubtotal)}</span></div><div className="vat-row"><span>VATable sales</span><span>{money(vatBreakdown(totalAmount).vatableSales)}</span></div><div className="vat-row"><span>VAT (12%)</span><span>{money(vatBreakdown(totalAmount).vat)}</span></div><div className="vat-note">Prices are VAT-inclusive.</div><div className="grand-total"><span>Total amount due</span><span>{money(totalAmount)}</span></div></div>
      <button type="button" className="checkout-btn" disabled={submitting || loadingBilling || !billing} onClick={handleCheckout}><Banknote size={18} />{submitting ? ((isGcash || isSplitWithGcash) ? "Preparing GCash QR…" : "Completing transaction…") : isGcash ? "Pay with GCash" : isSplitWithGcash ? `Generate GCash QR for ${money(splitGcashAmount)}` : "Complete Transaction"}</button>
    </section></div>

    {successReceipt && <div className="receipt-overlay" role="dialog" aria-modal="true" aria-label="Transaction complete"><div className="receipt-card"><button type="button" className="icon-btn receipt-close" onClick={() => navigate("/staff/transactions")} aria-label="Close invoice"><X size={19} /></button><h2>Transaction Complete</h2><strong className="receipt-or">{successReceipt.or_number || successReceipt.id}</strong><p className="muted">{successReceipt.pet?.pet_name || "—"} · {successReceipt.owner?.full_name || "—"}</p>{receiptRows(successReceipt).map((line) => <div className="receipt-line" key={line.id}><span>{line.item_name} × {line.quantity}</span><span>{money(line.line_total)}</span></div>)}{Number(successReceipt.discount_amount) > 0 && <div className="receipt-line"><span>Discount</span><span>-{money(successReceipt.discount_amount)}</span></div>}<div className="receipt-line receipt-total"><span>Total</span><span>{money(successReceipt.total_amount)}</span></div><div className="receipt-line"><span>Amount paid</span><span>{money(successReceipt.amount_paid)}</span></div>{remainingBalance(successReceipt) > 0 && <div className="receipt-line receipt-balance"><span>Remaining Balance</span><span>{money(remainingBalance(successReceipt))}</span></div>}<button type="button" className="receipt-print" onClick={() => printPreview.showHtml(buildReceiptHtml(successReceipt), `Invoice ${successReceipt.or_number || ""}`)}><Printer size={17} /> Print Invoice</button><p className="receipt-redirect">Redirecting to Payment Transaction History in {redirectSeconds} second{redirectSeconds === 1 ? "" : "s"}…</p></div></div>}

    {gcashModal && (
      <div className="receipt-overlay" role="dialog" aria-modal="true" aria-label="GCash payment">
        <div className="gcash-modal">
          <div className="gcash-modal-header">
            <span className="gcash-badge"><Wallet size={16} /> GCash Payment</span>
            {gcashModal.status === "waiting" && (
              <button type="button" className="icon-btn gcash-close" onClick={closeGcashModal} aria-label="Cancel GCash payment">
                <X size={18} />
              </button>
            )}
          </div>

          {gcashModal.status === "waiting" && (
            <>
              <div className="gcash-amount">
                <span>Amount to Pay</span>
                <strong>{money(gcashModal.amount)}</strong>
                {gcashModal.orNumber && <small>{gcashModal.orNumber}</small>}
              </div>

              <p className="gcash-instruction">Open the GCash app and scan this code to pay</p>

              <div className="gcash-qr-frame">
                <img src={gcashModal.qrDataUrl} alt="GCash payment QR code" className="gcash-qr" />
              </div>

              <div className="gcash-timer">
                <div className="gcash-timer-track">
                  <div className="gcash-timer-fill" style={{ width: `${(gcashModal.secondsLeft / GCASH_EXPIRY_SECONDS) * 100}%` }} />
                </div>
                <span><Loader2 size={14} className="spin" /> Waiting for payment · expires in {Math.floor(gcashModal.secondsLeft / 60)}:{String(gcashModal.secondsLeft % 60).padStart(2, "0")}</span>
              </div>

              <button type="button" className="link-btn gcash-cancel" onClick={closeGcashModal}>Cancel payment</button>
            </>
          )}

          {gcashModal.status === "expired" && (
            <div className="gcash-result">
              <div className="gcash-result-icon"><Clock size={26} /></div>
              <p className="gcash-status-text err">This QR code expired before the customer paid.</p>
              <button type="button" className="checkout-btn" onClick={closeGcashModal}>Close</button>
            </div>
          )}

          {gcashModal.status === "cancelled" && (
            <div className="gcash-result">
              <div className="gcash-result-icon"><X size={26} /></div>
              <p className="gcash-status-text err">The GCash payment was not completed.</p>
              <button type="button" className="checkout-btn" onClick={closeGcashModal}>Close</button>
            </div>
          )}
        </div>
      </div>
    )}

    <ConfirmDialog
      open={showLeaveConfirm}
      title="Leave this payment?"
      description="Any cart changes you've made will be discarded. Nothing is billed until you complete this transaction."
      confirmLabel="Yes, Leave"
      cancelLabel="Stay Here"
      tone="danger"
      onConfirm={() => { setShowLeaveConfirm(false); resetForm(); navigate("/staff/transactions"); }}
      onCancel={() => setShowLeaveConfirm(false)}
    />

    <PrintPreviewModal
      open={!!printPreview.preview}
      title={printPreview.preview?.title}
      src={printPreview.preview?.src}
      html={printPreview.preview?.html}
      onDownload={printPreview.preview?.onDownload}
      showPrint={printPreview.preview?.showPrint}
      onClose={printPreview.close}
    />

    <style>{styles}</style>
  </div></AppShell>;
}

export default function TransactionHistoryPage({ profile }) {
  return <AppShell profile={profile} title="POS"><div className="transaction-module">
    <PendingBillingAndOutstanding profile={profile} />
    <PaymentTransactionHistory profile={profile} />
    <style>{styles}</style>
  </div></AppShell>;
}
