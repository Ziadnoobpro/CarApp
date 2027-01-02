import type { PurchasesPackage } from "react-native-purchases";

export type PaidSubscriptionTier = "monthly" | "annual";
export type RevenueCatPackageType = "weekly" | "monthly" | "annual" | "lifetime";
export type RevenueCatPackages = Partial<
  Record<RevenueCatPackageType, PurchasesPackage>
>;

export type RevenueCatRestoreResult =
  | { status: "restored"; tier: PaidSubscriptionTier }
  | { status: "no_purchases" }
  | { status: "unavailable"; message: string };

type PurchasesClient = typeof import("react-native-purchases").default;

let configuredApiKey = "";
let purchasesPromise: Promise<PurchasesClient | null> | null = null;
let warnedMissingApiKey = false;

async function configureRevenueCat(): Promise<PurchasesClient | null> {
  const apiKey = process.env.EXPO_PUBLIC_REVENUECAT_API_KEY?.trim() ?? "";
  if (!apiKey) {
    if (!warnedMissingApiKey) {
      console.warn(
        "RevenueCat is not configured. Set EXPO_PUBLIC_REVENUECAT_API_KEY.",
      );
      warnedMissingApiKey = true;
    }
    return null;
  }

  if (configuredApiKey === apiKey && purchasesPromise) {
    return purchasesPromise;
  }

  configuredApiKey = apiKey;
  purchasesPromise = import("react-native-purchases")
    .then(({ default: Purchases }) => {
      Purchases.configure({ apiKey });
      return Purchases;
    })
    .catch((error: unknown) => {
      configuredApiKey = "";
      purchasesPromise = null;
      console.error("RevenueCat initialization failed.", error);
      return null;
    });
  return purchasesPromise;
}

export async function initializeRevenueCat(): Promise<void> {
  await configureRevenueCat();
}

export async function getDefaultOfferingPackages(): Promise<RevenueCatPackages> {
  const purchases = await configureRevenueCat();
  if (!purchases) return {};

  const offerings = await purchases.getOfferings();
  const offering = offerings.all["default"] ?? offerings.current;
  if (!offering) return {};

  const packages: RevenueCatPackages = {};
  for (const availablePackage of offering.availablePackages) {
    const packageType = String(availablePackage.packageType).toUpperCase();
    if (packageType === "WEEKLY") packages.weekly = availablePackage;
    if (packageType === "MONTHLY") packages.monthly = availablePackage;
    if (packageType === "ANNUAL" || packageType === "YEARLY") {
      packages.annual = availablePackage;
    }
    if (packageType === "LIFETIME") packages.lifetime = availablePackage;
  }
  return packages;
}

export async function purchaseRevenueCatPackage(
  selectedPackage: PurchasesPackage,
): Promise<boolean> {
  const purchases = await configureRevenueCat();
  if (!purchases) {
    throw new Error("RevenueCat could not be initialized.");
  }

  const { customerInfo } = await purchases.purchasePackage(selectedPackage);
  return Object.keys(customerInfo.entitlements.active).length > 0;
}

export function isUserCancelledPurchase(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "userCancelled" in error &&
    error.userCancelled === true
  );
}

export async function restoreSubscription(): Promise<RevenueCatRestoreResult> {
  const purchases = await configureRevenueCat();
  if (!purchases) {
    return {
      status: "unavailable",
      message: "Set EXPO_PUBLIC_REVENUECAT_API_KEY to restore purchases.",
    };
  }

  const entitlementId =
    process.env.EXPO_PUBLIC_REVENUECAT_ENTITLEMENT_ID?.trim() ?? "";

  try {
    const customerInfo = await purchases.restorePurchases();
    const activeEntitlements = customerInfo.entitlements.active;
    const entitlement = entitlementId
      ? activeEntitlements[entitlementId]
      : Object.values(activeEntitlements)[0];
    if (!entitlement) return { status: "no_purchases" };

    const packages = await getDefaultOfferingPackages();
    const productIdentifier = entitlement.productIdentifier;
    if (packages.monthly?.product.identifier === productIdentifier) {
      return { status: "restored", tier: "monthly" };
    }
    if (packages.annual?.product.identifier === productIdentifier) {
      return { status: "restored", tier: "annual" };
    }
    return {
      status: "unavailable",
      message:
        "An active RevenueCat entitlement was found, but its product does not match the current monthly or annual package.",
    };
  } catch (error: unknown) {
    console.error("RevenueCat restore failed.", error);
    return {
      status: "unavailable",
      message:
        "RevenueCat could not restore purchases in the current runtime. Check the store setup or use the development preview.",
    };
  }
}
