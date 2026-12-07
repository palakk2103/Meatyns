import {
  DELHIVERY_VEHICLE_MODES,
  describeDelhiveryConfig,
  isDelhiveryConfigured,
} from "./delhiveryClient.js";

/**
 * Third-party delivery providers the panels can choose from.
 * To add a provider: add an entry here and teach thirdPartyDispatchService
 * how to create / cancel / track its orders.
 */
const PROVIDERS = {
  delhivery: {
    key: "delhivery",
    label: "Delhivery (Direct Intracity)",
    vehicleModes: DELHIVERY_VEHICLE_MODES,
    defaultVehicleMode: () => process.env.DELHIVERY_DEFAULT_VEHICLE_MODE || "2-wheeler",
    isConfigured: isDelhiveryConfigured,
    describe: describeDelhiveryConfig,
  },
};

export const DEFAULT_PROVIDER = "delhivery";

export function getProvider(key) {
  return PROVIDERS[String(key || "").toLowerCase()] || null;
}

/** Public description for the admin / seller panels (no secrets). */
export function listProviders() {
  return Object.values(PROVIDERS).map((p) => {
    const info = p.describe();
    return {
      key: p.key,
      label: p.label,
      vehicleModes: [...p.vehicleModes],
      defaultVehicleMode: p.defaultVehicleMode(),
      configured: p.isConfigured(),
      environment: info.environment,
      productionLocked: info.productionLocked,
      webhookConfigured: Boolean(info.webhookUrl && info.webhookAuth),
    };
  });
}
