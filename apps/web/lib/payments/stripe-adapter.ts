import { getStripe, stripeIsLive } from "@/lib/stripe";
import { readerOutcome, type CardIntentFacts, type ReaderOutcome } from "@dearpos/core";
import {
  ProcessorNotConfiguredError,
  ProcessorRefMismatchError,
  ReaderError,
} from "./errors";
import type { CardReaderOps, PaymentProcessor } from "./processor";
import type {
  CancelInput,
  CaptureInput,
  CaptureResult,
  CreateSaleInput,
  CreateSaleResult,
  ProcessorRef,
  ReaderInfo,
  ReaderSaleInput,
  RefundInput,
  RefundResult,
} from "./types";

function assertStripeRef(ref: ProcessorRef): asserts ref is ProcessorRef & {
  processor: "stripe";
} {
  if (ref.processor !== "stripe") {
    throw new ProcessorRefMismatchError("stripe", ref.processor);
  }
}

function requireStripe() {
  const stripe = getStripe();
  if (!stripe) throw new ProcessorNotConfiguredError("stripe");
  return stripe;
}


// Stripe's error codes for reader trouble, in words for the register.
function readerMessage(err: unknown): string {
  const e = err as { code?: string; message?: string };
  switch (e?.code) {
    case "terminal_reader_offline":
      return "The card reader is offline. Check its power and Wi-Fi, then try again.";
    case "terminal_reader_busy":
      return "The card reader is busy with another sale. Clear it and try again.";
    case "terminal_reader_timeout":
      return "The card reader didn't answer in time. Try again.";
    case "resource_missing":
      return "Stripe doesn't know that reader. Check the reader ID in admin.";
    case "intent_invalid_state":
      return "This sale can't be sent to the reader anymore. Cancel it and ring it up again.";
    default:
      return e?.message || "The card reader had a problem. Try again.";
  }
}

async function asReaderError<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ProcessorNotConfiguredError) throw err;
    throw new ReaderError(readerMessage(err));
  }
}

const stripeReader: CardReaderOps = {
  async describe(readerId: string): Promise<ReaderInfo> {
    const stripe = requireStripe();
    return asReaderError(async () => {
      const r = await stripe.terminal.readers.retrieve(readerId);
      if ("deleted" in r && r.deleted) {
        throw Object.assign(new Error("deleted"), { code: "resource_missing" });
      }
      const reader = r as Exclude<typeof r, { deleted: true }>;
      return {
        id: reader.id,
        label: reader.label,
        online: reader.status === "online",
        deviceType: reader.device_type,
        simulated: reader.device_type.startsWith("simulated_"),
      };
    });
  },

  async present({ ref, readerId }: ReaderSaleInput): Promise<void> {
    assertStripeRef(ref);
    const stripe = requireStripe();
    await asReaderError(() =>
      stripe.terminal.readers.processPaymentIntent(readerId, {
        payment_intent: ref.intentId,
      }),
    );
  },

  async check({ ref, readerId }: ReaderSaleInput): Promise<ReaderOutcome> {
    assertStripeRef(ref);
    const stripe = requireStripe();
    return asReaderError(async () => {
      const [intent, r] = await Promise.all([
        stripe.paymentIntents.retrieve(ref.intentId),
        stripe.terminal.readers.retrieve(readerId),
      ]);
      const reader = "deleted" in r && r.deleted ? null : (r as Exclude<typeof r, { deleted: true }>);
      const action = reader?.action ?? null;
      const actionIntent = action?.process_payment_intent?.payment_intent;
      return readerOutcome(ref.intentId, {
        intentStatus: intent.status,
        action: action
          ? {
              intentId:
                typeof actionIntent === "string" ? actionIntent : (actionIntent?.id ?? null),
              status: action.status,
              failureMessage: action.failure_message,
            }
          : null,
      });
    });
  },

  async clear(readerId: string): Promise<void> {
    const stripe = getStripe();
    if (!stripe) return;
    try {
      await stripe.terminal.readers.cancelAction(readerId);
    } catch {
      // Nothing to clear, or the reader is offline: the local state wins.
    }
  },

  async simulateTap(readerId: string): Promise<void> {
    if (stripeIsLive()) {
      throw new ReaderError("Test taps only work with Stripe test keys.");
    }
    const stripe = requireStripe();
    await asReaderError(() =>
      stripe.testHelpers.terminal.readers.presentPaymentMethod(readerId),
    );
  },
};

export const stripeAdapter: PaymentProcessor = {
  id: "stripe",

  reader: stripeReader,

  isConfigured() {
    return getStripe() !== null;
  },

  isLive() {
    return stripeIsLive();
  },

  async createSale(input: CreateSaleInput): Promise<CreateSaleResult> {
    const stripe = requireStripe();

    const intent = await stripe.paymentIntents.create({
      amount: input.amount.amountCents,
      currency: input.amount.currency.toLowerCase(),
      payment_method_types: ["card_present"],
      capture_method: "automatic",
      metadata: {
        dearpos_order_id: input.orderId,
        dearpos_business_id: input.businessId,
        dearpos_business_slug: input.businessSlug,
        ...(input.metadata ?? {}),
      },
    });

    return {
      ref: { processor: "stripe", intentId: intent.id },
      clientHandoff: {
        kind: "stripe-terminal",
        paymentIntentId: intent.id,
        clientSecret: intent.client_secret ?? "",
      },
    };
  },

  async capture(input: CaptureInput): Promise<CaptureResult> {
    assertStripeRef(input.ref);
    const stripe = requireStripe();

    const intent = await stripe.paymentIntents.retrieve(input.ref.intentId);
    let captured = intent;
    if (intent.status === "requires_capture") {
      captured = await stripe.paymentIntents.capture(input.ref.intentId);
    }
    if (captured.status !== "succeeded") {
      throw new Error(`PaymentIntent ${captured.id} is ${captured.status}`);
    }

    const chargeId =
      typeof captured.latest_charge === "string"
        ? captured.latest_charge
        : (captured.latest_charge?.id ?? undefined);

    return {
      ref: {
        processor: "stripe",
        intentId: input.ref.intentId,
        ...(chargeId ? { chargeId } : {}),
      },
    };
  },

  async lookup(input: { ref: ProcessorRef }): Promise<CardIntentFacts> {
    assertStripeRef(input.ref);
    const stripe = requireStripe();
    const intent = await stripe.paymentIntents.retrieve(input.ref.intentId);
    return {
      intentId: intent.id,
      status: intent.status,
      amountCents:
        intent.status === "requires_capture" ? intent.amount_capturable : intent.amount_received,
      currency: intent.currency,
      livemode: intent.livemode,
      orderId: intent.metadata?.dearpos_order_id ?? null,
    };
  },

  async cancel(input: CancelInput): Promise<void> {
    assertStripeRef(input.ref);
    const stripe = getStripe();
    // Best-effort: if Stripe is gone or the intent is already terminal we
    // still want the local void to proceed.
    if (!stripe) return;
    try {
      await stripe.paymentIntents.cancel(input.ref.intentId);
    } catch {
      // ignored — caller treats the local state as authoritative
    }
  },

  async refund(input: RefundInput): Promise<RefundResult> {
    assertStripeRef(input.ref);
    const stripe = requireStripe();

    const refund = await stripe.refunds.create({
      payment_intent: input.ref.intentId,
      amount: input.amountCents,
      ...(input.reason ? { reason: "requested_by_customer" as const } : {}),
    });

    return { processorRefundId: refund.id };
  },
};
