import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

import {
  cancelPendingGcashTransaction,
  getTransactionById,
} from "../../services/transactionService";

// Where PayMongo sends the CUSTOMER after the GCash screen -- usually the pet
// owner's own phone, which isn't logged in to PawCruz. So this page is public
// and only shows a simple result. The staff's checkout screen is told about
// the payment separately (the PayMongo webhook marks the bill Paid), and that
// screen shows the receipt.
export default function GcashPaymentResult() {
  const [searchParams] = useSearchParams();
  const transactionId = searchParams.get("tx");
  const result = searchParams.get("result");
  const [status, setStatus] = useState(result === "failed" ? "checking" : "success");

  useEffect(() => {
    if (result !== "failed" || !transactionId) {
      if (result === "failed") setStatus("failed");
      return undefined;
    }
    let cancelled = false;
    // A failed/cancelled GCash attempt must not stay Pending: cancel it so
    // the visit goes back to the Pending Billing Queue (same as before).
    (async () => {
      try {
        const transaction = await getTransactionById(transactionId);
        if (transaction?.payment_status === "Pending") {
          await cancelPendingGcashTransaction(transactionId, "GCash payment failed or was cancelled.");
        }
      } catch {
        // Nothing for the customer to do here -- staff can still cancel it.
      } finally {
        if (!cancelled) setStatus("failed");
      }
    })();
    return () => { cancelled = true; };
  }, [result, transactionId]);

  return (
    <div className="gcash-result-page">
      <style>{`
        .gcash-result-page{min-height:100vh;display:grid;place-items:center;padding:24px 16px;box-sizing:border-box;background:linear-gradient(160deg,#e6f6fd,#bfe3f4);font-family:Poppins,Arial,sans-serif;color:#1d3a4a}
        .gcash-result-card{width:min(420px,100%);background:#fff;border-radius:22px;padding:34px 26px;text-align:center;box-shadow:0 18px 44px rgba(16,50,67,.18)}
        .gcash-result-card h1{margin:16px 0 8px;font-size:24px}
        .gcash-result-card p{margin:0;color:#536b78;font-size:15px;line-height:1.55}
        .gcash-result-icon{width:72px;height:72px;margin:0 auto;border-radius:50%;display:grid;place-items:center}
        .gcash-result-icon.ok{background:#e6f7ee;color:#1f8550}
        .gcash-result-icon.bad{background:#fbe9e9;color:#b33d35}
        .gcash-result-icon.wait{background:#e7f0ff;color:#2c5ab5}
        .gcash-result-brand{margin-top:22px;color:#7b909b;font-size:13px;font-weight:700}
        .gcash-result-spin{animation:gcash-result-spin 1s linear infinite}
        @keyframes gcash-result-spin{to{transform:rotate(360deg)}}
      `}</style>
      <div className="gcash-result-card">
        {status === "success" && (
          <>
            <div className="gcash-result-icon ok"><CheckCircle2 size={40} /></div>
            <h1>Payment sent</h1>
            <p>Thank you! Your GCash payment was sent. The clinic staff will see it on their screen and give you your receipt. You can close this page.</p>
          </>
        )}
        {status === "checking" && (
          <>
            <div className="gcash-result-icon wait"><Loader2 size={40} className="gcash-result-spin" /></div>
            <h1>One moment…</h1>
            <p>Updating your payment.</p>
          </>
        )}
        {status === "failed" && (
          <>
            <div className="gcash-result-icon bad"><XCircle size={40} /></div>
            <h1>Payment not completed</h1>
            <p>The GCash payment was cancelled or did not go through. No money was taken. Please tell the clinic staff so they can try again or use another payment method.</p>
          </>
        )}
        <div className="gcash-result-brand">PawCruz Veterinary Clinic</div>
      </div>
    </div>
  );
}
