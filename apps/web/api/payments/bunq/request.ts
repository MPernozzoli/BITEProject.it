/**
 * POST /api/payments/bunq/request
 *
 * Creates a Bunq voyage-contribution payment request. The payer is either:
 *   - the lead (booking owner): pays contribution × party_size when payment_mode = lead_pays_all,
 *     otherwise just their own share; or
 *   - a guest participant (payment_mode = each_pays_own): pays their own single share.
 *
 * The amount is always recomputed server-side from the leg complexity — never trusted from
 * the client. Returns the shareable bunq.me link the payer is redirected to.
 *
 * Body: { bookingRequestId: string, participantId?: string }
 * Auth: Supabase access token in the Authorization: Bearer header.
 */
import { randomUUID } from "node:crypto";
import { bunqConfigured, environment } from "../../../src/server/bunq/client.js";
import { BUNQ_SINGLE_TRANSACTION_LIMIT_EUR } from "../../../src/lib/booking-deposit.js";
import { createBunqPaymentRequest } from "../../../src/server/bunq/payment-requests.js";
import {
  armBookingPaymentDeadline,
  DepositHttpError,
  enqueuePaymentPendingNotifications,
  findExistingDeposit,
  resolveCaller,
  resolveDepositPayer,
} from "../../../src/server/bunq/deposit-resolver.js";
import {
  bearerToken,
  readJsonBody,
  sendJson,
  type NodeRequest,
  type NodeResponse,
} from "../../../src/server/http.js";
import { logError, withErrorReport } from "../../../src/server/error-report.js";

function siteUrl(): string {
  return (
    process.env.PUBLIC_SITE_URL ||
    process.env.VITE_SITE_URL ||
    "https://biteproject.it"
  ).replace(/\/$/, "");
}

async function handler(req: NodeRequest, res: NodeResponse): Promise<void> {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method_not_allowed" });
    return;
  }

  const token = bearerToken(req);
  if (!token) {
    sendJson(res, 401, { error: "unauthenticated" });
    return;
  }

  let bookingRequestId: string;
  let participantId: string | null;
  try {
    const body = await readJsonBody<{ bookingRequestId?: string; participantId?: string }>(req);
    bookingRequestId = String(body.bookingRequestId ?? "").trim();
    participantId = body.participantId ? String(body.participantId).trim() : null;
    if (!bookingRequestId) {
      sendJson(res, 400, { error: "missing_booking_request_id" });
      return;
    }
  } catch {
    sendJson(res, 400, { error: "invalid_body" });
    return;
  }

  if (!bunqConfigured()) {
    sendJson(res, 503, { error: "not_configured" });
    return;
  }

  try {
    const { db, user } = await resolveCaller(token);
    const resolved = await resolveDepositPayer(db, user, bookingRequestId, participantId);
    const { payerParticipantId, coveredPersons, perPersonEur, amountEur, phase, totalDueEur, depositTargetEur } =
      resolved;

    // The bunq.me payment link caps a single request at €500. This limit applies ONLY to the
    // online link — a bank transfer (api/payments/bunq/bank-transfer.ts) has no such cap — so
    // the check lives here rather than in the shared resolver. The client falls back to bank
    // transfer on this error.
    if (amountEur > BUNQ_SINGLE_TRANSACTION_LIMIT_EUR) {
      sendJson(res, 409, {
        error: "bunq_amount_exceeds_single_transaction_limit",
        amountEur,
        maxSingleTransactionEur: BUNQ_SINGLE_TRANSACTION_LIMIT_EUR,
      });
      return;
    }

    // Idempotency: reuse an existing Bunq-link payment row for this exact payer.
    const existing = await findExistingDeposit(db, bookingRequestId, payerParticipantId, "bunq_link");
    if (existing) {
      if (existing.status === "paid") {
        sendJson(res, 200, { alreadyPaid: true });
        return;
      }
      if (existing.status === "pending" && existing.share_url) {
        sendJson(res, 200, {
          shareUrl: existing.share_url,
          amountEur: existing.amount_cents / 100,
          perPersonEur: existing.per_person_cents / 100,
          partySize: existing.party_size,
          phase,
          totalDueEur,
          depositTargetEur,
        });
        return;
      }
    }

    const referencePrefix = phase === "deposit" ? "ACC" : "SAL";
    const reference = `${referencePrefix}-${bookingRequestId.slice(0, 8)}-${randomUUID().slice(0, 4)}`.toUpperCase();
    const description = `${phase === "deposit" ? "Acconto" : "Saldo"} viaggio BITE — ${reference}`;

    const created = await createBunqPaymentRequest({
      amountEur,
      description,
      counterpartyEmail: user.email ?? undefined,
      redirectUrl: `${siteUrl()}/bookings?deposit=processing`,
    });

    const { error: insertError } = await db.from("voyage_booking_deposits").insert({
      booking_request_id: bookingRequestId,
      participant_id: payerParticipantId,
      environment: environment(),
      payment_method: "bunq_link",
      per_person_cents: Math.round(perPersonEur * 100),
      party_size: coveredPersons,
      amount_cents: Math.round(amountEur * 100),
      currency: "EUR",
      status: "pending",
      bunq_request_id: created.id,
      share_url: created.shareUrl,
      reference,
    });
    if (insertError) throw new Error(insertError.message);
    const expiresAt = await armBookingPaymentDeadline(db, bookingRequestId, "bunq_link");
    try {
      await enqueuePaymentPendingNotifications(resolved, {
        paymentMethod: "bunq_link",
        reference,
        expiresAt,
      });
    } catch (error) {
      logError("[bunq/request] payment notification enqueue failed", error);
    }

    sendJson(res, 200, {
      shareUrl: created.shareUrl,
      amountEur,
      perPersonEur,
      partySize: coveredPersons,
      reference,
      phase,
      totalDueEur,
      depositTargetEur,
    });
  } catch (error) {
    if (error instanceof DepositHttpError) {
      sendJson(res, error.status, error.body);
      return;
    }
    logError("[bunq/request] failed", error);
    sendJson(res, 500, { error: "bunq_request_failed" });
  }
}

export default withErrorReport(handler);
