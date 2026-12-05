import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Backup for the PayMongo webhook. While the staff's GCash QR is open, the
// app calls this every few seconds to ASK PayMongo whether the customer has
// paid, instead of only waiting for PayMongo to send the webhook.
//
//   source "pending"            -> not paid yet, keep waiting
//   source "chargeable"         -> customer approved it: charge it and mark
//                                  the bill Paid (same as the webhook does)
//   source "paid"               -> already charged (e.g. by the webhook):
//                                  just make sure the bill is Paid
//   source "expired"/"cancelled"-> cancel the Pending bill
//
// Safe to run alongside the webhook: whichever charges first wins, and
// settling a bill that is already Paid does nothing.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const { transactionId } = await req.json();
    if (!transactionId) return json({ error: "transactionId is required." }, 400);

    const secretKey = Deno.env.get("PAYMONGO_SECRET_KEY");
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!secretKey || !supabaseUrl || !serviceRoleKey) {
      return json({ error: "GCash checking is not fully configured." }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const { data: transaction, error: fetchError } = await supabase
      .from("transactions")
      .select("id,payment_status,paymongo_source_id")
      .eq("id", transactionId)
      .single();
    if (fetchError || !transaction) return json({ error: "Transaction was not found." }, 404);

    // Nothing to check once the bill is no longer waiting for GCash.
    if (transaction.payment_status !== "Pending") {
      return json({ status: transaction.payment_status });
    }
    if (!transaction.paymongo_source_id) {
      return json({ status: "Pending", source: "none" });
    }

    const authHeader = "Basic " + btoa(`${secretKey}:`);
    const sourceId = transaction.paymongo_source_id;

    const getSource = async () => {
      const response = await fetch(`https://api.paymongo.com/v1/sources/${sourceId}`, {
        headers: { Authorization: authHeader },
      });
      const body = await response.json();
      if (!response.ok) {
        throw new Error(body?.errors?.[0]?.detail || "PayMongo could not be reached.");
      }
      return body?.data?.attributes || {};
    };

    const settle = async (paymentId: string | null) => {
      const { error: settleError } = await supabase.rpc("pawcruz_settle_pos_transaction", {
        p_transaction_id: transaction.id,
        p_payment_id: paymentId,
      });
      if (settleError) throw new Error(settleError.message);
      return json({ status: "Paid" });
    };

    const source = await getSource();
    const sourceStatus = String(source.status || "").toLowerCase();

    if (sourceStatus === "paid") return settle(null);

    if (sourceStatus === "expired" || sourceStatus === "cancelled") {
      await supabase.rpc("pawcruz_cancel_pos_transaction", {
        p_transaction_id: transaction.id,
        p_reason: sourceStatus === "expired" ? "GCash source expired." : "GCash payment was cancelled.",
      });
      return json({ status: "Cancelled" });
    }

    if (sourceStatus !== "chargeable") {
      // "pending": the customer hasn't approved it yet.
      return json({ status: "Pending", source: sourceStatus || "unknown" });
    }

    // The customer approved the payment: charge the source to collect it.
    const paymentResponse = await fetch("https://api.paymongo.com/v1/payments", {
      method: "POST",
      headers: { Authorization: authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        data: {
          attributes: {
            amount: source.amount,
            currency: "PHP",
            description: `PawCruz GCash payment for source ${sourceId}`,
            source: { id: sourceId, type: "source" },
          },
        },
      }),
    });
    const paymentData = await paymentResponse.json();

    if (!paymentResponse.ok) {
      // The webhook may have charged it a moment ago -- check again before
      // treating this as a failure. Never cancel a bill here.
      const again = await getSource();
      if (String(again.status || "").toLowerCase() === "paid") return settle(null);
      return json({
        status: "Pending",
        error: paymentData?.errors?.[0]?.detail || "PayMongo could not collect the GCash payment yet.",
      });
    }

    const paymentId = paymentData?.data?.id || null;
    const paymentStatus = paymentData?.data?.attributes?.status;
    if (paymentStatus === "paid") return settle(paymentId);

    await supabase
      .from("transactions")
      .update({ paymongo_payment_id: paymentId })
      .eq("id", transaction.id);
    return json({ status: "Pending", payment: paymentStatus || "processing" });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unable to check the GCash payment." }, 500);
  }
});
