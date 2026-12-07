import { runThirdPartyDeliverySweep } from "../services/thirdPartyDelivery/thirdPartyDispatchService.js";
import logger from "../services/logger.js";

/**
 * Third-party delivery sweep:
 *  - re-sends orders whose hand-off to the provider failed (with backoff),
 *  - sends orders whose accept-time hand-off never ran,
 *  - polls the provider's Track API for active orders (covers missed
 *    webhooks, and local/sandbox setups where webhooks can't reach us).
 * Does nothing until provider API keys are configured.
 */

const INTERVAL_MS = parseInt(process.env.THIRD_PARTY_DELIVERY_JOB_INTERVAL_MS || "30000", 10);

export const isThirdPartyDeliveryJobEnabled = () =>
  String(process.env.THIRD_PARTY_DELIVERY_JOB_ENABLED || "true").toLowerCase() !== "false";

export const getThirdPartyDeliveryJobInterval = () => INTERVAL_MS;

export const getThirdPartyDeliveryJobHandler = () => async () => {
  try {
    const summary = await runThirdPartyDeliverySweep();
    if (summary && (summary.dispatched || summary.staleLocks || summary.polled)) {
      logger.info("Third-party delivery sweep", { jobName: "thirdPartyDeliveryJob", ...summary });
    }
  } catch (err) {
    logger.error("Third-party delivery sweep failed", { jobName: "thirdPartyDeliveryJob", error: err.message });
  }
};
