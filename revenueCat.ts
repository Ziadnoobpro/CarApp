import { Platform } from "react-native";

export type PaidSubscriptionTier = "monthly" | "annual";

export type RevenueCatPurchaseResult =
  | { status: "entitled" }
  | { status: "cancelled" }
  | { status: "unavailable"; message: string };

export type RevenueCatRestoreResult =
  | { status: "restored"; tier: PaidSubscriptionTier }
  | { status: "no_purchases" }
  | { status: "unavailable"; message: string };

let configuredApiKey = "";

function getRevenueCatApiKey() {
  const testStoreKey = process.env.EXPO_PUBLIC_REVENUECAT_TEST_STORE_API_KEY?.trim();
  if (__DEV__ && testStoreKey) return testStoreKey;

  if (Platform.OS === "ios") {
    return process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY?.trim() ?? "";
  }
  if (Platform.OS === "android") {
    return process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY?.trim() ?? "";
  }
  return "";
}

async function configureRevenueCat() {
  const apiKey = getRevenueCatApiKey();
  const entitlementId =
    process.env.EXPO_PUBLIC_REVENUECAT_ENTITLEMENT_ID?.trim() ?? "";

  if (!apiKey) {
    return {
      error:
        "RevenueCat is not configured. Add the platform public API key, or a Test Store API key for development.",
    };
  }
  if (!entitlementId) {
    return {
      error: "Add EXPO_PUBLIC_REVENUECAT_ENTITLEMENT_ID to verify paid access.",
    };
  }

  try {
    const purchases = (await import("react-native-purchases")).default;
    if (configuredApiKey !== apiKey) {
      purchases.configure({ apiKey });
      configuredApiKey = apiKey;
    }
    return { purchases, entitlementId };
  } catch {
    return {
      error:
        "RevenueCat purchases are unavailable in this build. In Expo Go, use a RevenueCat Test Store key; native store purchases require a rebuilt development app.",
    };
  }
}

function wasPurchaseCancelled(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "userCancelled" in error &&
    error.userCancelled === true
  );
}

export async function purchaseSubscription(
  tier: PaidSubscriptionTier,
): Promise<RevenueCatPurchaseResult> {
  const setup = await configureRevenueCat();
  if ("error" in setup && typeof setup.error === "string") {
    return { status: "unavailable", message: setup.error };
  }

  try {
    const offerings = await setup.purchases.getOfferings();
    const packageToPurchase =
      tier === "monthly" ? offerings.current?.monthly : offerings.current?.annual;
    if (!packageToPurchase) {
      return {
        status: "unavailable",
        message: `No ${tier} RevenueCat package is configured in the current offering.`,
      };
    }

    const { customerInfo } = await setup.purchases.purchasePackage(packageToPurchase);
    if (
      typeof customerInfo.entitlements.active[setup.entitlementId] === "undefined"
    ) {
      return {
        status: "unavailable",
        message:
          "The purchase did not activate the configured entitlement. Check the product-to-entitlement mapping in RevenueCat.",
      };
    }
    return { status: "entitled" };
  } catch (error: unknown) {
    if (wasPurchaseCancelled(error)) return { status: "cancelled" };
    return {
      status: "unavailable",
      message:
        "RevenueCat could not complete this purchase in the current runtime. Check the store setup or use the development preview.",
    };
  }
}

export async function restoreSubscription(): Promise<RevenueCatRestoreResult> {
  const setup = await configureRevenueCat();
  if ("error" in setup && typeof setup.error === "string") {
    return { status: "unavailable", message: setup.error };
  }

  try {
    const customerInfo = await setup.purchases.restorePurchases();
    const entitlement = customerInfo.entitlements.active[setup.entitlementId];
    if (!entitlement) return { status: "no_purchases" };

    const currentOffering = (await setup.purchases.getOfferings()).current;
    const productIdentifier = entitlement.productIdentifier;
    if (currentOffering?.monthly?.product.identifier === productIdentifier) {
      return { status: "restored", tier: "monthly" };
    }
    if (currentOffering?.annual?.product.identifier === productIdentifier) {
      return { status: "restored", tier: "annual" };
    }
    return {
      status: "unavailable",
      message:
        "An active RevenueCat entitlement was found, but its product does not match the current monthly or annual package.",
    };
  } catch {
    return {
      status: "unavailable",
      message:
        "RevenueCat could not restore purchases in the current runtime. In Expo Go, use a RevenueCat Test Store key; native restores require a rebuilt development app.",
    };
  }
}
