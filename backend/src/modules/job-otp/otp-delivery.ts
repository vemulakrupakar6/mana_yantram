import type { JobOtpPurpose } from "@prisma/client";
import { logger } from "../../config/logger.js";

/**
 * How a job code reaches the farmer. Today the code is shown in the farmer's own booking screen
 * (the response to the request that created it), so the in-app channel has nothing more to do.
 *
 * To add SMS later: implement `OtpChannel` with the gateway's client (the farmer's mobile is in
 * `message.farmerMobile`), add it to `channels` below and nothing else changes: `issueJobOtp`
 * calls every channel after the code is saved. A channel receives the code itself, so it must not
 * log it or write it anywhere; a failing channel is logged (without the code) and never fails the
 * request.
 */
export interface OtpMessage {
  bookingId: string;
  bookingNo: string;
  purpose: JobOtpPurpose;
  /** The six digits. Held in memory only; never log, store or audit it. */
  code: string;
  expiresAt: Date;
  farmerUserId: string;
  farmerMobile: string;
}
export interface OtpChannel {
  readonly name: string;
  deliver(message: OtpMessage): Promise<void>;
}

/** The code is returned to the farmer's screen, so there is nothing to send. */
export const inAppChannel: OtpChannel = {
  name: "in-app",
  deliver: async () => undefined,
};

/**
 * Placeholder, not registered. Replace the body with a call to the SMS gateway (the message text
 * should name the booking and the purpose, and say the code is for the operator only).
 */
export const smsChannel: OtpChannel = {
  name: "sms",
  deliver: async (message) => {
    logger.info(
      { channel: "sms", bookingId: message.bookingId, purpose: message.purpose },
      "Job code SMS not sent: no SMS gateway is configured",
    );
  },
};

export const channels: OtpChannel[] = [inAppChannel];

export async function deliverOtp(message: OtpMessage) {
  for (const channel of channels) {
    try {
      await channel.deliver(message);
    } catch (error) {
      logger.error(
        {
          channel: channel.name,
          bookingId: message.bookingId,
          errorType: error instanceof Error ? error.name : typeof error,
        },
        "Job code could not be delivered",
      );
    }
  }
}
