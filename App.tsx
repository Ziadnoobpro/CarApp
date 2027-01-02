import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import {
  getDefaultOfferingPackages,
  initializeRevenueCat,
  isUserCancelledPurchase,
  purchaseRevenueCatPackage,
  restoreSubscription,
} from "./revenueCat";
import type {
  PaidSubscriptionTier,
  RevenueCatPackages,
} from "./revenueCat";
import {
  classifyYardSource,
  getKelownaFallbackYards,
  searchSalvageYards,
} from "./salvageYards";
import type { SalvageYard, SalvageYardSearchResult } from "./salvageYards";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Alert,
  Dimensions,
  Easing,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

const colors = {
  ink: "#F5F5F5",
  inkSoft: "#9A9A9A",
  paper: "#0A0A0A",
  white: "#F5F5F5",
  surface: "#141414",
  surfaceRaised: "#1D1B17",
  line: "#2A2518",
  green: "#D4AF37",
  greenPale: "#2A2518",
  orange: "#D4AF37",
  orangePale: "#2A2110",
  muted: "#9A9A9A",
  goldSoft: "#F3E5AB",
  danger: "#F28B82",
  dangerSurface: "#321C18",
};

type SubscriptionTier = "free" | PaidSubscriptionTier;
type SubscriptionAccess = "free" | "entitled" | "preview";

const DEV_ALWAYS_REQUIRE_LOGIN_INFO = __DEV__;

const subscriptionPricing: Record<
  SubscriptionTier,
  { cadence: "month" | "year" }
> = {
  free: { cadence: "month" },
  monthly: { cadence: "month" },
  annual: { cadence: "year" },
};

const subscriptionFeatureRows: {
  label: string;
  values: Record<SubscriptionTier, string>;
}[] = [
  {
    label: "NHTSA VIN decoding",
    values: { free: "✓", monthly: "✓", annual: "✓" },
  },
  {
    label: "Browse parts (CAD & km)",
    values: { free: "✓", monthly: "✓", annual: "✓" },
  },
  {
    label: "Local request history",
    values: { free: "✓", monthly: "✓", annual: "✓" },
  },
  {
    label: "Call yard fallback",
    values: { free: "✓", monthly: "✓", annual: "✓" },
  },
  {
    label: "Two-way SMS inquiries (fair-use cap)",
    values: { free: "0", monthly: "Included", annual: "Included" },
  },
  {
    label: "Multi-yard quote threads",
    values: { free: "—", monthly: "✓", annual: "✓" },
  },
  {
    label: "Saved VIN watchlists",
    values: { free: "—", monthly: "✓", annual: "✓" },
  },
  {
    label: "Savings vs. monthly",
    values: { free: "—", monthly: "—", annual: "—" },
  },
  {
    label: "Priority yard routing",
    values: { free: "—", monthly: "—", annual: "✓" },
  },
  {
    label: "Stock / price-drop alerts",
    values: { free: "—", monthly: "—", annual: "✓" },
  },
];

const parts = [
  "Front bumper",
  "Rear bumper",
  "Headlight",
  "Tail light",
  "Hood",
  "Fender",
  "Door",
  "Other",
];

const availabilityOptions = ["All", "In Stock", "Low Stock", "On Hold"] as const;
type PartsAvailability = Exclude<(typeof availabilityOptions)[number], "All">;
const salvageYardRadiusOptions = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100] as const;

type AvailablePart = {
  id: string;
  yardId: string;
  name: string;
  yard: string;
  demoPhone: string;
  distanceKm: number;
  priceCad: number;
  condition: string;
  status: PartsAvailability;
};

type LoggedYardQuote = {
  yardId: string;
  yardName: string;
  sourceCategory: "used" | "new";
  distanceKm: number;
  distanceSource?: "driving_route" | "straight_line";
  priceCents: number;
  vin: string;
  partName: string;
  updatedAt: string;
  source?: "yard_reported" | "simulated_demo";
};

type YardChatStatus = "bot" | "connecting_sms" | "live_agent" | "no_reply";

type YardChatMessage = {
  id: number;
  sender: "driver" | "yard";
  text: string;
  kind?: "connection" | "typing" | "agent-reply" | "bot-ack" | "simulated-reply";
};

type YardRequestThread = {
  storageKey: string;
  vin: string;
  yardId: string;
  yardName: string;
  partName: string;
  vehicleName: string;
  status: "awaiting_reply" | "replied";
  deliveryMode: "local_demo" | "sms_webhook";
  messages: YardChatMessage[];
  demoPriceCad?: number;
  updatedAt: string;
};

type YardSmsInquiry = {
  vin: string;
  partName: string;
  yardId: string;
  priceCad: number;
  distanceKm: number;
  message: string;
};

type YardSmsWebhookResponse =
  | { status: "connecting_sms" }
  | { status: "live_agent"; reply: string }
  | { status: "no_reply" };

type YardSmsResult =
  | { status: "unconfigured" }
  | YardSmsWebhookResponse;

// Expo public environment variables are bundled into the app; keep secrets on the server.
const YARD_SMS_WEBHOOK_URL = process.env.EXPO_PUBLIC_YARD_SMS_WEBHOOK_URL?.trim() ?? "";
const FIRST_YARD_REPLY =
  "Thanks for reaching out! We’ll confirm this part’s pickup details shortly.";

async function sendYardSmsInquiry(inquiry: YardSmsInquiry): Promise<YardSmsResult> {
  if (!YARD_SMS_WEBHOOK_URL) return { status: "unconfigured" };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(YARD_SMS_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(inquiry),
      signal: controller.signal,
    });
    if (!response.ok) return { status: "no_reply" };

    const result: unknown = await response.json();
    if (typeof result !== "object" || result === null || Array.isArray(result)) {
      return { status: "no_reply" };
    }
    const webhookResponse = result as Record<string, unknown>;
    if (webhookResponse.status === "connecting_sms") {
      return { status: "connecting_sms" };
    }
    if (
      webhookResponse.status === "live_agent" &&
      typeof webhookResponse.reply === "string" &&
      webhookResponse.reply.trim()
    ) {
      return { status: "live_agent", reply: webhookResponse.reply.trim() };
    }
    if (webhookResponse.status === "no_reply") return { status: "no_reply" };
    return { status: "no_reply" };
  } catch {
    return { status: "no_reply" };
  } finally {
    clearTimeout(timeout);
  }
}

const availableParts: AvailablePart[] = [
  {
    id: "front-bumper",
    yardId: "northside-auto-recyclers",
    name: "Front Bumper",
    yard: "Northside Auto Recyclers",
    demoPhone: "+1-202-555-0101",
    distanceKm: 8.4,
    priceCad: 285,
    condition: "Grade A",
    status: "In Stock",
  },
  {
    id: "headlight-assembly",
    yardId: "maple-leaf-salvage",
    name: "Headlight Assembly",
    yard: "Maple Leaf Salvage",
    demoPhone: "+1-202-555-0102",
    distanceKm: 12.7,
    priceCad: 164.5,
    condition: "Used - Good",
    status: "Low Stock",
  },
  {
    id: "alternator",
    yardId: "cityline-auto-parts",
    name: "Alternator",
    yard: "Cityline Auto Parts",
    demoPhone: "+1-202-555-0103",
    distanceKm: 18.2,
    priceCad: 139.99,
    condition: "Grade A",
    status: "In Stock",
  },
  {
    id: "side-mirror",
    yardId: "highway-7-auto-wreckers",
    name: "Side Mirror",
    yard: "Highway 7 Auto Wreckers",
    demoPhone: "+1-202-555-0104",
    distanceKm: 23.6,
    priceCad: 98,
    condition: "Needs Paint",
    status: "On Hold",
  },
  {
    id: "rear-bumper",
    yardId: "maple-leaf-salvage",
    name: "Rear Bumper",
    yard: "Maple Leaf Salvage",
    demoPhone: "+1-202-555-0105",
    distanceKm: 12.7,
    priceCad: 310,
    condition: "Used - Good",
    status: "Low Stock",
  },
];

const ONBOARDING_STORAGE_KEY = "partscout:onboarding:v1";
const YARD_QUOTES_STORAGE_KEY = "partscout:yard-quotes:v1";
const YARD_REQUEST_THREAD_PREFIX = "partscout:yard-request:v1";
const referralOptions = ["TikTok", "Instagram", "Friend", "Google/App Store", "Other"];
const interestOptions = [
  "Repairing after a crash",
  "Finding specific car parts",
  "Flipping/rebuilding salvage cars",
  "Checking a VIN",
];

type OnboardingAnswers = {
  firstName: string;
  lastName: string;
  age: string;
  referral: string;
  interests: string[];
};

type SavedOnboarding = OnboardingAnswers & {
  completed: boolean;
  paywallCompleted?: boolean;
  tier?: SubscriptionTier;
  subscriptionAccess?: SubscriptionAccess;
};

type DecodedVehicle = {
  vin: string;
  year: string;
  make: string;
  model: string;
  trim: string;
  engine: string;
  bodyClass: string;
};

const emptyOnboardingAnswers: OnboardingAnswers = {
  firstName: "",
  lastName: "",
  age: "",
  referral: "",
  interests: [],
};

function isSubscriptionTier(value: unknown): value is SubscriptionTier {
  return value === "free" || value === "monthly" || value === "annual";
}

function isSubscriptionAccess(value: unknown): value is SubscriptionAccess {
  return value === "free" || value === "entitled" || value === "preview";
}

function isValidVinFormat(value: string) {
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(value);
}

function readVehicleValue(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const normalized = String(value).trim();
  return normalized === "0" || normalized.toLowerCase() === "not applicable"
    ? ""
    : normalized;
}

function decodeVehicleResult(vin: string, result: Record<string, unknown>): DecodedVehicle {
  const errorCode =
    (typeof result.ErrorCode === "string" || typeof result.ErrorCode === "number"
      ? String(result.ErrorCode).trim()
      : ""
    ).split(/[ -]/, 1)[0];
  if (errorCode !== "0") {
    throw new Error("The VIN lookup could not decode this vehicle.");
  }

  const year = readVehicleValue(result.ModelYear);
  const make = readVehicleValue(result.Make);
  const model = readVehicleValue(result.Model);
  const bodyClass = readVehicleValue(result.BodyClass);

  if (!year || !make || !model || !bodyClass) {
    throw new Error("We couldn't find enough vehicle details for that VIN.");
  }

  const engine = [
    readVehicleValue(result.EngineModel),
    readVehicleValue(result.DisplacementL) &&
      `${readVehicleValue(result.DisplacementL)} L`,
    readVehicleValue(result.EngineCylinders) &&
      `${readVehicleValue(result.EngineCylinders)} cylinders`,
    readVehicleValue(result.FuelTypePrimary),
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    vin,
    year,
    make,
    model,
    trim: readVehicleValue(result.Trim),
    engine,
    bodyClass,
  };
}

function isSavedOnboarding(value: unknown): value is SavedOnboarding {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.completed === "boolean" &&
    typeof record.firstName === "string" &&
    typeof record.lastName === "string" &&
    typeof record.age === "string" &&
    typeof record.referral === "string" &&
    Array.isArray(record.interests) &&
    record.interests.every((interest) => typeof interest === "string") &&
    (record.paywallCompleted === undefined ||
      typeof record.paywallCompleted === "boolean") &&
    (record.tier === undefined || isSubscriptionTier(record.tier)) &&
    (record.subscriptionAccess === undefined ||
      isSubscriptionAccess(record.subscriptionAccess))
  );
}

function Field({
  label,
  value,
  onChangeText,
  placeholder,
  helper,
  maxLength,
  keyboardType,
  autoCapitalize = "words",
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  helper?: string;
  maxLength?: number;
  keyboardType?: "default" | "numeric";
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        keyboardType={keyboardType ?? "default"}
        maxLength={maxLength}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        style={[styles.input, focused && styles.inputFocused]}
        value={value}
      />
      {helper ? <Text style={styles.fieldHelper}>{helper}</Text> : null}
    </View>
  );
}

function PrimaryButton({
  title,
  onPress,
  disabled = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.primaryButton,
        disabled && styles.buttonDisabled,
        pressed && !disabled && styles.buttonPressed,
      ]}
    >
      <Text style={[styles.primaryButtonText, disabled && styles.buttonDisabledText]}>
        {title}
      </Text>
      <Text style={[styles.primaryArrow, disabled && styles.buttonDisabledText]}>›</Text>
    </Pressable>
  );
}

function AppHeader({ firstName }: { firstName: string }) {
  return (
    <View style={styles.hero}>
      <View style={styles.brandRow}>
        <View style={styles.brandMark}>
          <Text style={styles.brandMarkText}>P</Text>
        </View>
        <Text style={styles.brandName}>PARTSCOUT</Text>
        <View style={styles.heroBadge}>
          <Text style={styles.heroBadgeText}>DRIVER REQUEST</Text>
        </View>
      </View>
      <Text style={styles.heroTitle}>Find the part.{`\n`}Skip the phone calls.</Text>
      <Text style={styles.heroSubtitle}>
        Tell us what was damaged and compare nearby OEM part options.
      </Text>
      <Text style={styles.welcomeText}>
        {firstName.trim() ? `Welcome, ${firstName.trim()}!` : "Welcome to PartScout!"}
      </Text>
      <View style={styles.heroFoot}>
        <Text style={styles.heroFootText}>A simple place to start after a crash</Text>
      </View>
    </View>
  );
}

function Progress({ step }: { step: 1 | 2 | 3 }) {
  const labels = ["1  YOUR CAR", "2  PART NEEDED", "3  FIND YARDS"];
  return (
    <View style={styles.progressWrap}>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            step === 2 && styles.progressHalf,
            step === 3 && styles.progressComplete,
          ]}
        />
      </View>
      <View style={styles.progressLabels}>
        {labels.map((label, index) => (
          <Text
            key={label}
            style={[
              styles.progressLabel,
              step === index + 1 && styles.progressLabelActive,
            ]}
          >
            {label}
          </Text>
        ))}
      </View>
    </View>
  );
}

function buildYardRequestMessage(
  year: string,
  make: string,
  model: string,
  vin: string,
  partName: string,
  damageDetails = "",
) {
  const vehicleName = `${year} ${make} ${model}`.replace(/\s+/g, " ").trim();
  return [
    `Hi, I need an OEM ${partName} for my ${vehicleName}.`,
    `VIN: ${vin}.`,
    damageDetails.trim() ? `Damage details: ${damageDetails.trim()}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function normalizePhoneNumber(phoneNumber: string) {
  return phoneNumber.replace(/[^\d+]/g, "");
}

function isLoggedYardQuote(value: unknown): value is LoggedYardQuote {
  if (!value || typeof value !== "object") return false;
  const quote = value as Record<string, unknown>;
  return (
    typeof quote.yardId === "string" &&
    typeof quote.yardName === "string" &&
    (quote.sourceCategory === "used" || quote.sourceCategory === "new") &&
    typeof quote.distanceKm === "number" &&
    Number.isFinite(quote.distanceKm) &&
    typeof quote.priceCents === "number" &&
    Number.isInteger(quote.priceCents) &&
    quote.priceCents > 0 &&
    typeof quote.vin === "string" &&
    typeof quote.partName === "string" &&
    typeof quote.updatedAt === "string" &&
    (quote.source === undefined ||
      quote.source === "yard_reported" ||
      quote.source === "simulated_demo") &&
    (quote.distanceSource === undefined ||
      quote.distanceSource === "driving_route" ||
      quote.distanceSource === "straight_line")
  );
}

function parseYardQuotePriceCents(input: string): number | null {
  const normalizedPrice = input.trim().replace(/[$,\s]/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalizedPrice)) return null;
  const parsedPrice = Number.parseFloat(normalizedPrice);
  if (Number.isNaN(parsedPrice) || parsedPrice <= 0) return null;
  const priceCents = Math.round(parsedPrice * 100);
  return Number.isSafeInteger(priceCents) && priceCents > 0 ? priceCents : null;
}

function sortLoggedYardQuotes(quotes: LoggedYardQuote[]) {
  return [...quotes].sort((left, right) => left.priceCents - right.priceCents);
}

function getLowestLoggedQuoteCents(quotes: LoggedYardQuote[]) {
  return quotes.length > 0 ? Math.min(...quotes.map((quote) => quote.priceCents)) : null;
}

function buildYardRequestStorageKey(vin: string, partName: string, yardId: string) {
  return `${YARD_REQUEST_THREAD_PREFIX}:${encodeURIComponent(vin)}:${encodeURIComponent(partName.toLowerCase())}:${encodeURIComponent(yardId)}`;
}

function isYardRequestThread(value: unknown): value is YardRequestThread {
  if (!value || typeof value !== "object") return false;
  const thread = value as Record<string, unknown>;
  return (
    typeof thread.storageKey === "string" &&
    typeof thread.vin === "string" &&
    typeof thread.yardId === "string" &&
    typeof thread.yardName === "string" &&
    typeof thread.partName === "string" &&
    typeof thread.vehicleName === "string" &&
    (thread.status === "awaiting_reply" || thread.status === "replied") &&
    (thread.deliveryMode === "local_demo" ||
      thread.deliveryMode === "sms_webhook") &&
    Array.isArray(thread.messages) &&
    thread.messages.every(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        typeof (message as Record<string, unknown>).id === "number" &&
        ((message as Record<string, unknown>).sender === "driver" ||
          (message as Record<string, unknown>).sender === "yard") &&
        typeof (message as Record<string, unknown>).text === "string",
    ) &&
    typeof thread.updatedAt === "string" &&
    (thread.demoPriceCad === undefined ||
      (typeof thread.demoPriceCad === "number" &&
        Number.isFinite(thread.demoPriceCad) &&
        thread.demoPriceCad > 0))
  );
}

function getSimulatedYardReply(partName: string, yardId: string) {
  const seed = `${yardId}:${partName.toLowerCase()}`.split("").reduce(
    (total, character) => total + character.charCodeAt(0),
    0,
  );
  const priceCad = 125 + (seed % 276) + (seed % 2) * 0.5;
  return {
    priceCad,
    text: `Demo reply (simulated): ${partName} appears to be in stock as a used OEM part for $${priceCad.toFixed(2)} CAD. Please confirm price, condition, and fitment directly with the yard.`,
  };
}

function InfoNote({ children }: { children: string }) {
  return (
    <View style={styles.infoNote}>
      <View style={styles.infoIcon}>
        <Text style={styles.infoIconText}>i</Text>
      </View>
      <Text style={styles.infoText}>{children}</Text>
    </View>
  );
}

function VehicleDetailsCard({ vehicle }: { vehicle: DecodedVehicle }) {
  const details = [
    { label: "Year", value: vehicle.year },
    { label: "Make", value: vehicle.make },
    { label: "Model", value: vehicle.model },
    { label: "Trim", value: vehicle.trim || "Not listed" },
    { label: "Engine", value: vehicle.engine || "Not listed" },
    { label: "Body class", value: vehicle.bodyClass },
  ];

  return (
    <View style={styles.vehicleDetailsCard}>
      <View style={styles.vehicleDetailsHeader}>
        <View style={styles.vehicleDetailsIcon}>
          <Text style={styles.vehicleDetailsIconText}>✓</Text>
        </View>
        <View style={styles.vehicleDetailsHeading}>
          <Text style={styles.eyebrow}>VEHICLE DETAILS FROM VIN</Text>
          <Text style={styles.vehicleDetailsVin}>{vehicle.vin}</Text>
        </View>
      </View>
      {details.map((detail) => (
        <View key={detail.label} style={styles.vehicleDetailRow}>
          <Text style={styles.vehicleDetailLabel}>{detail.label}</Text>
          <Text style={styles.vehicleDetailValue}>{detail.value}</Text>
        </View>
      ))}
      <Text style={styles.vehicleDetailsNote}>
        Decoded using NHTSA vPIC. Please review the details before continuing.
      </Text>
    </View>
  );
}

function SalvageYardsSection({
  onMessageYard,
  onCallYard,
  onAutoRequest,
  onOpenRequest,
  requestThreads,
  requestingThreadKeys,
  requestErrors,
  getRequestThreadKey,
  result,
  isLoading,
  selectedRadiusKm,
  onSelectRadiusKm,
}: {
  onMessageYard: (yard: SalvageYard) => void;
  onCallYard: (yard: SalvageYard) => void;
  onAutoRequest: (yard: SalvageYard) => void;
  onOpenRequest: (thread: YardRequestThread) => void;
  requestThreads: Record<string, YardRequestThread>;
  requestingThreadKeys: Record<string, boolean>;
  requestErrors: Record<string, string>;
  getRequestThreadKey: (yard: SalvageYard) => string;
  result: SalvageYardSearchResult | null;
  isLoading: boolean;
  selectedRadiusKm: number | null;
  onSelectRadiusKm: (radiusKm: number) => void;
}) {
  const [radiusMenuOpen, setRadiusMenuOpen] = useState(false);
  const [yardFilter, setYardFilter] = useState<"used" | "new">("used");
  const [visibleYardCount, setVisibleYardCount] = useState(8);
  const filteredYards =
    result?.yards.filter(
      (yard) => (yard.sourceCategory ?? classifyYardSource(yard)) === yardFilter,
    ) ?? [];

  useEffect(() => {
    setVisibleYardCount(8);
  }, [selectedRadiusKm, yardFilter]);

  return (
    <View style={styles.availablePartsSection}>
      <View style={styles.availablePartsHeading}>
        <View>
          <Text style={styles.eyebrow}>LOCAL SEARCH</Text>
          <Text style={styles.availablePartsTitle}>Nearby salvage yards</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: radiusMenuOpen }}
          onPress={() => setRadiusMenuOpen((open) => !open)}
          style={styles.radiusDropdownButton}
        >
          <Text style={styles.radiusDropdownText}>
            {selectedRadiusKm === null
              ? "Select radius"
              : `${selectedRadiusKm} km`}
          </Text>
          <Text style={styles.radiusDropdownArrow}>{radiusMenuOpen ? "⌃" : "⌄"}</Text>
        </Pressable>
      </View>
      {selectedRadiusKm !== null ? (
        <>
          <View style={styles.yardCountRow}>
            <Text style={styles.yardCountText}>
              {isLoading
                ? `Searching within ${selectedRadiusKm} km…`
                : result?.source === "kelowna_fallback"
                  ? "Example listings · location/radius not verified"
                  : `${filteredYards.length} ${yardFilter === "used" ? "used-part yards" : "new / retail shops"} within ${selectedRadiusKm} km`}
            </Text>
          </View>
          <View style={styles.yardFilterRow}>
            {([
              ["used", "Used (Salvage)"],
              ["new", "New & Retail"],
            ] as const).map(([filter, label]) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: yardFilter === filter }}
                key={filter}
                onPress={() => setYardFilter(filter)}
                style={[
                  styles.yardFilterPill,
                  yardFilter === filter && styles.yardFilterPillSelected,
                ]}
              >
                <Text
                  style={[
                    styles.yardFilterText,
                    yardFilter === filter && styles.yardFilterTextSelected,
                  ]}
                >
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : null}
      {radiusMenuOpen ? (
        <View style={styles.radiusDropdownOptions}>
          {salvageYardRadiusOptions.map((radiusKm) => (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: selectedRadiusKm === radiusKm }}
              key={radiusKm}
              onPress={() => {
                setRadiusMenuOpen(false);
                onSelectRadiusKm(radiusKm);
              }}
              style={[
                styles.radiusDropdownOption,
                selectedRadiusKm === radiusKm && styles.radiusDropdownOptionSelected,
              ]}
            >
              <Text
                style={[
                  styles.radiusDropdownOptionText,
                  selectedRadiusKm === radiusKm &&
                    styles.radiusDropdownOptionTextSelected,
                ]}
              >
                {radiusKm} km
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Text style={styles.nearbyYardsMessage}>
        {selectedRadiusKm === null
          ? "Select a radius to load nearby salvage yards"
          : isLoading
            ? "Checking location and searching nearby yards…"
            : result?.source === "kelowna_fallback"
              ? "Example yards only; results are not matched to your location or radius."
              : result?.yards.length && filteredYards.length === 0
                ? yardFilter === "used"
                  ? "No used/salvage matches found. Try New & Retail."
                  : "No new/retail matches found. Try Used (Salvage)."
                : result?.message ?? "Nearby yard results will appear here."}
      </Text>
      {selectedRadiusKm !== null
        ? filteredYards.slice(0, visibleYardCount).map((yard) => {
            const phoneNumber =
              result?.source === "google_places"
                ? yard.phoneNumber?.trim()
                : undefined;
            const threadKey = getRequestThreadKey(yard);
            const thread = requestThreads[threadKey];
            return (
              <View key={yard.id} style={styles.nearbyYardCard}>
                <View style={styles.nearbyYardTop}>
                  <Text style={styles.nearbyYardName}>{yard.name}</Text>
                  {result?.source === "google_places" ? (
                    <Text style={styles.nearbyYardDistance}>
                      {yard.distanceKm.toFixed(1)} km
                      {yard.distanceSource === "straight_line" ? " straight-line" : ""}
                    </Text>
                  ) : null}
                </View>
                <Text style={styles.nearbyYardAddress}>{yard.address}</Text>
                <Text style={styles.nearbyYardPhone}>
                  {phoneNumber ? `Phone: ${phoneNumber}` : "Phone not listed"}
                </Text>
                <View style={styles.yardCategoryRow}>
                  <Text
                    style={[
                      styles.yardCategoryBadge,
                      yardFilter === "new" && styles.yardCategoryBadgeNew,
                    ]}
                  >
                    {yardFilter === "used" ? "Used parts" : "New / Retail"}
                  </Text>
                </View>
                <View style={styles.yardActions}>
                  {phoneNumber ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => onCallYard(yard)}
                      style={({ pressed }) => [
                        styles.callYardButton,
                        pressed && styles.buttonPressed,
                      ]}
                    >
                      <Text style={styles.callYardButtonText}>Call</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onMessageYard(yard)}
                    style={({ pressed }) => [
                      styles.messageYardButton,
                      styles.messageYardButtonInRow,
                      pressed && styles.buttonPressed,
                    ]}
                  >
                    <Text style={styles.messageYardButtonText}>Message yard</Text>
                  </Pressable>
                </View>
                {thread ? (
                  <View style={styles.requestSentPanel}>
                    <Text style={styles.requestSentText}>
                      {thread.deliveryMode === "local_demo"
                        ? thread.status === "replied"
                          ? "Demo request · Simulated reply received"
                          : "Demo request · Awaiting simulated reply"
                        : requestErrors[threadKey]
                          ? "Not sent · device storage failed"
                        : thread.status === "replied"
                          ? "Request Sent · Reply received"
                          : "Request Sent · Awaiting reply"}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => onOpenRequest(thread)}
                      style={styles.openRequestButton}
                    >
                      <Text style={styles.openRequestButtonText}>
                        Open conversation
                      </Text>
                    </Pressable>
                  </View>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean(requestingThreadKeys[threadKey])}
                    onPress={() => onAutoRequest(yard)}
                    style={({ pressed }) => [
                      styles.autoRequestButton,
                      requestingThreadKeys[threadKey] && styles.buttonDisabled,
                      pressed &&
                        !requestingThreadKeys[threadKey] &&
                        styles.buttonPressed,
                    ]}
                  >
                    <Text
                      style={[
                        styles.autoRequestButtonText,
                        requestingThreadKeys[threadKey] &&
                          styles.buttonDisabledText,
                      ]}
                    >
                      {requestingThreadKeys[threadKey]
                        ? "Sending request…"
                        : "Auto Request · no typing"}
                    </Text>
                  </Pressable>
                )}
                {requestErrors[threadKey] ? (
                  <Text style={styles.requestErrorText}>
                    {requestErrors[threadKey]}
                  </Text>
                ) : null}
              </View>
            );
          })
        : null}
      {selectedRadiusKm !== null &&
      !isLoading &&
      filteredYards.length > visibleYardCount ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setVisibleYardCount(filteredYards.length)}
          style={styles.showMoreYardsButton}
        >
          <Text style={styles.showMoreYardsText}>
            Show {filteredYards.length - visibleYardCount} more
          </Text>
        </Pressable>
      ) : null}
      {result?.source === "kelowna_fallback" ? (
        <Text style={styles.nearbyYardDisclaimer}>
          Fallback examples only; these are not verified business listings.
        </Text>
      ) : null}
    </View>
  );
}

function YardChatScreen({
  part,
  initialMessage,
  messages,
  status,
  isRequestThread,
  demoPriceCad,
  onLogDemoPrice,
  smsEnabled,
  smsWebhookConfigured,
  onClose,
  onSend,
  onRetry,
  onCall,
}: {
  part: AvailablePart;
  initialMessage: string;
  messages: YardChatMessage[];
  status: YardChatStatus;
  isRequestThread: boolean;
  demoPriceCad?: number;
  onLogDemoPrice: () => void;
  smsEnabled: boolean;
  smsWebhookConfigured: boolean;
  onClose: () => void;
  onSend: (message: string) => void;
  onRetry: () => void;
  onCall: () => void;
}) {
  const [draft, setDraft] = useState(initialMessage);
  const [draftFocused, setDraftFocused] = useState(false);
  useEffect(() => {
    setDraft(initialMessage);
  }, [initialMessage]);
  const statusText: Record<YardChatStatus, string> = {
    bot: "Automated demo chat",
    connecting_sms: smsWebhookConfigured
      ? "Contacting the yard by SMS…"
      : smsEnabled
        ? "No SMS webhook is configured; this thread is a demo."
        : "This tier includes no SMS dispatches; this thread is a demo.",
    live_agent: "Live agent connected",
    no_reply: "No reply from the yard. You can retry the SMS.",
  };

  function getMessageLabel(message: YardChatMessage) {
    if (message.kind === "simulated-reply") return "SIMULATED DEMO REPLY";
    if (message.kind === "agent-reply") return "LIVE YARD REPLY";
    if (message.kind === "bot-ack") return "AUTOMATED ACKNOWLEDGMENT";
    if (message.kind === "connection" || message.kind === "typing") {
      return "CONNECTION STATUS";
    }
    return "SIMULATED YARD REPLY";
  }

  function sendMessage() {
    const message = draft.trim();
    if (!message) return;
    onSend(message);
    setDraft("");
  }

  return (
    <SafeAreaView style={styles.chatSafeArea}>
      <StatusBar barStyle="light-content" />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.flex}
      >
        <View style={styles.chatPage}>
          <View style={styles.chatHeader}>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={styles.chatBackButton}
            >
              <Text style={styles.chatBackText}>‹  Nearby yards</Text>
            </Pressable>
            <Text style={styles.chatTitle}>Message Yard</Text>
            <Text style={styles.chatPartName}>{part.name}</Text>
            <Text style={styles.chatYardName}>{part.yard}</Text>
            <View style={styles.chatHeaderActions}>
              <Text style={styles.chatDemoPhone}>
                {part.demoPhone ? `Phone: ${part.demoPhone}` : "Phone not listed"}
              </Text>
              {part.demoPhone ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={onCall}
                  style={styles.chatCallButton}
                >
                  <Text style={styles.chatCallButtonText}>Call yard</Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          <View style={styles.chatDemoNotice}>
            <Text style={styles.chatDemoNoticeText}>
              {isRequestThread
                ? smsWebhookConfigured
                  ? "This request uses the configured SMS webhook. A reply marked demo is simulated and is not a yard confirmation."
                  : "This is a local demo request; it has not been sent to a yard. Any simulated reply is not a stock or price confirmation."
                : `This yard conversation is a demo. Any displayed phone number comes from Google Places. ${
                    smsWebhookConfigured
                      ? "The configured webhook receives your VIN, part, and messages."
                      : smsEnabled
                        ? "No SMS webhook is configured, so messages stay in this demo."
                        : "This plan has no SMS dispatches; messages stay in this local demo."
                  }`}
            </Text>
          </View>

          <View style={styles.chatStatusBar}>
            <Text style={styles.chatStatusText}>{statusText[status]}</Text>
            {status === "no_reply" ? (
              <Pressable
                accessibilityRole="button"
                onPress={onRetry}
                style={styles.chatRetryButton}
              >
                <Text style={styles.chatRetryButtonText}>Retry SMS</Text>
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            contentContainerStyle={styles.chatMessages}
            keyboardShouldPersistTaps="handled"
          >
            {messages.length === 0 ? (
              <View style={styles.chatEmptyState}>
                <Text style={styles.chatEmptyTitle}>Start the conversation</Text>
                <Text style={styles.chatEmptyText}>
                  Ask about this part’s condition or pickup details.
                </Text>
              </View>
            ) : (
              messages
                .filter((message) => message.kind !== "typing" || status !== "live_agent")
                .map((message) => (
                  <View
                    key={message.id}
                    style={[
                      styles.chatMessageGroup,
                      message.sender === "driver" && styles.chatMessageGroupDriver,
                    ]}
                  >
                    {message.sender === "yard" ? (
                      <Text style={styles.chatReplyLabel}>{getMessageLabel(message)}</Text>
                    ) : null}
                    <View
                      style={[
                        styles.chatBubble,
                        message.sender === "driver"
                          ? styles.chatBubbleDriver
                          : styles.chatBubbleYard,
                      ]}
                    >
                      <Text
                        style={[
                          styles.chatMessageText,
                          message.sender === "driver" && styles.chatMessageTextDriver,
                        ]}
                      >
                        {message.text}
                      </Text>
                    </View>
                    {message.kind === "simulated-reply" &&
                    demoPriceCad !== undefined ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={onLogDemoPrice}
                        style={styles.logDemoPriceButton}
                      >
                        <Text style={styles.logDemoPriceButtonText}>
                          Log demo price · ${demoPriceCad.toFixed(2)} CAD
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                ))
            )}
          </ScrollView>

          <View style={styles.chatComposer}>
            <TextInput
              accessibilityLabel="Write a message to the yard"
              multiline
              onChangeText={setDraft}
              onFocus={() => setDraftFocused(true)}
              onBlur={() => setDraftFocused(false)}
              onSubmitEditing={sendMessage}
              placeholder="Write a message…"
              placeholderTextColor={colors.muted}
              returnKeyType="send"
              style={[styles.chatInput, draftFocused && styles.inputFocused]}
              value={draft}
            />
            <Pressable
              accessibilityRole="button"
              disabled={!draft.trim()}
              onPress={sendMessage}
              style={[
                styles.chatSendButton,
                !draft.trim() && styles.buttonDisabled,
              ]}
            >
              <Text
                style={[
                  styles.chatSendText,
                  !draft.trim() && styles.buttonDisabledText,
                ]}
              >
                Send
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function findMatchingAvailablePart(requestedName: string) {
  const normalizedRequest = requestedName.trim().toLowerCase();
  if (!normalizedRequest) return null;

  const matches = availableParts.filter((availablePart) => {
    const normalizedPartName = availablePart.name.toLowerCase();
    return (
      normalizedPartName === normalizedRequest ||
      normalizedPartName.startsWith(normalizedRequest) ||
      normalizedRequest.startsWith(normalizedPartName)
    );
  });

  return matches.length === 1 ? matches[0] : null;
}

function SubscriptionPaywall({
  busyTier,
  isRestoring,
  message,
  packages,
  packagesLoading,
  previewTier,
  onSelectTier,
  onContinuePreview,
  onRestore,
}: {
  busyTier: SubscriptionTier | null;
  isRestoring: boolean;
  message: string;
  packages: RevenueCatPackages;
  packagesLoading: boolean;
  previewTier: PaidSubscriptionTier | null;
  onSelectTier: (tier: SubscriptionTier) => void;
  onContinuePreview: () => void;
  onRestore: () => void;
}) {
  const tiers: SubscriptionTier[] = ["free", "monthly", "annual"];
  const busy = busyTier !== null || isRestoring;
  const monthlyPrice = packages.monthly?.product.price ?? 0;
  const annualPrice = packages.annual?.product.price ?? 0;
  const annualSavingsPercent =
    monthlyPrice > 0 && annualPrice > 0
      ? Math.round((1 - annualPrice / (monthlyPrice * 12)) * 100)
      : null;

  function planButton(tier: SubscriptionTier, title: string) {
    const selected = busyTier === tier;
    const unavailable = tier !== "free" && !packages[tier];
    return (
      <Pressable
        accessibilityRole="button"
        disabled={busy || unavailable}
        key={tier}
        onPress={() => onSelectTier(tier)}
        style={[
          styles.paywallPlanButton,
          tier === "free" && styles.paywallFreeButton,
          tier !== "free" && styles.paywallPaidButton,
          (busy && !selected) || unavailable ? styles.buttonDisabled : null,
        ]}
      >
        {selected ? (
          <ActivityIndicator color={tier === "free" ? colors.green : colors.paper} />
        ) : (
          <Text
            style={[
              styles.paywallPlanButtonText,
              tier === "free" && styles.paywallFreeButtonText,
              (busy && !selected) || unavailable ? styles.buttonDisabledText : null,
            ]}
          >
            {title}
          </Text>
        )}
      </Pressable>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" />
      <ScrollView
        contentContainerStyle={styles.paywallScroll}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.paywallPage}>
          <View style={styles.paywallHero}>
            <View style={styles.brandRow}>
              <View style={styles.brandMark}>
                <Text style={styles.brandMarkText}>P</Text>
              </View>
              <Text style={styles.brandName}>PARTSCOUT</Text>
              <View style={styles.heroBadge}>
                <Text style={styles.heroBadgeText}>MEMBERSHIPS</Text>
              </View>
            </View>
            <Text style={styles.paywallHeroTitle}>A better way to find your part.</Text>
            <Text style={styles.paywallHeroText}>
              Choose a plan before setting up your driver profile.
            </Text>
          </View>

          <View style={styles.paywallCard}>
            <Text style={styles.eyebrow}>COMPARE PLANS · CAD</Text>
            <Text style={styles.paywallTitle}>Pick what works for you</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.paywallMatrix}>
                <View style={styles.paywallMatrixHeader}>
                  <View style={styles.paywallFeatureColumn}>
                    <Text style={styles.paywallColumnLabel}>FEATURE</Text>
                  </View>
                  {tiers.map((tier) => (
                    <View key={tier} style={styles.paywallTierColumn}>
                      <Text style={styles.paywallTierName}>
                        {tier === "free" ? "FREE" : tier.toUpperCase()}
                      </Text>
                      <Text style={styles.paywallTierPrice}>
                        {tier === "free"
                          ? "CA$0.00"
                          : packages[tier]?.product.priceString ??
                            (packagesLoading ? "Loading…" : "Unavailable")}
                      </Text>
                      <Text style={styles.paywallTierCadence}>
                        / {subscriptionPricing[tier].cadence}
                      </Text>
                      {tier === "annual" ? (
                        <Text style={styles.paywallSavings}>
                          {annualSavingsPercent === null
                            ? " "
                            : `~${annualSavingsPercent}% off`}
                        </Text>
                      ) : null}
                    </View>
                  ))}
                </View>

                {subscriptionFeatureRows.map((row) => (
                  <View key={row.label} style={styles.paywallFeatureRow}>
                    <View style={styles.paywallFeatureColumn}>
                      <Text style={styles.paywallFeatureLabel}>{row.label}</Text>
                    </View>
                    {tiers.map((tier) => (
                      <View key={tier} style={styles.paywallTierColumn}>
                        <Text
                          style={[
                            styles.paywallFeatureValue,
                            row.values[tier] === "—" && styles.paywallFeatureUnavailable,
                          ]}
                        >
                          {row.label === "Savings vs. monthly" && tier === "annual"
                            ? annualSavingsPercent === null
                              ? "—"
                              : `~${annualSavingsPercent}% off`
                            : row.values[tier]}
                        </Text>
                      </View>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>

            <Text style={styles.paywallFeatureNote}>
              This is a plan preview. SMS dispatch, request history, watchlists, priority routing,
              and stock alerts require services that are not yet connected.
            </Text>

            {message ? <Text style={styles.paywallMessage}>{message}</Text> : null}

            {planButton("free", "Continue with Free")}
            <View style={styles.paywallPaidButtons}>
              {planButton(
                "monthly",
                `Choose Monthly · ${packages.monthly?.product.priceString ?? (packagesLoading ? "Loading…" : "Unavailable")}`,
              )}
              {planButton(
                "annual",
                `Choose Annual · ${packages.annual?.product.priceString ?? (packagesLoading ? "Loading…" : "Unavailable")}`,
              )}
            </View>

            {previewTier ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={onContinuePreview}
                style={styles.paywallPreviewButton}
              >
                <Text style={styles.paywallPreviewButtonText}>
                  Continue with {previewTier} development preview
                </Text>
                <Text style={styles.paywallPreviewNote}>
                  No purchase or paid entitlement was created.
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onRestore}
              style={styles.paywallRestoreButton}
            >
              {isRestoring ? (
                <ActivityIndicator color={colors.green} />
              ) : (
                <Text style={styles.paywallRestoreText}>Restore purchases</Text>
              )}
            </Pressable>
          </View>

          <Text style={styles.paywallRuntimeNote}>
            {__DEV__
              ? "Development preview: Expo Go supports RevenueCat Test Store Browser Mode. Test Store purchases do not bill. If native purchases are unavailable, use the clearly labeled preview option."
              : "Paid plans are verified through RevenueCat and can be restored from this screen."}
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function IntroSplash() {
  const [visible, setVisible] = useState(true);
  const opacity = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.85)).current;

  useEffect(() => {
    Animated.sequence([
      Animated.parallel([
        Animated.timing(opacity, {
          toValue: 1,
          duration: 360,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(scale, {
          toValue: 1,
          duration: 360,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]),
      Animated.delay(650),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 400,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) setVisible(false);
    });
  }, [opacity, scale]);

  if (!visible) return null;

  return (
    <Animated.View
      pointerEvents="auto"
      style={[
        styles.introSplash,
        { opacity, transform: [{ scale }] },
      ]}
    >
      <View style={styles.brandMark}>
        <Text style={styles.brandMarkText}>P</Text>
      </View>
      <Text style={styles.introWordmark}>PARTSCOUT</Text>
    </Animated.View>
  );
}

export default function App() {
  return (
    <>
      <AppContent />
      <IntroSplash />
    </>
  );
}

function AppContent() {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [storageState, setStorageState] = useState<"loading" | "ready" | "error">("loading");
  const [storageError, setStorageError] = useState("");
  const [paywallCompleted, setPaywallCompleted] = useState(false);
  const [subscriptionTier, setSubscriptionTier] = useState<SubscriptionTier | null>(null);
  const [subscriptionAccess, setSubscriptionAccess] =
    useState<SubscriptionAccess | null>(null);
  const [onboardingCompleted, setOnboardingCompleted] = useState(false);
  const [onboardingAnswers, setOnboardingAnswers] =
    useState<OnboardingAnswers>(emptyOnboardingAnswers);
  const [busyTier, setBusyTier] = useState<SubscriptionTier | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [paywallMessage, setPaywallMessage] = useState("");
  const [previewTier, setPreviewTier] = useState<PaidSubscriptionTier | null>(null);
  const [revenueCatPackages, setRevenueCatPackages] =
    useState<RevenueCatPackages>({});
  const [packagesLoading, setPackagesLoading] = useState(true);

  useEffect(() => {
    void initializeRevenueCat();
  }, []);

  useEffect(() => {
    let active = true;

    async function loadOnboarding() {
      setStorageState("loading");
      setStorageError("");

      try {
        if (DEV_ALWAYS_REQUIRE_LOGIN_INFO) {
          await AsyncStorage.removeItem(ONBOARDING_STORAGE_KEY);
          if (!active) return;
          setOnboardingAnswers(emptyOnboardingAnswers);
          setOnboardingCompleted(false);
          setPaywallCompleted(false);
          setSubscriptionTier(null);
          setSubscriptionAccess(null);
        } else {
          const storedValue = await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY);
          if (!active) return;

          if (storedValue === null) {
            setOnboardingAnswers(emptyOnboardingAnswers);
            setOnboardingCompleted(false);
            setPaywallCompleted(false);
            setSubscriptionTier(null);
            setSubscriptionAccess(null);
          } else {
            const parsedValue: unknown = JSON.parse(storedValue);
            if (!isSavedOnboarding(parsedValue)) {
              throw new Error("Saved onboarding data has an unexpected format.");
            }
            const storedTier = isSubscriptionTier(parsedValue.tier)
              ? parsedValue.tier
              : null;
            const storedAccess = isSubscriptionAccess(parsedValue.subscriptionAccess)
              ? parsedValue.subscriptionAccess
              : null;
            const hasCompletedPaywall =
              parsedValue.paywallCompleted === true &&
              storedTier !== null &&
              (storedTier === "free"
                ? storedAccess === null || storedAccess === "free"
                : storedAccess === "entitled" ||
                  (__DEV__ && storedAccess === "preview"));
            setOnboardingAnswers(parsedValue);
            setOnboardingCompleted(parsedValue.completed);
            setPaywallCompleted(hasCompletedPaywall);
            setSubscriptionTier(hasCompletedPaywall ? storedTier : null);
            setSubscriptionAccess(
              hasCompletedPaywall
                ? storedTier === "free"
                  ? "free"
                  : storedAccess ?? "preview"
                : null,
            );
          }
        }
        setStorageState("ready");
      } catch {
        if (active) {
          setStorageError("We couldn’t load your saved setup. Please try again.");
          setStorageState("error");
        }
      }
    }

    void loadOnboarding();
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  useEffect(() => {
    if (storageState !== "ready" || paywallCompleted) return;

    let active = true;
    setPackagesLoading(true);
    setRevenueCatPackages({});

    getDefaultOfferingPackages()
      .then((packages) => {
        if (!active) return;
        setRevenueCatPackages(packages);
        if (!packages.monthly || !packages.annual) {
          setPaywallMessage(
            "Monthly or annual plans are not available in the default RevenueCat offering.",
          );
        }
      })
      .catch((error: unknown) => {
        console.error("RevenueCat offering could not be loaded.", error);
        if (active) {
          setPaywallMessage(
            "Plans could not be loaded. Check the RevenueCat offering and try again.",
          );
        }
      })
      .finally(() => {
        if (active) setPackagesLoading(false);
      });

    return () => {
      active = false;
    };
  }, [storageState, paywallCompleted]);

  async function persistPaywallSelection(
    tier: SubscriptionTier,
    access: SubscriptionAccess,
  ) {
    const savedValue: SavedOnboarding = {
      ...onboardingAnswers,
      completed: onboardingCompleted,
      paywallCompleted: true,
      tier,
      subscriptionAccess: access,
    };
    try {
      await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(savedValue));
    } catch {
      setPaywallMessage("We couldn't save your plan selection. Please try again.");
      return false;
    }
    setSubscriptionTier(tier);
    setSubscriptionAccess(access);
    setPaywallCompleted(true);
    setPaywallMessage("");
    return true;
  }

  async function chooseTier(tier: SubscriptionTier) {
    setPaywallMessage("");
    setPreviewTier(null);
    setBusyTier(tier);
    try {
      if (tier === "free") {
        await persistPaywallSelection("free", "free");
        return;
      }

      const selectedPackage = revenueCatPackages[tier];
      if (!selectedPackage) {
        setPaywallMessage(`The ${tier} plan is not available right now.`);
        return;
      }

      const hasActiveEntitlement =
        await purchaseRevenueCatPackage(selectedPackage);
      if (hasActiveEntitlement) {
        await persistPaywallSelection(tier, "entitled");
      } else {
        setPaywallMessage(
          "The purchase completed, but no active entitlement was found. Check the product-to-entitlement mapping in RevenueCat.",
        );
        if (__DEV__) setPreviewTier(tier);
      }
    } catch (error: unknown) {
      if (isUserCancelledPurchase(error)) return;
      console.error("RevenueCat purchase failed.", error);
      setPaywallMessage(
        "RevenueCat couldn't complete this purchase in the current runtime.",
      );
      if (__DEV__ && tier !== "free") setPreviewTier(tier);
    } finally {
      setBusyTier(null);
    }
  }

  async function restorePurchases() {
    setPaywallMessage("");
    setPreviewTier(null);
    setIsRestoring(true);
    try {
      const result = await restoreSubscription();
      if (result.status === "restored") {
        await persistPaywallSelection(result.tier, "entitled");
      } else if (result.status === "no_purchases") {
        setPaywallMessage("No active PartScout subscription was found to restore.");
      } else {
        setPaywallMessage(result.message);
      }
    } catch (error: unknown) {
      console.error("RevenueCat restore action failed.", error);
      setPaywallMessage("Purchases couldn't be restored in the current runtime.");
    } finally {
      setIsRestoring(false);
    }
  }

  async function continueWithPreview() {
    if (!previewTier) return;
    const saved = await persistPaywallSelection(previewTier, "preview");
    if (saved) setPreviewTier(null);
  }

  async function finishOnboarding(answers: OnboardingAnswers) {
    const savedValue: SavedOnboarding = {
      ...answers,
      completed: true,
      paywallCompleted: true,
      tier: subscriptionTier ?? "free",
      subscriptionAccess: subscriptionAccess ?? "free",
    };
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(savedValue));
    setOnboardingAnswers(answers);
    setOnboardingCompleted(true);
  }

  if (storageState === "loading") {
    return (
      <SafeAreaView style={styles.startupScreen}>
        <StatusBar barStyle="light-content" />
        <ActivityIndicator color={colors.green} size="large" />
        <Text style={styles.startupText}>Getting PartScout ready…</Text>
      </SafeAreaView>
    );
  }

  if (storageState === "error") {
    return (
      <SafeAreaView style={styles.startupScreen}>
        <StatusBar barStyle="light-content" />
        <Text style={styles.cardTitle}>We couldn’t open PartScout.</Text>
        <Text style={styles.cardIntro}>{storageError}</Text>
        <PrimaryButton onPress={() => setLoadAttempt((attempt) => attempt + 1)} title="Try again" />
      </SafeAreaView>
    );
  }

  if (!paywallCompleted) {
    return (
      <SubscriptionPaywall
        busyTier={busyTier}
        isRestoring={isRestoring}
        message={paywallMessage}
        packages={revenueCatPackages}
        packagesLoading={packagesLoading}
        onContinuePreview={() => void continueWithPreview()}
        onRestore={() => void restorePurchases()}
        onSelectTier={(tier) => void chooseTier(tier)}
        previewTier={previewTier}
      />
    );
  }

  if (!onboardingCompleted) {
    return (
      <Onboarding
        initialAnswers={onboardingAnswers}
        onFinish={finishOnboarding}
        onBackToPaywall={(answers) => {
          setOnboardingAnswers(answers);
          setPaywallMessage("");
          setPaywallCompleted(false);
        }}
      />
    );
  }

  return (
    <MainApp
      firstName={onboardingAnswers.firstName}
      subscriptionAccess={subscriptionAccess ?? "free"}
      subscriptionTier={subscriptionTier ?? "free"}
    />
  );
}

function Onboarding({
  initialAnswers,
  onFinish,
  onBackToPaywall,
}: {
  initialAnswers: OnboardingAnswers;
  onFinish: (answers: OnboardingAnswers) => Promise<void>;
  onBackToPaywall: (answers: OnboardingAnswers) => void;
}) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<OnboardingAnswers>(initialAnswers);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const canContinue = [
    answers.firstName.trim().length > 0 && answers.lastName.trim().length > 0,
    /^\d{1,3}$/.test(answers.age) && Number(answers.age) > 0,
    answers.referral.length > 0,
    answers.interests.length > 0,
  ][step];

  async function finish() {
    setSaving(true);
    setSaveError("");
    try {
      await onFinish(answers);
    } catch {
      setSaveError("We couldn’t save your answers. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  function toggleInterest(interest: string) {
    setAnswers((current) => ({
      ...current,
      interests: current.interests.includes(interest)
        ? current.interests.filter((item) => item !== interest)
        : [...current.interests, interest],
    }));
  }

  const stepTitles = [
    "What should we call you?",
    "A little about you",
    "How did you find us?",
    "What are you looking for?",
  ];
  const stepDescriptions = [
    "Add your name so we can make this feel a little more personal.",
    "This helps us understand who we’re building PartScout for.",
    "Pick the place where you first heard about PartScout.",
    "Choose all the things you’re interested in.",
  ];

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.onboardingScroll}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.onboardingPage}>
            <View style={styles.onboardingHero}>
              <View style={styles.brandRow}>
                <View style={styles.brandMark}>
                  <Text style={styles.brandMarkText}>P</Text>
                </View>
                <Text style={styles.brandName}>PARTSCOUT</Text>
                <Text style={styles.onboardingStepCount}>{step + 1} OF 4</Text>
              </View>
              <View style={styles.onboardingProgressTrack}>
                <View
                  style={[
                    styles.onboardingProgressFill,
                    { width: `${((step + 1) / 4) * 100}%` },
                  ]}
                />
              </View>
              <Text style={styles.onboardingHeroTitle}>A quick hello</Text>
              <Text style={styles.onboardingHeroText}>
                A few quick taps help us make your experience feel right.
              </Text>
            </View>

            <View style={styles.onboardingCard}>
              <Text style={styles.eyebrow}>LET’S GET TO KNOW YOU</Text>
              <Text style={styles.cardTitle}>{stepTitles[step]}</Text>
              <Text style={styles.cardIntro}>{stepDescriptions[step]}</Text>

              {step === 0 ? (
                <>
                  <Field
                    label="First name"
                    onChangeText={(firstName) =>
                      setAnswers((current) => ({ ...current, firstName }))
                    }
                    placeholder="Your first name"
                    value={answers.firstName}
                  />
                  <Field
                    label="Last name"
                    onChangeText={(lastName) =>
                      setAnswers((current) => ({ ...current, lastName }))
                    }
                    placeholder="Your last name"
                    value={answers.lastName}
                  />
                </>
              ) : null}

              {step === 1 ? (
                <Field
                  keyboardType="numeric"
                  label="Age"
                  maxLength={3}
                  onChangeText={(age) =>
                    setAnswers((current) => ({
                      ...current,
                      age: age.replace(/\D/g, ""),
                    }))
                  }
                  placeholder="Your age"
                  value={answers.age}
                />
              ) : null}

              {step === 2 ? (
                <View style={styles.onboardingChoices}>
                  {referralOptions.map((option) => {
                    const selected = answers.referral === option;
                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        key={option}
                        onPress={() =>
                          setAnswers((current) => ({ ...current, referral: option }))
                        }
                        style={[
                          styles.onboardingChoice,
                          selected && styles.onboardingChoiceSelected,
                        ]}
                      >
                        <Text
                          style={[
                            styles.onboardingChoiceText,
                            selected && styles.onboardingChoiceTextSelected,
                          ]}
                        >
                          {option}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {step === 3 ? (
                <View style={styles.onboardingChoices}>
                  {interestOptions.map((option) => {
                    const selected = answers.interests.includes(option);
                    return (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        key={option}
                        onPress={() => toggleInterest(option)}
                        style={[
                          styles.onboardingChoice,
                          styles.onboardingInterestChoice,
                          selected && styles.onboardingChoiceSelected,
                        ]}
                      >
                        <View
                          style={[
                            styles.onboardingCheck,
                            selected && styles.onboardingCheckSelected,
                          ]}
                        >
                          {selected ? <Text style={styles.onboardingCheckMark}>✓</Text> : null}
                        </View>
                        <Text
                          style={[
                            styles.onboardingChoiceText,
                            selected && styles.onboardingChoiceTextSelected,
                          ]}
                        >
                          {option}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {saveError ? <Text style={styles.onboardingError}>{saveError}</Text> : null}

              <View style={styles.onboardingButtons}>
                <Pressable
                  accessibilityRole="button"
                  disabled={saving}
                  onPress={() =>
                    step === 0
                      ? onBackToPaywall(answers)
                      : setStep((current) => current - 1)
                  }
                  style={[
                    styles.onboardingBackButton,
                    saving && styles.onboardingBackDisabled,
                  ]}
                >
                  <Text style={styles.onboardingBackText}>
                    {step === 0 ? "Back to plans" : "Back"}
                  </Text>
                </Pressable>
                {step < 3 ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={!canContinue || saving}
                    onPress={() => setStep((current) => current + 1)}
                    style={[
                      styles.onboardingNextButton,
                      (!canContinue || saving) && styles.buttonDisabled,
                    ]}
                  >
                    <Text
                      style={[
                        styles.onboardingNextText,
                        (!canContinue || saving) && styles.buttonDisabledText,
                      ]}
                    >
                      Next
                    </Text>
                    <Text
                      style={[
                        styles.onboardingNextArrow,
                        (!canContinue || saving) && styles.buttonDisabledText,
                      ]}
                    >
                      ›
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    disabled={!canContinue || saving}
                    onPress={() => void finish()}
                    style={[
                      styles.onboardingNextButton,
                      (!canContinue || saving) && styles.buttonDisabled,
                    ]}
                  >
                    {saving ? (
                      <ActivityIndicator color={colors.paper} />
                    ) : (
                      <Text
                        style={[
                          styles.onboardingNextText,
                          (!canContinue || saving) && styles.buttonDisabledText,
                        ]}
                      >
                        Finish
                      </Text>
                    )}
                  </Pressable>
                )}
              </View>

              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => void finish()}
                style={styles.skipButton}
              >
                <Text style={styles.skipButtonText}>Skip for now</Text>
              </Pressable>
            </View>
            <Text style={styles.onboardingPrivacy}>
              Your answers stay on this device and help personalize your welcome.
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function MainApp({
  firstName,
  subscriptionTier,
  subscriptionAccess,
}: {
  firstName: string;
  subscriptionTier: SubscriptionTier;
  subscriptionAccess: SubscriptionAccess;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [vin, setVin] = useState("");
  const [decodedVehicle, setDecodedVehicle] = useState<DecodedVehicle | null>(null);
  const [salvageYardSearch, setSalvageYardSearch] =
    useState<SalvageYardSearchResult | null>(null);
  const [isSearchingSalvageYards, setIsSearchingSalvageYards] = useState(false);
  const [selectedYardRadiusKm, setSelectedYardRadiusKm] = useState<number | null>(null);
  const [isDecodingVin, setIsDecodingVin] = useState(false);
  const [vinDecodeError, setVinDecodeError] = useState("");
  const [year, setYear] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [part, setPart] = useState("");
  const [otherPart, setOtherPart] = useState("");
  const [details, setDetails] = useState("");
  const [detailsFocused, setDetailsFocused] = useState(false);
  const [selectedPartListing, setSelectedPartListing] = useState<AvailablePart | null>(null);
  const [activeChatPart, setActiveChatPart] = useState<AvailablePart | null>(null);
  const [yardMessages, setYardMessages] = useState<Record<string, YardChatMessage[]>>({});
  const [yardChatStatuses, setYardChatStatuses] = useState<
    Record<string, YardChatStatus>
  >({});
  const [yardRequestThreads, setYardRequestThreads] = useState<
    Record<string, YardRequestThread>
  >({});
  const [requestingThreadKeys, setRequestingThreadKeys] = useState<
    Record<string, boolean>
  >({});
  const [requestErrors, setRequestErrors] = useState<Record<string, string>>({});
  const [activeRequestThreadKey, setActiveRequestThreadKey] = useState<
    string | null
  >(null);
  const [replyBanner, setReplyBanner] = useState<{
    threadKey: string;
    yardName: string;
    preview: string;
    isSimulated: boolean;
  } | null>(null);
  const [quoteEntrySource, setQuoteEntrySource] =
    useState<"yard_reported" | "simulated_demo">("yard_reported");
  const [loggedYardQuotes, setLoggedYardQuotes] = useState<
    Record<string, LoggedYardQuote>
  >({});
  const [isLoadingYardQuotes, setIsLoadingYardQuotes] = useState(true);
  const [quoteStorageError, setQuoteStorageError] = useState("");
  const [quoteEntryYard, setQuoteEntryYard] = useState<SalvageYard | null>(null);
  const [quotePriceInput, setQuotePriceInput] = useState("");
  const [quoteInputFocused, setQuoteInputFocused] = useState(false);
  const [quoteEntryError, setQuoteEntryError] = useState("");
  const [isSavingYardQuote, setIsSavingYardQuote] = useState(false);
  const vinRef = useRef(vin);
  const decodeRequestId = useRef(0);
  const yardSearchRequestId = useRef(0);
  const decodeController = useRef<AbortController | null>(null);
  const messageId = useRef(0);
  const driverSendCounts = useRef<Record<string, number>>({});
  const lastSmsInquiries = useRef<Record<string, YardSmsInquiry>>({});
  const smsRequestVersions = useRef<Record<string, number>>({});
  const liveReplyReady = useRef<Record<string, boolean>>({});
  const pendingAgentReplies = useRef<Record<string, string>>({});
  const replyTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const bannerTranslateX = useRef(
    new Animated.Value(Dimensions.get("window").width),
  ).current;
  const yardRequestThreadsRef = useRef(yardRequestThreads);
  const submittingThreadKeys = useRef(new Set<string>());

  const smsEnabled =
    subscriptionTier !== "free" && subscriptionAccess === "entitled";
  const smsWebhookConfigured = smsEnabled && Boolean(YARD_SMS_WEBHOOK_URL);
  const vinIsValid = isValidVinFormat(vin);
  const vehicleIsComplete = vinIsValid && decodedVehicle?.vin === vin;
  const partIsComplete = part.length > 0 && (part !== "Other" || otherPart.trim().length > 0);
  const requestedPart = part === "Other" ? otherPart.trim() : part;
  const quoteVin = decodedVehicle?.vin ?? vin;
  const quoteStorageKey =
    quoteVin && requestedPart
      ? `${YARD_QUOTES_STORAGE_KEY}:${encodeURIComponent(quoteVin)}:${encodeURIComponent(requestedPart.toLowerCase())}`
      : null;
  const currentYardQuotes =
    salvageYardSearch?.source === "google_places"
      ? salvageYardSearch.yards
          .filter(
            (yard) =>
              yard.sourceCategory === "used" ||
              yard.sourceCategory === "new",
          )
          .map((yard) => ({
            yard,
            quote: loggedYardQuotes[yard.id],
          }))
          .sort((left, right) => {
            if (left.quote && right.quote) {
              return (
                left.quote.priceCents - right.quote.priceCents ||
                left.yard.distanceKm - right.yard.distanceKm
              );
            }
            if (left.quote) return -1;
            if (right.quote) return 1;
            return left.yard.distanceKm - right.yard.distanceKm;
          })
      : [];
  const sortedLoggedYardQuotes = sortLoggedYardQuotes(
    Object.values(loggedYardQuotes),
  );
  const reportedYardQuotes = sortedLoggedYardQuotes.filter(
    (quote) => quote.source !== "simulated_demo",
  );
  const lowestLoggedQuoteCents =
    getLowestLoggedQuoteCents(reportedYardQuotes);
  const lowestLoggedQuoteCount =
    lowestLoggedQuoteCents === null
      ? 0
      : reportedYardQuotes.filter(
          (quote) => quote.priceCents === lowestLoggedQuoteCents,
        ).length;
  const selectedPartStatusStyles = selectedPartListing
    ? {
        "In Stock": { badge: styles.partStatusInStock, text: styles.partStatusTextInStock },
        "Low Stock": { badge: styles.partStatusLowStock, text: styles.partStatusTextLowStock },
        "On Hold": { badge: styles.partStatusOnHold, text: styles.partStatusTextOnHold },
      }[selectedPartListing.status]
    : null;

  useEffect(
    () => () => {
      decodeRequestId.current += 1;
      decodeController.current?.abort();
      replyTimers.current.forEach((timer) => clearTimeout(timer));
      replyTimers.current.clear();
    },
    [],
  );

  useEffect(() => {
    if (step !== 4 || !quoteStorageKey) return;
    const storageKey = quoteStorageKey;
    let cancelled = false;
    setIsLoadingYardQuotes(true);
    setQuoteStorageError("");
    setLoggedYardQuotes({});

    async function loadQuotes() {
      try {
        const storedValue = await AsyncStorage.getItem(storageKey);
        if (cancelled) return;
        if (!storedValue) {
          setLoggedYardQuotes({});
          return;
        }
        const parsedValue: unknown = JSON.parse(storedValue);
        if (!Array.isArray(parsedValue)) {
          throw new Error("Saved quote data is not a list.");
        }
        const validQuotes = parsedValue.filter(
          (quote): quote is LoggedYardQuote =>
            isLoggedYardQuote(quote) &&
            quote.vin === quoteVin &&
            quote.partName === requestedPart,
        );
        setLoggedYardQuotes(
          validQuotes.reduce<Record<string, LoggedYardQuote>>(
            (quotesByYard, quote) => {
              quotesByYard[quote.yardId] = quote;
              return quotesByYard;
            },
            {},
          ),
        );
      } catch {
        if (!cancelled) {
          setLoggedYardQuotes({});
          setQuoteStorageError(
            "Saved quotes could not be loaded. You can still add quotes for this request.",
          );
        }
      } finally {
        if (!cancelled) setIsLoadingYardQuotes(false);
      }
    }

    void loadQuotes();
    return () => {
      cancelled = true;
    };
  }, [step, quoteStorageKey, quoteVin, requestedPart]);

  useEffect(() => {
    if (
      (step !== 3 && step !== 4) ||
      salvageYardSearch?.source !== "google_places" ||
      !quoteVin ||
      !requestedPart
    ) {
      return;
    }
    let cancelled = false;
    const yards = salvageYardSearch.yards;
    const keys = yards.map((yard) =>
      buildYardRequestStorageKey(quoteVin, requestedPart, yard.id),
    );
    void AsyncStorage.multiGet(keys)
      .then((storedEntries) => {
        if (cancelled) return;
        const loadedThreads: Record<string, YardRequestThread> = {};
        storedEntries.forEach(([key, storedValue]) => {
          if (!storedValue) return;
          try {
            const parsedValue: unknown = JSON.parse(storedValue);
            if (
              isYardRequestThread(parsedValue) &&
              parsedValue.storageKey === key &&
              parsedValue.vin === quoteVin &&
              parsedValue.partName === requestedPart
            ) {
              loadedThreads[key] = parsedValue;
            }
          } catch {
            setRequestErrors((current) => ({
              ...current,
              [key]: "This saved request could not be opened.",
            }));
          }
        });
        const mergedThreads = { ...yardRequestThreadsRef.current, ...loadedThreads };
        yardRequestThreadsRef.current = mergedThreads;
        setYardRequestThreads(mergedThreads);
      })
      .catch(() => {
        if (!cancelled) {
          setRequestErrors((current) => ({
            ...current,
            ...Object.fromEntries(
              keys.map((key) => [
                key,
                "Saved requests could not be loaded on this device.",
              ]),
            ),
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [step, salvageYardSearch, quoteVin, requestedPart]);

  useEffect(() => {
    if (!replyBanner) return;
    bannerTranslateX.setValue(Dimensions.get("window").width);
    Animated.timing(bannerTranslateX, {
      toValue: 0,
      duration: 360,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
    const timer = setTimeout(() => setReplyBanner(null), 6000);
    replyTimers.current.add(timer);
    return () => {
      clearTimeout(timer);
      replyTimers.current.delete(timer);
    };
  }, [replyBanner, bannerTranslateX]);

  function appendYardMessage(
    partId: string,
    sender: YardChatMessage["sender"],
    text: string,
    kind?: YardChatMessage["kind"],
  ) {
    const message: YardChatMessage = {
      id: messageId.current++,
      sender,
      text,
      kind,
    };
    setYardMessages((current) => ({
      ...current,
      [partId]: [...(current[partId] ?? []), message],
    }));
  }

  function receiveYardAgentReply(partId: string, reply: string) {
    setYardChatStatuses((current) => ({ ...current, [partId]: "live_agent" }));
    setYardMessages((current) => ({
      ...current,
      [partId]: (current[partId] ?? []).filter((message) => message.kind !== "typing"),
    }));
    appendYardMessage(partId, "yard", reply, "agent-reply");
  }

  async function saveRequestThread(thread: YardRequestThread) {
    const updatedThreads = {
      ...yardRequestThreadsRef.current,
      [thread.storageKey]: thread,
    };
    yardRequestThreadsRef.current = updatedThreads;
    setYardRequestThreads({ ...updatedThreads });
    try {
      await AsyncStorage.setItem(thread.storageKey, JSON.stringify(thread));
      setRequestErrors((current) => {
        if (!current[thread.storageKey]) return current;
        const next = { ...current };
        delete next[thread.storageKey];
        return next;
      });
      return true;
    } catch {
      setRequestErrors((current) => ({
        ...current,
        [thread.storageKey]:
          "This conversation is available now, but could not be saved on this device.",
      }));
      return false;
    }
  }

  function appendRequestThreadMessage(
    thread: YardRequestThread,
    sender: YardChatMessage["sender"],
    text: string,
    kind?: YardChatMessage["kind"],
  ) {
    return {
      ...thread,
      messages: [
        ...thread.messages,
        { id: messageId.current++, sender, text, kind },
      ],
      updatedAt: new Date().toISOString(),
    };
  }

  function showYardReplyBanner(
    thread: YardRequestThread,
    preview: string,
    isSimulated: boolean,
  ) {
    setReplyBanner({
      threadKey: thread.storageKey,
      yardName: thread.yardName,
      preview,
      isSimulated,
    });
  }

  async function receiveRequestThreadReply(
    threadKey: string,
    reply: string,
    isSimulated: boolean,
    demoPriceCad?: number,
  ) {
    const currentThread = yardRequestThreadsRef.current[threadKey];
    if (!currentThread) return;
    const repliedThread = {
      ...appendRequestThreadMessage(
        currentThread,
        "yard",
        reply,
        isSimulated ? "simulated-reply" : "agent-reply",
      ),
      status: "replied" as const,
      ...(isSimulated && demoPriceCad !== undefined ? { demoPriceCad } : {}),
    };
    await saveRequestThread(repliedThread);
    if (
      repliedThread.vin === quoteVin &&
      repliedThread.partName === requestedPart
    ) {
      showYardReplyBanner(repliedThread, reply, isSimulated);
    }
    const activePartId = activeChatPart?.id;
    if (activePartId && activeRequestThreadKey === threadKey) {
      setYardChatStatuses((current) => ({
        ...current,
        [activePartId]: isSimulated ? "bot" : "live_agent",
      }));
    }
  }

  async function sendRequestThreadMessage(
    threadKey: string,
    text: string,
    listing: AvailablePart,
  ) {
    const message = text.trim();
    const thread = yardRequestThreadsRef.current[threadKey];
    if (!message || !thread) return;
    const updatedThread = appendRequestThreadMessage(thread, "driver", message);
    const saved = await saveRequestThread(updatedThread);
    if (!saved) return;
    if (!smsWebhookConfigured) return;

    const inquiry: YardSmsInquiry = {
      vin: thread.vin,
      partName: thread.partName,
      yardId: thread.yardId,
      priceCad: listing.priceCad,
      distanceKm: listing.distanceKm,
      message,
    };
    lastSmsInquiries.current[listing.id] = inquiry;
    setYardChatStatuses((current) => ({
      ...current,
      [listing.id]: "connecting_sms",
    }));
    const result = await sendYardSmsInquiry(inquiry);
    if (result.status === "live_agent") {
      await receiveRequestThreadReply(threadKey, result.reply, false);
    } else if (result.status === "no_reply") {
      setYardChatStatuses((current) => ({
        ...current,
        [listing.id]: "no_reply",
      }));
    }
  }

  async function autoRequestYard(yard: SalvageYard) {
    if (!quoteVin || !requestedPart) return;
    const storageKey = buildYardRequestStorageKey(
      quoteVin,
      requestedPart,
      yard.id,
    );
    if (
      submittingThreadKeys.current.has(storageKey) ||
      yardRequestThreadsRef.current[storageKey]
    ) {
      return;
    }
    submittingThreadKeys.current.add(storageKey);
    setRequestingThreadKeys((current) => ({ ...current, [storageKey]: true }));
    setRequestErrors((current) => {
      const next = { ...current };
      delete next[storageKey];
      return next;
    });
    const yearValue = decodedVehicle?.year ?? year;
    const makeValue = decodedVehicle?.make ?? make;
    const modelValue = decodedVehicle?.model ?? model;
    const vehicleName = `${makeValue} ${modelValue} ${yearValue}`.trim();
    const outboundText = `Hello, I am looking for a ${requestedPart} for my ${makeValue} ${modelValue} ${yearValue}.`;
    const thread: YardRequestThread = {
      storageKey,
      vin: quoteVin,
      yardId: yard.id,
      yardName: yard.name,
      partName: requestedPart,
      vehicleName,
      status: "awaiting_reply",
      deliveryMode: smsWebhookConfigured ? "sms_webhook" : "local_demo",
      messages: [
        {
          id: messageId.current++,
          sender: "driver",
          text: outboundText,
        },
      ],
      updatedAt: new Date().toISOString(),
    };
    const saved = await saveRequestThread(thread);
    submittingThreadKeys.current.delete(storageKey);
    setRequestingThreadKeys((current) => ({
      ...current,
      [storageKey]: false,
    }));
    if (!saved && smsWebhookConfigured) return;

    if (!smsWebhookConfigured) {
      const simulatedReply = getSimulatedYardReply(requestedPart, yard.id);
      const delayMs = 3500 + (yard.id.length * requestedPart.length) % 1501;
      const timer = setTimeout(() => {
        replyTimers.current.delete(timer);
        void receiveRequestThreadReply(
          storageKey,
          simulatedReply.text,
          true,
          simulatedReply.priceCad,
        );
      }, delayMs);
      replyTimers.current.add(timer);
      return;
    }

    const inquiry: YardSmsInquiry = {
      vin: quoteVin,
      partName: requestedPart,
      yardId: yard.id,
      priceCad: 0,
      distanceKm: yard.distanceKm,
      message: outboundText,
    };
    const matchingPart = findMatchingAvailablePart(requestedPart);
    const listing: AvailablePart = {
      id: `${yard.id}-${matchingPart?.id ?? "part-inquiry"}`,
      yardId: yard.id,
      name: requestedPart,
      yard: yard.name,
      demoPhone: yard.phoneNumber ?? "",
      distanceKm: yard.distanceKm,
      priceCad: 0,
      condition: "Not specified",
      status: "On Hold",
    };
    lastSmsInquiries.current[listing.id] = inquiry;
    setYardChatStatuses((current) => ({
      ...current,
      [listing.id]: "connecting_sms",
    }));
    const result = await sendYardSmsInquiry(inquiry);
    if (result.status === "live_agent") {
      await receiveRequestThreadReply(storageKey, result.reply, false);
    } else if (result.status === "no_reply") {
      setYardChatStatuses((current) => ({
        ...current,
        [listing.id]: "no_reply",
      }));
    }
  }

  async function postYardInquiry(listing: AvailablePart, inquiry: YardSmsInquiry) {
    const requestVersion = (smsRequestVersions.current[listing.id] ?? 0) + 1;
    smsRequestVersions.current[listing.id] = requestVersion;
    const result = await sendYardSmsInquiry(inquiry);
    if (smsRequestVersions.current[listing.id] !== requestVersion) return;
    if (result.status === "unconfigured") return;
    if (result.status === "live_agent") {
      if (liveReplyReady.current[listing.id]) {
        receiveYardAgentReply(listing.id, result.reply);
      } else {
        pendingAgentReplies.current[listing.id] = result.reply;
      }
      return;
    }
    setYardChatStatuses((current) => ({
      ...current,
      [listing.id]: result.status,
    }));
  }

  function retryYardSms(listing: AvailablePart) {
    if (!smsWebhookConfigured) return;
    const inquiry = lastSmsInquiries.current[listing.id];
    if (!inquiry) return;
    setYardChatStatuses((current) => ({
      ...current,
      [listing.id]: "connecting_sms",
    }));
    void postYardInquiry(listing, inquiry);
  }

  function getRequestKeyForYard(yard: SalvageYard) {
    return buildYardRequestStorageKey(quoteVin, requestedPart, yard.id);
  }

  function openYardChat(yard: SalvageYard) {
    const matchingPart = findMatchingAvailablePart(requestedPart);
    const threadKey = getRequestKeyForYard(yard);
    setActiveRequestThreadKey(
      yardRequestThreadsRef.current[threadKey] ? threadKey : null,
    );
    setActiveChatPart({
      id: `${yard.id}-${matchingPart?.id ?? "part-inquiry"}`,
      yardId: yard.id,
      name: (matchingPart?.name ?? requestedPart) || "Part inquiry",
      yard: yard.name,
      demoPhone:
        salvageYardSearch?.source === "google_places"
          ? yard.phoneNumber ?? ""
          : "",
      distanceKm: yard.distanceKm,
      priceCad: matchingPart?.priceCad ?? 0,
      condition: matchingPart?.condition ?? "Not specified",
      status: matchingPart?.status ?? "On Hold",
    });
  }

  function openRequestThread(thread: YardRequestThread) {
    const yard = salvageYardSearch?.yards.find(
      (candidate) => candidate.id === thread.yardId,
    );
    if (!yard) return;
    openYardChat(yard);
    setActiveRequestThreadKey(thread.storageKey);
  }

  function openQuoteEntry(
    yard: SalvageYard,
    source: "yard_reported" | "simulated_demo" = "yard_reported",
    prefilledPriceCad?: number,
  ) {
    if (yard.sourceCategory !== "used" && yard.sourceCategory !== "new") return;
    const existingQuote = loggedYardQuotes[yard.id];
    setQuotePriceInput(
      prefilledPriceCad !== undefined
        ? prefilledPriceCad.toFixed(2)
        : existingQuote
          ? (existingQuote.priceCents / 100).toFixed(2)
          : "",
    );
    setQuoteEntrySource(source);
    setQuoteEntryError("");
    setQuoteEntryYard(yard);
  }

  async function saveYardQuote() {
    if (!quoteEntryYard || !quoteStorageKey || !quoteVin || !requestedPart) return;
    const priceCents = parseYardQuotePriceCents(quotePriceInput);
    if (priceCents === null) {
      setQuoteEntryError(
        "Enter a valid positive CAD amount, such as 180 or 180.00.",
      );
      return;
    }
    const existingQuote = loggedYardQuotes[quoteEntryYard.id];
    if (
      quoteEntrySource === "simulated_demo" &&
      existingQuote &&
      existingQuote.source !== "simulated_demo"
    ) {
      setQuoteEntryError(
        "A yard-reported quote is already saved for this yard. The demo price was not saved over it.",
      );
      return;
    }
    if (
      quoteEntryYard.sourceCategory !== "used" &&
      quoteEntryYard.sourceCategory !== "new"
    ) {
      setQuoteEntryError("This listing cannot be used for a verified yard quote.");
      return;
    }

    const quote: LoggedYardQuote = {
      yardId: quoteEntryYard.id,
      yardName: quoteEntryYard.name,
      sourceCategory: quoteEntryYard.sourceCategory,
      distanceKm: quoteEntryYard.distanceKm,
      distanceSource: quoteEntryYard.distanceSource,
      priceCents,
      vin: quoteVin,
      partName: requestedPart,
      updatedAt: new Date().toISOString(),
      source: quoteEntrySource,
    };
    const updatedQuotes = { ...loggedYardQuotes, [quote.yardId]: quote };
    setLoggedYardQuotes({ ...updatedQuotes });
    setIsSavingYardQuote(true);
    setQuoteEntryError("");
    try {
      await AsyncStorage.setItem(
        quoteStorageKey,
        JSON.stringify(Object.values(updatedQuotes)),
      );
      setQuoteStorageError("");
      setQuoteEntryYard(null);
    } catch {
      setQuoteEntryError(
        "Quote added for this session, but device storage failed. It may not be available after closing the app.",
      );
      setQuoteStorageError("A quote is available for this session only; device storage failed.");
    } finally {
      setIsSavingYardQuote(false);
    }
  }

  async function callYard(yardName: string, rawPhoneNumber?: string) {
    const phoneNumber = rawPhoneNumber
      ? normalizePhoneNumber(rawPhoneNumber)
      : "";
    if (!phoneNumber) {
      Alert.alert(
        "No phone number listed",
        `Google Places did not provide a phone number for ${yardName}.`,
      );
      return;
    }
    try {
      await Linking.openURL(`tel:${phoneNumber}`);
    } catch {
      Alert.alert(
        "Unable to open the phone app",
        `We couldn't open a call to ${yardName}.`,
      );
    }
  }

  function sendYardMessage(listing: AvailablePart, text: string) {
    const message = text.trim();
    if (!message) return;

    appendYardMessage(listing.id, "driver", message);
    const inquiry: YardSmsInquiry = {
      vin: decodedVehicle?.vin ?? vin,
      partName: listing.name,
      yardId: listing.yardId,
      priceCad: listing.priceCad,
      distanceKm: listing.distanceKm,
      message,
    };
    lastSmsInquiries.current[listing.id] = inquiry;
    const sendCount = (driverSendCounts.current[listing.id] ?? 0) + 1;
    driverSendCounts.current[listing.id] = sendCount;

    if (sendCount === 1) {
      const timer = setTimeout(() => {
        replyTimers.current.delete(timer);
        appendYardMessage(
          listing.id,
          "yard",
          FIRST_YARD_REPLY,
          smsWebhookConfigured ? "bot-ack" : undefined,
        );
        appendYardMessage(
          listing.id,
          "yard",
          `We are currently reaching a live agent at ${listing.yard}`,
          "connection",
        );
        appendYardMessage(listing.id, "yard", "...", "typing");
        liveReplyReady.current[listing.id] = true;
        setYardChatStatuses((current) => ({
          ...current,
          [listing.id]:
            current[listing.id] === "no_reply" ? "no_reply" : "connecting_sms",
        }));
        const pendingReply = pendingAgentReplies.current[listing.id];
        if (pendingReply) {
          delete pendingAgentReplies.current[listing.id];
          receiveYardAgentReply(listing.id, pendingReply);
        }
      }, 1000);
      replyTimers.current.add(timer);
      if (smsWebhookConfigured) {
        setYardChatStatuses((current) => ({
          ...current,
          [listing.id]: "connecting_sms",
        }));
        void postYardInquiry(listing, inquiry);
      }
    } else if (smsWebhookConfigured) {
      setYardChatStatuses((current) => ({
        ...current,
        [listing.id]:
          current[listing.id] === "live_agent" ? "live_agent" : "connecting_sms",
      }));
      void postYardInquiry(listing, inquiry);
    }
  }

  function handleVinChange(value: string) {
    const nextVin = value.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    vinRef.current = nextVin;
    decodeRequestId.current += 1;
    decodeController.current?.abort();
    decodeController.current = null;
    setVin(nextVin);
    setDecodedVehicle(null);
    yardSearchRequestId.current += 1;
    setSalvageYardSearch(null);
    setIsSearchingSalvageYards(false);
    setSelectedYardRadiusKm(null);
    setIsDecodingVin(false);
    setVinDecodeError("");
    setYear("");
    setMake("");
    setModel("");
  }

  async function loadNearbySalvageYards(radiusKm: number) {
    const requestId = ++yardSearchRequestId.current;
    setSalvageYardSearch(null);
    setIsSearchingSalvageYards(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (yardSearchRequestId.current !== requestId) return;
      if (permission.status !== "granted") {
        setSalvageYardSearch(
          getKelownaFallbackYards(
            "Location permission was denied; showing Kelowna example yards.",
          ),
        );
        return;
      }

      const position = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      if (yardSearchRequestId.current !== requestId) return;
      const result = await searchSalvageYards({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      }, radiusKm, {
        make: decodedVehicle?.make ?? make,
        model: decodedVehicle?.model ?? model,
        partName: requestedPart,
      });
      if (yardSearchRequestId.current === requestId) {
        setSalvageYardSearch(result);
      }
    } catch {
      if (yardSearchRequestId.current === requestId) {
        setSalvageYardSearch(
          getKelownaFallbackYards(
            "Location or Google Places search failed; showing Kelowna example yards.",
          ),
        );
      }
    } finally {
      if (yardSearchRequestId.current === requestId) {
        setIsSearchingSalvageYards(false);
      }
    }
  }

  function selectYardRadius(radiusKm: number) {
    setSelectedYardRadiusKm(radiusKm);
    void loadNearbySalvageYards(radiusKm);
  }

  async function decodeVin() {
    const requestVin = vin.trim().toUpperCase();
    if (!isValidVinFormat(requestVin)) {
      setDecodedVehicle(null);
      setVinDecodeError(
        "Please enter a valid 17-character VIN. VINs do not use the letters I, O, or Q.",
      );
      return;
    }

    const requestId = ++decodeRequestId.current;
    const controller = new AbortController();
    decodeController.current = controller;
    setDecodedVehicle(null);
    setVinDecodeError("");
    setIsDecodingVin(true);

    try {
      const response = await fetch(
        `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(requestVin)}?format=json`,
        { signal: controller.signal },
      );
      if (!response.ok) {
        throw new Error("The vehicle lookup service is unavailable right now.");
      }

      const payload: unknown = await response.json();
      if (
        !payload ||
        typeof payload !== "object" ||
        !("Results" in payload) ||
        !Array.isArray(payload.Results)
      ) {
        throw new Error("The vehicle lookup returned an unexpected response.");
      }
      const firstResult: unknown = payload.Results[0];
      if (!firstResult || typeof firstResult !== "object") {
        throw new Error("The vehicle lookup did not return vehicle details.");
      }

      const vehicle = decodeVehicleResult(
        requestVin,
        firstResult as Record<string, unknown>,
      );
      if (decodeRequestId.current !== requestId || vinRef.current !== requestVin) return;

      setDecodedVehicle(vehicle);
      setYear(vehicle.year);
      setMake(vehicle.make);
      setModel(vehicle.model);
    } catch (error) {
      if (decodeRequestId.current !== requestId || vinRef.current !== requestVin) return;
      if (error instanceof Error && error.name === "AbortError") return;
      if (error instanceof SyntaxError) {
        setVinDecodeError("The vehicle lookup returned unreadable data. Please try again.");
      } else if (
        error instanceof Error &&
        error.message === "The vehicle lookup service is unavailable right now."
      ) {
        setVinDecodeError(error.message);
      } else if (
        error instanceof Error &&
        (error.message === "The VIN lookup could not decode this vehicle." ||
          error.message === "We couldn't find enough vehicle details for that VIN." ||
          error.message === "The vehicle lookup returned an unexpected response." ||
          error.message === "The vehicle lookup did not return vehicle details.")
      ) {
        setVinDecodeError(error.message);
      } else {
        setVinDecodeError(
          "We couldn't reach the vehicle lookup service. Check your connection and try again.",
        );
      }
    } finally {
      if (decodeRequestId.current === requestId) {
        decodeController.current = null;
        setIsDecodingVin(false);
      }
    }
  }

  function resetRequest() {
    setStep(1);
    setSelectedPartListing(null);
    setActiveChatPart(null);
    handleVinChange("");
    setYear("");
    setMake("");
    setModel("");
    setPart("");
    setOtherPart("");
    setDetails("");
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" />
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.page}>
            <AppHeader firstName={firstName} />
            {subscriptionAccess === "preview" ? (
              <View style={styles.previewAccessNote}>
                <Text style={styles.previewAccessText}>
                  Development preview only — no purchase or paid entitlement is active.
                </Text>
              </View>
            ) : null}

            {step < 4 ? (
              <>
                <Progress step={step === 1 ? 1 : step === 2 ? 2 : 3} />
                {step === 1 ? (
                  <View style={styles.card}>
                    <View style={styles.cardEyebrowRow}>
                      <Text style={styles.eyebrow}>START WITH YOUR VEHICLE</Text>
                      <Text style={styles.stepCount}>01 / 02</Text>
                    </View>
                    <Text style={styles.cardTitle}>
                      Let’s make sure we have the right car for you
                    </Text>
                    <Text style={styles.cardIntro}>
                      Enter your VIN, then confirm the vehicle details. We’ll only use them for
                      this sample request.
                    </Text>

                    <Field
                      autoCapitalize="characters"
                      helper={
                        vin.length === 0
                          ? "17 characters. Find it on your dashboard or insurance card."
                          : vin.length === 17 && !vinIsValid
                            ? "That VIN format isn't valid. Check the 17 characters; VINs don't use I, O, or Q."
                            : `${17 - vin.length} more characters needed.`
                      }
                      label="Vehicle identification number (VIN)"
                      maxLength={17}
                      onChangeText={handleVinChange}
                      placeholder="e.g. 1HGCM82633A123456"
                      value={vin}
                    />
                    <View style={styles.vinMeterRow}>
                      <View style={styles.vinMeter}>
                        <View
                          style={[
                            styles.vinMeterFill,
                            { width: `${Math.min((vin.length / 17) * 100, 100)}%` },
                            vinIsValid && styles.vinMeterValid,
                          ]}
                        />
                      </View>
                      <Text style={styles.vinCount}>{vin.length}/17</Text>
                    </View>

                    <Pressable
                      accessibilityRole="button"
                      disabled={vin.length !== 17 || isDecodingVin}
                      onPress={() => void decodeVin()}
                      style={({ pressed }) => [
                        styles.primaryButton,
                        (vin.length !== 17 || isDecodingVin) && styles.buttonDisabled,
                        pressed && vin.length === 17 && !isDecodingVin && styles.buttonPressed,
                      ]}
                    >
                      {isDecodingVin ? (
                        <ActivityIndicator color={colors.paper} size="small" />
                      ) : (
                        <Text
                          style={[
                            styles.primaryButtonText,
                            vin.length !== 17 && styles.buttonDisabledText,
                          ]}
                        >
                          Look up this VIN
                        </Text>
                      )}
                    </Pressable>

                    {vinDecodeError ? (
                      <View style={styles.vinErrorBox}>
                        <Text style={styles.vinErrorText}>{vinDecodeError}</Text>
                      </View>
                    ) : null}

                    {decodedVehicle ? <VehicleDetailsCard vehicle={decodedVehicle} /> : null}

                    <PrimaryButton
                      disabled={!vehicleIsComplete}
                      onPress={() => setStep(2)}
                      title="Confirm car and continue"
                    />
                    <Text style={styles.cardFootnote}>
                      Vehicle details come from NHTSA. This does not check vehicle history or ownership.
                    </Text>
                  </View>
                ) : step === 2 ? (
                  <View style={styles.card}>
                    <View style={styles.cardEyebrowRow}>
                      <Text style={styles.eyebrow}>TELL US WHAT YOU NEED</Text>
                      <Text style={styles.stepCount}>02 / 02</Text>
                    </View>
                    <Text style={styles.cardTitle}>What part was damaged?</Text>
                    <Text style={styles.cardIntro}>
                      Choose the closest match. Every request is for an OEM replacement part.
                    </Text>

                    <Text style={styles.sectionLabel}>Part needed</Text>
                    <View style={styles.partGrid}>
                      {parts.map((item) => {
                        const selected = part === item;
                        return (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                            key={item}
                            onPress={() => setPart(item)}
                            style={[styles.partOption, selected && styles.partOptionSelected]}
                          >
                            <View
                              style={[
                                styles.partDot,
                                selected && styles.partDotSelected,
                              ]}
                            >
                              {selected ? <View style={styles.partDotInner} /> : null}
                            </View>
                            <Text
                              style={[
                                styles.partOptionText,
                                selected && styles.partOptionTextSelected,
                              ]}
                            >
                              {item}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    {part === "Other" ? (
                      <Field
                        label="Which part do you need?"
                        onChangeText={setOtherPart}
                        placeholder="e.g. side mirror"
                        value={otherPart}
                      />
                    ) : null}

                    <View style={styles.field}>
                      <Text style={styles.fieldLabel}>Anything else the yard should know?</Text>
                      <TextInput
                        accessibilityLabel="Additional damage details"
                        multiline
                        onChangeText={setDetails}
                        onFocus={() => setDetailsFocused(true)}
                        onBlur={() => setDetailsFocused(false)}
                        placeholder="For example: passenger side, silver, damage near the wheel"
                        placeholderTextColor={colors.muted}
                        style={[
                          styles.input,
                          styles.textArea,
                          detailsFocused && styles.inputFocused,
                        ]}
                        textAlignVertical="top"
                        value={details}
                      />
                      <Text style={styles.fieldHelper}>Optional — add color, side, or damage notes.</Text>
                    </View>

                    <InfoNote>
                      Next you’ll review nearby yards. Messages are never sent until you confirm
                      them on the yard screen.
                    </InfoNote>

                    <PrimaryButton
                      disabled={!partIsComplete}
                      onPress={() => {
                        setSelectedPartListing(findMatchingAvailablePart(requestedPart));
                        setStep(3);
                      }}
                      title="Find nearby salvage yards"
                    />
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setStep(1)}
                      style={styles.backButton}
                    >
                      <Text style={styles.backButtonText}>‹  Back to vehicle details</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={styles.card}>
                    <View style={styles.cardEyebrowRow}>
                      <Text style={styles.eyebrow}>STEP 03 · LOCAL SEARCH</Text>
                      <Text style={styles.stepCount}>03 / 04</Text>
                    </View>
                    <Text style={styles.cardIntro}>
                      Choose a search radius to find nearby businesses before requesting the part.
                    </Text>
                    <View style={styles.vehiclePartPill}>
                      <Text style={styles.vehiclePartPillText}>
                        {decodedVehicle?.year ?? year} {decodedVehicle?.make ?? make}{" "}
                        {decodedVehicle?.model ?? model} • {requestedPart || "Part needed"}
                      </Text>
                    </View>
                    <SalvageYardsSection
                      isLoading={isSearchingSalvageYards}
                      onMessageYard={openYardChat}
                      onCallYard={(yard) =>
                        void callYard(yard.name, yard.phoneNumber)
                      }
                      onAutoRequest={(yard) => void autoRequestYard(yard)}
                      onOpenRequest={openRequestThread}
                      requestThreads={yardRequestThreads}
                      requestingThreadKeys={requestingThreadKeys}
                      requestErrors={requestErrors}
                      getRequestThreadKey={getRequestKeyForYard}
                      onSelectRadiusKm={selectYardRadius}
                      result={salvageYardSearch}
                      selectedRadiusKm={selectedYardRadiusKm}
                    />
                    <PrimaryButton
                      onPress={() => {
                        setSelectedPartListing(findMatchingAvailablePart(requestedPart));
                        setStep(4);
                      }}
                      title="Continue to sample quotes"
                    />
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setStep(2)}
                      style={styles.backButton}
                    >
                      <Text style={styles.backButtonText}>‹  Back to part details</Text>
                    </Pressable>
                  </View>
                )}
              </>
            ) : (
              <View style={styles.results}>
                <View style={styles.resultHeader}>
                  <View style={styles.successMark}>
                    <Text style={styles.successCheck}>✓</Text>
                  </View>
                  <Text style={styles.resultEyebrow}>DEMO REQUEST COMPLETE</Text>
                  <Text style={styles.resultTitle}>Here’s how offers could compare.</Text>
                  <Text style={styles.resultSubtitle}>
                    These are example quotes only; they are not replies to your yard messages.
                  </Text>
                </View>

                <View style={styles.summaryCard}>
                  <View style={styles.summaryTop}>
                    <Text style={styles.eyebrow}>YOUR SAMPLE REQUEST</Text>
                    <Text style={styles.summaryRadius}>
                      {selectedYardRadiusKm === null
                        ? "RADIUS NOT SELECTED"
                        : `WITHIN ${selectedYardRadiusKm} KM`}
                    </Text>
                  </View>
                  <Text style={styles.summaryVehicle}>
                    {year} {make.trim()} {model.trim()}
                  </Text>
                  <Text style={styles.summaryVin}>VIN {vin}</Text>
                  <View style={styles.summaryDivider} />
                  <Text style={styles.summaryPart}>
                    {selectedPartListing?.name ?? requestedPart} · OEM replacement
                  </Text>
                  {details.trim().length > 0 ? (
                    <Text style={styles.summaryDetails}>{details.trim()}</Text>
                  ) : null}
                </View>

                <View style={styles.quoteHeadingRow}>
                  <View>
                    <Text style={styles.quoteHeading}>
                      Log Quote / Price Comparison
                    </Text>
                    <Text style={styles.quoteSubheading}>
                      Your reported prices · CAD · lowest first
                    </Text>
                  </View>
                </View>
                <InfoNote>
                  Add prices you receive directly from a yard. Only your entered prices are
                  compared; sample prices below are not included.
                </InfoNote>
                {salvageYardSearch?.source === "google_places" ? (
                  currentYardQuotes.map(({ yard, quote }) => {
                    const isLowestQuote =
                      quote !== undefined &&
                      quote.priceCents === lowestLoggedQuoteCents;
                    return (
                      <View key={yard.id} style={styles.quoteLogYardCard}>
                        <View style={styles.quoteLogYardInfo}>
                          <Text style={styles.quoteYard}>{yard.name}</Text>
                          <Text style={styles.quoteDistance}>
                            {yard.distanceKm.toFixed(1)} km away
                            {yard.distanceSource === "straight_line"
                              ? " · approximate"
                              : " · driving"}
                          </Text>
                          <Text style={styles.quoteRetailCategory}>
                            {yard.sourceCategory === "used"
                              ? "Used parts"
                              : "New / Retail"}
                          </Text>
                          {quote ? (
                            <>
                              {quote.source === "simulated_demo" ? (
                                <Text style={styles.quoteDemoLabel}>
                                  DEMO PRICE · NOT YARD-CONFIRMED
                                </Text>
                              ) : null}
                              <Text style={styles.loggedQuotePrice}>
                                {(quote.priceCents / 100).toLocaleString("en-CA", {
                                  style: "currency",
                                  currency: "CAD",
                                })}
                              </Text>
                              {isLowestQuote ? (
                                <Text style={styles.cheapestQuoteBadge}>
                                  Cheapest OEM Quote
                                  {lowestLoggedQuoteCount > 1 ? " · tied" : ""}
                                </Text>
                              ) : null}
                            </>
                          ) : null}
                        </View>
                        <Pressable
                          accessibilityRole="button"
                          disabled={isLoadingYardQuotes}
                          onPress={() => openQuoteEntry(yard)}
                          style={({ pressed }) => [
                            styles.addQuoteButton,
                            pressed && styles.buttonPressed,
                            isLoadingYardQuotes && styles.buttonDisabled,
                          ]}
                        >
                          <Text style={styles.addQuoteButtonText}>
                            {quote
                              ? quote.source === "simulated_demo"
                                ? "Update demo price"
                                : "Update quote"
                              : "Add quote"}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })
                ) : (
                  <View style={styles.noPartsCard}>
                    <Text style={styles.noPartsText}>
                      Real nearby yard results are unavailable, so sample listings can’t be
                      used for an actual quote.
                    </Text>
                  </View>
                )}
                {quoteStorageError ? (
                  <Text style={styles.quoteStorageError}>{quoteStorageError}</Text>
                ) : null}
                {isLoadingYardQuotes ? (
                  <View style={styles.quoteLoadingRow}>
                    <ActivityIndicator color={colors.green} size="small" />
                    <Text style={styles.quoteStorageError}>Loading saved quotes…</Text>
                  </View>
                ) : currentYardQuotes.length === 0 &&
                  salvageYardSearch?.source === "google_places" ? (
                  <View style={styles.noPartsCard}>
                    <Text style={styles.noPartsText}>
                      No actual quotes entered yet. Add a yard’s reported price to compare.
                    </Text>
                  </View>
                ) : null}

                <View style={styles.quoteHeadingRow}>
                  <View>
                    <Text style={styles.quoteHeading}>Sample quote preview</Text>
                    <Text style={styles.quoteSubheading}>Illustrative prices, not live offers</Text>
                  </View>
                  <View style={styles.demoTag}>
                    <Text style={styles.demoTagText}>DEMO</Text>
                  </View>
                </View>

                {selectedPartListing && selectedPartStatusStyles ? (
                  <View style={styles.quoteCard}>
                    <View style={styles.quoteTop}>
                      <View style={styles.quoteYardRow}>
                        <View style={styles.yardMark}>
                          <Text style={styles.yardMarkText}>Y</Text>
                        </View>
                        <View>
                          <Text style={styles.quoteYard}>{selectedPartListing.yard}</Text>
                          <Text style={styles.quoteDistance}>
                            {selectedPartListing.distanceKm.toFixed(1)} km away · sample distance
                          </Text>
                        </View>
                      </View>
                      <View
                        style={[
                          styles.partStatusBadge,
                          selectedPartStatusStyles.badge,
                        ]}
                      >
                        <Text
                          style={[
                            styles.partStatusText,
                            selectedPartStatusStyles.text,
                          ]}
                        >
                          {selectedPartListing.status}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.quoteBottom}>
                      <Text style={styles.quotePrice}>
                        {selectedPartListing.priceCad.toLocaleString("en-CA", {
                          style: "currency",
                          currency: "CAD",
                        })}
                      </Text>
                      <View style={styles.quoteMeta}>
                        <Text style={styles.quoteCondition}>
                          {selectedPartListing.condition}
                        </Text>
                        <Text style={styles.quoteStock}>Sample listing</Text>
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.noPartsCard}>
                    <Text style={styles.noPartsText}>
                      No matching sample yard listing is available for this part yet.
                    </Text>
                  </View>
                )}

                <InfoNote>
                  Sample listings, pricing, availability, and call numbers are for preview only.
                  Yard messages use a configured SMS webhook; otherwise, replies are simulated.
                  Live VIN decoding and inventory are not connected.
                </InfoNote>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setStep(3)}
                  style={styles.backButton}
                >
                  <Text style={styles.backButtonText}>‹  Back to nearby yards</Text>
                </Pressable>
                <PrimaryButton onPress={resetRequest} title="Start another request" />
              </View>
            )}

            <Text style={styles.footer}>PARTSCOUT  ·  A clearer path to the part you need</Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      {replyBanner ? (
        <Animated.View
          style={[
            styles.replyBanner,
            { transform: [{ translateX: bannerTranslateX }] },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              const thread = yardRequestThreads[replyBanner.threadKey];
              setReplyBanner(null);
              if (thread) openRequestThread(thread);
            }}
            style={styles.replyBannerButton}
          >
            <View style={styles.replyBannerCopy}>
              <Text style={styles.replyBannerEyebrow}>
                {replyBanner.isSimulated
                  ? "SIMULATED DEMO REPLY"
                  : "NEW YARD REPLY"}
              </Text>
              <Text style={styles.replyBannerYard}>{replyBanner.yardName}</Text>
              <Text numberOfLines={2} style={styles.replyBannerPreview}>
                {replyBanner.preview}
              </Text>
            </View>
            <Text style={styles.replyBannerArrow}>›</Text>
          </Pressable>
        </Animated.View>
      ) : null}
      <Modal
        animationType="slide"
        onRequestClose={() => {
          setActiveChatPart(null);
          setActiveRequestThreadKey(null);
        }}
        visible={activeChatPart !== null}
      >
        {activeChatPart ? (
          <YardChatScreen
            messages={
              activeRequestThreadKey
                ? yardRequestThreads[activeRequestThreadKey]?.messages ?? []
                : yardMessages[activeChatPart.id] ?? []
            }
            initialMessage={
              activeRequestThreadKey
                ? ""
                : buildYardRequestMessage(
                    decodedVehicle?.year ?? year,
                    decodedVehicle?.make ?? make,
                    decodedVehicle?.model ?? model,
                    decodedVehicle?.vin ?? vin,
                    activeChatPart.name,
                    details,
                  )
            }
            onClose={() => {
              setActiveChatPart(null);
              setActiveRequestThreadKey(null);
            }}
            onCall={() =>
              void callYard(activeChatPart.yard, activeChatPart.demoPhone)
            }
            onRetry={() => retryYardSms(activeChatPart)}
            onSend={(message) => {
              if (activeRequestThreadKey) {
                void sendRequestThreadMessage(
                  activeRequestThreadKey,
                  message,
                  activeChatPart,
                );
              } else {
                sendYardMessage(activeChatPart, message);
              }
            }}
            isRequestThread={activeRequestThreadKey !== null}
            demoPriceCad={
              activeRequestThreadKey
                ? yardRequestThreads[activeRequestThreadKey]?.demoPriceCad
                : undefined
            }
            onLogDemoPrice={() => {
              const thread = activeRequestThreadKey
                ? yardRequestThreads[activeRequestThreadKey]
                : undefined;
              const yard = thread
                ? salvageYardSearch?.yards.find(
                    (candidate) => candidate.id === thread.yardId,
                  )
                : undefined;
              if (!thread || !yard || thread.demoPriceCad === undefined) return;
              setActiveChatPart(null);
              setActiveRequestThreadKey(null);
              openQuoteEntry(yard, "simulated_demo", thread.demoPriceCad);
            }}
            part={activeChatPart}
            smsEnabled={smsEnabled}
            smsWebhookConfigured={smsWebhookConfigured}
            status={
              yardChatStatuses[activeChatPart.id] ??
              (activeRequestThreadKey &&
              yardRequestThreads[activeRequestThreadKey]?.status === "awaiting_reply" &&
              smsWebhookConfigured
                ? "connecting_sms"
                : "bot")
            }
          />
        ) : null}
      </Modal>
      <Modal
        animationType="slide"
        onRequestClose={() => setQuoteEntryYard(null)}
        visible={quoteEntryYard !== null}
      >
        <SafeAreaView style={styles.quoteModalSafeArea}>
          <View style={styles.quoteModalHeader}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setQuoteEntryYard(null)}
              style={styles.quoteModalBackButton}
            >
              <Text style={styles.quoteModalBackText}>‹  Back</Text>
            </Pressable>
            <Text style={styles.quoteModalTitle}>
              {quoteEntryYard
                ? loggedYardQuotes[quoteEntryYard.id]
                  ? "Update yard quote"
                  : "Log a yard quote"
                : "Log a yard quote"}
            </Text>
            <Text style={styles.quoteModalSubtitle}>
              {quoteEntrySource === "simulated_demo"
                ? "This is an illustrative demo price, not a yard quote. Confirm to add it to the comparison as demo data."
                : "Enter the price the yard gave you."}
            </Text>
          </View>
          {quoteEntryYard ? (
            <View style={styles.quoteModalContent}>
              <View style={styles.quoteModalVehicleCard}>
                <Text style={styles.eyebrow}>VEHICLE & PART</Text>
                <Text style={styles.quoteModalVin}>VIN {quoteVin}</Text>
                <Text style={styles.quoteModalVehicle}>
                  {decodedVehicle?.year ?? year} {decodedVehicle?.make ?? make}{" "}
                  {decodedVehicle?.model ?? model}
                </Text>
                <Text style={styles.quoteRetailCategory}>{requestedPart}</Text>
              </View>
              <View style={styles.quoteLogYardCard}>
                <View style={styles.quoteLogYardInfo}>
                  <Text style={styles.quoteYard}>{quoteEntryYard.name}</Text>
                  <Text style={styles.quoteDistance}>
                    {quoteEntryYard.distanceKm.toFixed(1)} km away
                  </Text>
                  <Text style={styles.quoteRetailCategory}>
                    {quoteEntryYard.sourceCategory === "used"
                      ? "Used parts"
                      : "New / Retail"}
                  </Text>
                </View>
              </View>
              <Text style={styles.fieldLabel}>Price quoted (CAD)</Text>
              <TextInput
                accessibilityLabel="Quoted price in Canadian dollars"
                keyboardType="decimal-pad"
                onChangeText={setQuotePriceInput}
                onFocus={() => setQuoteInputFocused(true)}
                onBlur={() => setQuoteInputFocused(false)}
                placeholder="e.g. 180.00"
                placeholderTextColor={colors.muted}
                style={[
                  styles.quotePriceInput,
                  quoteInputFocused && styles.inputFocused,
                ]}
                value={quotePriceInput}
              />
              <Text style={styles.quotePriceHelper}>
                {quoteEntrySource === "simulated_demo"
                  ? "This simulated price is labeled DEMO in the comparison and is not treated as a yard-confirmed lowest quote."
                  : "This is a price you received from the yard, not a live app quote."}
              </Text>
              {quoteEntryError ? (
                <Text style={styles.quoteEntryError}>{quoteEntryError}</Text>
              ) : null}
              <PrimaryButton
                disabled={isSavingYardQuote || !quotePriceInput.trim()}
                onPress={() => void saveYardQuote()}
                title={
                  isSavingYardQuote
                    ? "Saving quote…"
                    : loggedYardQuotes[quoteEntryYard.id]
                      ? quoteEntrySource === "simulated_demo"
                        ? "Update demo price"
                        : "Update quote"
                      : quoteEntrySource === "simulated_demo"
                        ? "Save demo price"
                        : "Save quote"
                }
              />
            </View>
          ) : null}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeArea: { flex: 1, backgroundColor: colors.paper },
  scrollContent: { flexGrow: 1, backgroundColor: colors.paper, paddingBottom: 24 },
  startupScreen: {
    flex: 1,
    backgroundColor: colors.paper,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  startupText: { color: colors.inkSoft, fontSize: 13, fontWeight: "700", marginTop: 14 },
  paywallScroll: { flexGrow: 1, backgroundColor: colors.paper, paddingBottom: 24 },
  paywallPage: { width: "100%", maxWidth: 560, alignSelf: "center" },
  paywallHero: {
    backgroundColor: colors.paper,
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 24,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  paywallHeroTitle: { color: colors.ink, fontSize: 27, lineHeight: 33, fontWeight: "800" },
  paywallHeroText: { color: colors.inkSoft, fontSize: 12, lineHeight: 18, marginTop: 8 },
  paywallCard: {
    backgroundColor: colors.surface,
    marginHorizontal: 14,
    marginTop: 16,
    borderRadius: 18,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.line,
    shadowColor: colors.paper,
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.045,
    shadowRadius: 14,
    elevation: 2,
  },
  paywallTitle: { color: colors.ink, fontSize: 18, fontWeight: "800", marginTop: 8, marginBottom: 10 },
  paywallMatrix: { paddingBottom: 4 },
  paywallMatrixHeader: {
    flexDirection: "row",
    alignItems: "stretch",
    minHeight: 79,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  paywallFeatureColumn: { width: 116, justifyContent: "center", paddingRight: 7 },
  paywallTierColumn: { width: 72, alignItems: "center", justifyContent: "center", paddingHorizontal: 2 },
  paywallColumnLabel: { color: colors.muted, fontSize: 8, fontWeight: "900", letterSpacing: 0.6 },
  paywallTierName: { color: colors.green, fontSize: 8, fontWeight: "900", letterSpacing: 0.5, textAlign: "center" },
  paywallTierPrice: { color: colors.ink, fontSize: 9, fontWeight: "800", marginTop: 5, textAlign: "center" },
  paywallTierCadence: { color: colors.inkSoft, fontSize: 7, textAlign: "center" },
  paywallSavings: { color: colors.green, fontSize: 6, fontWeight: "800", textAlign: "center", marginTop: 3 },
  paywallFeatureRow: {
    flexDirection: "row",
    minHeight: 39,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  paywallFeatureLabel: { color: colors.inkSoft, fontSize: 9, lineHeight: 12, fontWeight: "600" },
  paywallFeatureValue: { color: colors.green, fontSize: 9, lineHeight: 12, fontWeight: "800", textAlign: "center" },
  paywallFeatureUnavailable: { color: colors.muted },
  paywallFeatureNote: { color: colors.inkSoft, fontSize: 9, lineHeight: 14, marginTop: 10 },
  paywallMessage: {
    color: colors.danger,
    backgroundColor: colors.dangerSurface,
    borderRadius: 10,
    padding: 10,
    fontSize: 10,
    lineHeight: 15,
    marginTop: 12,
  },
  paywallPlanButton: {
    minHeight: 45,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 11,
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  paywallFreeButton: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.green,
    marginTop: 14,
  },
  paywallPaidButton: { backgroundColor: colors.green, flex: 1 },
  paywallPlanButtonText: { color: colors.paper, fontSize: 9, lineHeight: 13, fontWeight: "800", textAlign: "center" },
  paywallFreeButtonText: { color: colors.green },
  paywallPaidButtons: { flexDirection: "row", gap: 8, marginTop: 8 },
  paywallPreviewButton: {
    alignItems: "center",
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.greenPale,
    padding: 11,
    marginTop: 12,
  },
  paywallPreviewButtonText: { color: colors.green, fontSize: 10, fontWeight: "800", textAlign: "center" },
  paywallPreviewNote: { color: colors.inkSoft, fontSize: 8, marginTop: 4, textAlign: "center" },
  paywallRestoreButton: { alignItems: "center", paddingVertical: 13, marginTop: 4 },
  paywallRestoreText: { color: colors.inkSoft, fontSize: 10, fontWeight: "800" },
  paywallRuntimeNote: {
    color: colors.inkSoft,
    fontSize: 9,
    lineHeight: 14,
    marginHorizontal: 22,
    marginTop: 12,
    textAlign: "center",
  },
  previewAccessNote: {
    backgroundColor: colors.orangePale,
    borderRadius: 10,
    marginHorizontal: 16,
    marginTop: 12,
    padding: 10,
  },
  previewAccessText: { color: colors.goldSoft, fontSize: 9, lineHeight: 14, fontWeight: "700" },
  page: { width: "100%", maxWidth: 560, alignSelf: "center" },
  hero: {
    backgroundColor: colors.paper,
    paddingHorizontal: 24,
    paddingTop: 18,
    paddingBottom: 25,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  brandRow: { flexDirection: "row", alignItems: "center", marginBottom: 25 },
  brandMark: {
    height: 30,
    width: 30,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.green,
    marginRight: 9,
  },
  brandMarkText: { color: colors.green, fontSize: 17, fontWeight: "900" },
  brandName: { color: colors.ink, fontSize: 13, fontWeight: "900", letterSpacing: 1.7 },
  heroBadge: {
    marginLeft: "auto",
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: colors.surfaceRaised,
  },
  heroBadgeText: { color: colors.inkSoft, fontSize: 8, fontWeight: "800", letterSpacing: 0.9 },
  heroTitle: { color: colors.ink, fontSize: 31, lineHeight: 36, fontWeight: "800", letterSpacing: -0.7 },
  heroSubtitle: { color: colors.inkSoft, fontSize: 14, lineHeight: 21, marginTop: 10, maxWidth: 330 },
  welcomeText: { color: colors.goldSoft, fontSize: 12, fontWeight: "800", marginTop: 12 },
  heroFoot: { flexDirection: "row", alignItems: "center", marginTop: 19 },
  heroFootText: { color: colors.inkSoft, fontSize: 11, fontWeight: "600" },
  onboardingScroll: { flexGrow: 1, backgroundColor: colors.paper, paddingBottom: 24 },
  onboardingPage: { width: "100%", maxWidth: 560, alignSelf: "center" },
  onboardingHero: {
    backgroundColor: colors.paper,
    paddingHorizontal: 24,
    paddingTop: 22,
    paddingBottom: 26,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  onboardingStepCount: {
    marginLeft: "auto",
    color: colors.inkSoft,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  onboardingProgressTrack: {
    height: 4,
    backgroundColor: colors.line,
    borderRadius: 4,
    overflow: "hidden",
    marginTop: 1,
  },
  onboardingProgressFill: { height: "100%", backgroundColor: colors.green, borderRadius: 4 },
  onboardingHeroTitle: {
    color: colors.ink,
    fontSize: 27,
    lineHeight: 34,
    fontWeight: "800",
    marginTop: 24,
  },
  onboardingHeroText: { color: colors.inkSoft, fontSize: 13, lineHeight: 19, marginTop: 6 },
  onboardingCard: {
    backgroundColor: colors.surface,
    marginHorizontal: 16,
    marginTop: 20,
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: colors.line,
    shadowColor: colors.paper,
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.045,
    shadowRadius: 14,
    elevation: 2,
  },
  onboardingChoices: { flexDirection: "row", flexWrap: "wrap", gap: 9, marginBottom: 12 },
  onboardingChoice: {
    width: "48%",
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceRaised,
  },
  onboardingInterestChoice: { width: "100%", flexDirection: "row", alignItems: "center" },
  onboardingChoiceSelected: { borderColor: colors.green, backgroundColor: colors.greenPale },
  onboardingChoiceText: { color: colors.inkSoft, fontSize: 12, lineHeight: 17, fontWeight: "700" },
  onboardingChoiceTextSelected: { color: colors.green, fontWeight: "800" },
  onboardingCheck: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  onboardingCheckSelected: { backgroundColor: colors.green, borderColor: colors.green },
  onboardingCheckMark: { color: colors.paper, fontSize: 12, lineHeight: 14, fontWeight: "900" },
  onboardingError: { color: colors.danger, fontSize: 11, lineHeight: 16, marginBottom: 12 },
  onboardingButtons: { flexDirection: "row", gap: 10, marginTop: 7 },
  onboardingBackButton: {
    flex: 1,
    minHeight: 50,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  onboardingBackDisabled: { backgroundColor: colors.surfaceRaised },
  onboardingBackText: { color: colors.inkSoft, fontSize: 13, fontWeight: "800" },
  onboardingNextButton: {
    flex: 1,
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: colors.green,
  },
  onboardingNextText: { color: colors.paper, fontSize: 13, fontWeight: "800" },
  onboardingNextArrow: { color: colors.paper, fontSize: 23, lineHeight: 25, marginLeft: 5 },
  skipButton: { alignItems: "center", paddingVertical: 15 },
  skipButtonText: { color: colors.inkSoft, fontSize: 11, fontWeight: "700" },
  onboardingPrivacy: {
    color: colors.muted,
    fontSize: 9,
    lineHeight: 14,
    textAlign: "center",
    marginTop: 16,
    marginHorizontal: 24,
  },
  progressWrap: { paddingHorizontal: 24, paddingTop: 20, paddingBottom: 15 },
  progressTrack: { height: 4, backgroundColor: colors.line, borderRadius: 4, overflow: "hidden" },
  progressFill: { width: "33.333%", height: "100%", backgroundColor: colors.green, borderRadius: 4 },
  progressHalf: { width: "66.666%" },
  progressComplete: { width: "100%" },
  progressLabels: { flexDirection: "row", justifyContent: "space-between", marginTop: 9 },
  progressLabel: { color: colors.muted, fontSize: 9, letterSpacing: 1, fontWeight: "800" },
  progressLabelActive: { color: colors.green },
  card: {
    backgroundColor: colors.surface,
    marginHorizontal: 16,
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: colors.line,
    shadowColor: colors.paper,
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.045,
    shadowRadius: 14,
    elevation: 2,
  },
  vehiclePartPill: {
    alignSelf: "flex-start",
    backgroundColor: colors.greenPale,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 18,
    paddingHorizontal: 11,
    paddingVertical: 7,
    marginBottom: 4,
  },
  vehiclePartPillText: { color: colors.green, fontSize: 10, fontWeight: "800" },
  cardEyebrowRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  eyebrow: { color: colors.green, fontSize: 9, fontWeight: "900", letterSpacing: 1.1 },
  stepCount: { color: colors.muted, fontSize: 10, fontWeight: "700" },
  cardTitle: { color: colors.ink, fontSize: 22, lineHeight: 28, fontWeight: "800", marginTop: 12 },
  cardIntro: { color: colors.inkSoft, fontSize: 13, lineHeight: 20, marginTop: 7, marginBottom: 20 },
  field: { marginBottom: 16 },
  fieldLabel: { color: colors.ink, fontSize: 12, fontWeight: "800", marginBottom: 7 },
  input: {
    minHeight: 49,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 11,
    paddingHorizontal: 13,
    color: colors.ink,
    fontSize: 14,
    backgroundColor: colors.surfaceRaised,
  },
  inputFocused: { borderColor: colors.green },
  fieldHelper: { color: colors.inkSoft, fontSize: 10, lineHeight: 15, marginTop: 6 },
  vinMeterRow: { flexDirection: "row", alignItems: "center", marginTop: -6, marginBottom: 21 },
  vinMeter: { height: 4, flex: 1, backgroundColor: colors.line, borderRadius: 4, overflow: "hidden" },
  vinMeterFill: { height: "100%", backgroundColor: colors.orange, borderRadius: 4 },
  vinMeterValid: { backgroundColor: colors.green },
  vinCount: { width: 34, textAlign: "right", fontSize: 9, color: colors.muted, fontWeight: "800" },
  fieldGroup: { borderTopWidth: 1, borderColor: colors.line, paddingTop: 17, marginBottom: 2 },
  vehicleDetailsCard: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 13,
    backgroundColor: colors.surface,
    padding: 14,
    marginTop: 14,
    marginBottom: 14,
  },
  vehicleDetailsHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 9,
  },
  vehicleDetailsIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: colors.greenPale,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 9,
  },
  vehicleDetailsIconText: { color: colors.green, fontSize: 14, fontWeight: "900" },
  vehicleDetailsHeading: { flex: 1 },
  vehicleDetailsVin: { color: colors.inkSoft, fontSize: 9, letterSpacing: 0.6, marginTop: 3 },
  vehicleDetailRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    borderTopWidth: 1,
    borderColor: colors.line,
    paddingVertical: 8,
    gap: 12,
  },
  vehicleDetailLabel: { color: colors.inkSoft, fontSize: 11, fontWeight: "600", width: 78 },
  vehicleDetailValue: {
    color: colors.ink,
    fontSize: 11,
    lineHeight: 16,
    fontWeight: "800",
    flex: 1,
    textAlign: "right",
  },
  vehicleDetailsNote: { color: colors.inkSoft, fontSize: 9, lineHeight: 14, marginTop: 4 },
  vinErrorBox: {
    borderRadius: 10,
    backgroundColor: colors.orangePale,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 11,
  },
  vinErrorText: { color: colors.danger, fontSize: 11, lineHeight: 16 },
  availablePartsSection: { marginTop: 8, marginBottom: 18 },
  nearbyYardsMessage: { color: colors.inkSoft, fontSize: 10, lineHeight: 15, marginBottom: 9 },
  yardCountRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 36,
    marginBottom: 7,
  },
  yardCountText: { color: colors.muted, fontSize: 10, fontWeight: "600", flex: 1 },
  yardFilterRow: { flexDirection: "row", gap: 7, marginBottom: 9 },
  yardFilterPill: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  yardFilterPillSelected: { borderColor: colors.green, backgroundColor: colors.greenPale },
  yardFilterText: { color: colors.inkSoft, fontSize: 9, fontWeight: "700" },
  yardFilterTextSelected: { color: colors.green, fontWeight: "900" },
  showMoreYardsButton: {
    minHeight: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    marginBottom: 8,
  },
  showMoreYardsText: { color: colors.green, fontSize: 10, fontWeight: "800" },
  radiusDropdownButton: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingHorizontal: 10,
    marginLeft: 8,
  },
  radiusDropdownText: { color: colors.green, fontSize: 10, fontWeight: "800" },
  radiusDropdownArrow: { color: colors.inkSoft, fontSize: 14, marginLeft: 8 },
  radiusDropdownOptions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
    padding: 10,
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    marginBottom: 10,
  },
  radiusDropdownOption: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  radiusDropdownOptionSelected: { backgroundColor: colors.greenPale, borderColor: colors.green },
  radiusDropdownOptionText: { color: colors.inkSoft, fontSize: 9, fontWeight: "700" },
  radiusDropdownOptionTextSelected: { color: colors.green, fontWeight: "900" },
  nearbyYardCard: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 12,
    marginBottom: 7,
  },
  nearbyYardTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  nearbyYardName: { color: colors.ink, fontSize: 11, fontWeight: "800", flex: 1, paddingRight: 8 },
  nearbyYardDistance: { color: colors.green, fontSize: 10, fontWeight: "900" },
  nearbyYardAddress: { color: colors.inkSoft, fontSize: 9, lineHeight: 14, marginTop: 4 },
  nearbyYardPhone: { color: colors.inkSoft, fontSize: 9, lineHeight: 14, marginTop: 2 },
  requestSentPanel: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: 1,
    borderColor: colors.line,
    marginTop: 10,
    paddingTop: 10,
  },
  requestSentText: { color: colors.goldSoft, fontSize: 9, fontWeight: "800", flex: 1 },
  openRequestButton: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.green,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  openRequestButtonText: { color: colors.green, fontSize: 9, fontWeight: "800" },
  autoRequestButton: {
    minHeight: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.greenPale,
    borderWidth: 1,
    borderColor: colors.green,
    marginTop: 8,
  },
  autoRequestButtonText: { color: colors.green, fontSize: 10, fontWeight: "900" },
  requestErrorText: { color: colors.danger, fontSize: 9, lineHeight: 14, marginTop: 7 },
  yardCategoryRow: { marginTop: 5 },
  yardCategoryBadge: {
    alignSelf: "flex-start",
    borderRadius: 8,
    backgroundColor: colors.greenPale,
    color: colors.green,
    fontSize: 8,
    fontWeight: "800",
    overflow: "hidden",
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  yardCategoryBadgeNew: {
    backgroundColor: colors.surfaceRaised,
    color: colors.inkSoft,
  },
  nearbyYardDisclaimer: { color: colors.muted, fontSize: 8, lineHeight: 12, marginTop: 3 },
  availablePartsHeading: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    marginBottom: 5,
  },
  availablePartsTitle: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: "800",
    marginTop: 5,
  },
  availablePartsCount: { color: colors.inkSoft, fontSize: 10, fontWeight: "700" },
  availablePartsDisclaimer: {
    color: colors.inkSoft,
    fontSize: 10,
    lineHeight: 15,
    marginBottom: 12,
  },
  partsSearchInput: {
    minHeight: 43,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 11,
    paddingHorizontal: 12,
    color: colors.ink,
    fontSize: 12,
    backgroundColor: colors.surfaceRaised,
    marginBottom: 10,
  },
  availabilityFilters: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
    marginBottom: 11,
  },
  availabilityFilter: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.line,
  },
  availabilityFilterSelected: { borderColor: colors.green, backgroundColor: colors.greenPale },
  availabilityFilterText: { color: colors.inkSoft, fontSize: 9, fontWeight: "700" },
  availabilityFilterTextSelected: { color: colors.green, fontWeight: "800" },
  availablePartCard: {
    backgroundColor: colors.surface,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 13,
    marginBottom: 8,
  },
  availablePartTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  availablePartName: { color: colors.ink, fontSize: 13, fontWeight: "800", flex: 1 },
  partStatusBadge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 5 },
  partStatusInStock: { backgroundColor: colors.greenPale },
  partStatusLowStock: { backgroundColor: colors.orangePale },
  partStatusOnHold: { backgroundColor: colors.orangePale },
  partStatusText: { fontSize: 8, fontWeight: "900" },
  partStatusTextInStock: { color: colors.green },
  partStatusTextLowStock: { color: colors.goldSoft },
  partStatusTextOnHold: { color: colors.goldSoft },
  availablePartYard: { color: colors.inkSoft, fontSize: 10, marginTop: 6 },
  availablePartDetails: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 10,
  },
  availablePartCondition: { color: colors.inkSoft, fontSize: 9, fontWeight: "700" },
  availablePartDistance: { color: colors.muted, fontSize: 9 },
  availablePartPrice: { color: colors.ink, fontSize: 17, fontWeight: "900", marginTop: 9 },
  noPartsCard: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 16,
  },
  noPartsText: { color: colors.inkSoft, fontSize: 11, textAlign: "center" },
  sectionLabel: { color: colors.ink, fontSize: 13, fontWeight: "800", marginBottom: 5 },
  sectionHint: { color: colors.inkSoft, fontSize: 11, lineHeight: 16, marginBottom: 14 },
  yearField: { width: "36%" },
  twoColumns: { flexDirection: "row", gap: 12 },
  column: { flex: 1 },
  primaryButton: {
    minHeight: 52,
    borderRadius: 12,
    backgroundColor: colors.green,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    marginTop: 3,
  },
  primaryButtonText: { color: colors.paper, fontSize: 13, fontWeight: "800" },
  primaryArrow: { color: colors.paper, fontSize: 25, lineHeight: 26, fontWeight: "400", marginLeft: 8 },
  buttonDisabled: { backgroundColor: colors.surfaceRaised },
  buttonDisabledText: { color: colors.muted },
  buttonPressed: { opacity: 0.84, transform: [{ scale: 0.99 }] },
  messageYardButton: {
    minHeight: 40,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.green,
    marginTop: 11,
  },
  messageYardButtonText: { color: colors.paper, fontSize: 11, fontWeight: "800" },
  yardActions: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 11 },
  messageYardButtonInRow: { flex: 1, marginTop: 0 },
  callYardButton: {
    minHeight: 40,
    minWidth: 72,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.green,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: 14,
  },
  callYardButtonText: { color: colors.green, fontSize: 11, fontWeight: "800" },
  logDemoPriceButton: {
    alignSelf: "flex-start",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: colors.green,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 6,
  },
  logDemoPriceButtonText: { color: colors.goldSoft, fontSize: 9, fontWeight: "800" },
  quoteModalSafeArea: { flex: 1, backgroundColor: colors.paper },
  quoteModalHeader: {
    backgroundColor: colors.paper,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 18,
  },
  quoteModalBackButton: { alignSelf: "flex-start", paddingVertical: 6, paddingRight: 12 },
  quoteModalBackText: { color: colors.inkSoft, fontSize: 11, fontWeight: "700" },
  quoteModalTitle: { color: colors.ink, fontSize: 21, fontWeight: "800", marginTop: 8 },
  quoteModalSubtitle: { color: colors.inkSoft, fontSize: 11, lineHeight: 16, marginTop: 6 },
  quoteModalContent: { padding: 18, paddingBottom: 32 },
  quoteModalVehicleCard: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    backgroundColor: colors.surface,
    padding: 13,
    marginBottom: 16,
  },
  quoteModalVin: { color: colors.inkSoft, fontSize: 10, marginTop: 6 },
  quoteModalVehicle: { color: colors.ink, fontSize: 13, fontWeight: "800", marginTop: 4 },
  quotePriceInput: {
    minHeight: 52,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 11,
    paddingHorizontal: 13,
    color: colors.ink,
    fontSize: 18,
    fontWeight: "800",
    backgroundColor: colors.surfaceRaised,
  },
  quotePriceHelper: { color: colors.inkSoft, fontSize: 10, lineHeight: 15, marginTop: 7 },
  quoteEntryError: { color: colors.danger, fontSize: 10, lineHeight: 15, marginTop: 8 },
  quoteStorageError: { color: colors.inkSoft, fontSize: 10, lineHeight: 15 },
  quoteLoadingRow: { flexDirection: "row", alignItems: "center", gap: 9, padding: 14 },
  quoteLogYardCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  quoteLogYardInfo: { flex: 1 },
  quoteRetailCategory: { color: colors.muted, fontSize: 8, fontWeight: "700", marginTop: 4 },
  addQuoteButton: {
    alignSelf: "flex-start",
    borderRadius: 8,
    backgroundColor: colors.greenPale,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  addQuoteButtonText: { color: colors.green, fontSize: 9, fontWeight: "800" },
  loggedQuotesList: { marginBottom: 14 },
  loggedQuoteCard: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    padding: 13,
    marginBottom: 8,
  },
  loggedQuoteCardLowest: { borderColor: colors.green, backgroundColor: colors.surfaceRaised },
  loggedQuoteTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  loggedQuoteYardInfo: { flex: 1 },
  loggedQuotePrice: { color: colors.ink, fontSize: 19, fontWeight: "900" },
  cheapestQuoteBadge: {
    alignSelf: "flex-start",
    color: colors.green,
    backgroundColor: colors.greenPale,
    overflow: "hidden",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    fontSize: 8,
    fontWeight: "900",
    marginTop: 9,
  },
  quoteDemoLabel: {
    color: colors.goldSoft,
    fontSize: 7,
    fontWeight: "900",
    letterSpacing: 0.6,
    marginTop: 7,
  },
  chatSafeArea: { flex: 1, backgroundColor: colors.paper },
  chatPage: { flex: 1, backgroundColor: colors.paper },
  chatHeader: {
    backgroundColor: colors.paper,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 18,
  },
  chatBackButton: { alignSelf: "flex-start", paddingVertical: 6, paddingRight: 12 },
  chatBackText: { color: colors.inkSoft, fontSize: 11, fontWeight: "700" },
  chatTitle: { color: colors.ink, fontSize: 22, fontWeight: "800", marginTop: 8 },
  chatPartName: { color: colors.goldSoft, fontSize: 13, fontWeight: "700", marginTop: 7 },
  chatYardName: { color: colors.inkSoft, fontSize: 11, marginTop: 3 },
  chatHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginTop: 12,
  },
  chatDemoPhone: { color: colors.inkSoft, fontSize: 10, flex: 1 },
  chatCallButton: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chatCallButtonText: { color: colors.white, fontSize: 10, fontWeight: "800" },
  chatDemoNotice: {
    backgroundColor: colors.orangePale,
    borderBottomWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  chatDemoNoticeText: { color: colors.goldSoft, fontSize: 10, lineHeight: 15 },
  chatStatusBar: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  chatStatusText: { flex: 1, color: colors.inkSoft, fontSize: 10, fontWeight: "700" },
  chatRetryButton: {
    borderRadius: 9,
    backgroundColor: colors.orangePale,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  chatRetryButtonText: { color: colors.goldSoft, fontSize: 10, fontWeight: "800" },
  chatMessages: { flexGrow: 1, justifyContent: "flex-end", padding: 16, gap: 13 },
  chatEmptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 28,
    paddingHorizontal: 20,
  },
  chatEmptyTitle: { color: colors.ink, fontSize: 15, fontWeight: "800" },
  chatEmptyText: { color: colors.inkSoft, fontSize: 11, textAlign: "center", marginTop: 5 },
  chatMessageGroup: { alignSelf: "flex-start", maxWidth: "84%" },
  chatMessageGroupDriver: { alignSelf: "flex-end" },
  chatReplyLabel: { color: colors.muted, fontSize: 8, fontWeight: "900", letterSpacing: 0.6, marginBottom: 4 },
  chatBubble: { borderRadius: 15, paddingHorizontal: 13, paddingVertical: 10 },
  chatBubbleYard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderBottomLeftRadius: 4,
  },
  chatBubbleDriver: { backgroundColor: colors.green, borderBottomRightRadius: 4 },
  chatMessageText: { color: colors.ink, fontSize: 12, lineHeight: 18 },
  chatMessageTextDriver: { color: colors.paper },
  chatComposer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 9,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  chatInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 110,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.ink,
    fontSize: 12,
    backgroundColor: colors.surfaceRaised,
  },
  chatSendButton: {
    minWidth: 62,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 11,
    backgroundColor: colors.green,
    paddingHorizontal: 12,
  },
  chatSendText: { color: colors.paper, fontSize: 11, fontWeight: "800" },
  cardFootnote: { color: colors.muted, fontSize: 9, lineHeight: 14, textAlign: "center", marginTop: 12 },
  partGrid: { flexDirection: "row", flexWrap: "wrap", gap: 9, marginTop: 9, marginBottom: 17 },
  partOption: {
    flexDirection: "row",
    alignItems: "center",
    width: "47%",
    minHeight: 43,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceRaised,
  },
  partOptionSelected: { borderColor: colors.green, backgroundColor: colors.greenPale },
  partDot: {
    height: 15,
    width: 15,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 7,
  },
  partDotSelected: { borderColor: colors.green },
  partDotInner: { height: 7, width: 7, borderRadius: 4, backgroundColor: colors.green },
  partOptionText: { color: colors.inkSoft, fontSize: 10, fontWeight: "700", flexShrink: 1 },
  partOptionTextSelected: { color: colors.green, fontWeight: "800" },
  textArea: { minHeight: 86, paddingTop: 12, paddingBottom: 12 },
  infoNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    backgroundColor: colors.orangePale,
    borderRadius: 11,
    padding: 11,
    marginBottom: 14,
  },
  infoIcon: {
    width: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: colors.orange,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 8,
    marginTop: 1,
  },
  infoIconText: { color: colors.paper, fontSize: 10, fontWeight: "900" },
  infoText: { color: colors.goldSoft, fontSize: 10, lineHeight: 15, flex: 1 },
  backButton: { alignItems: "center", paddingVertical: 14 },
  backButtonText: { color: colors.inkSoft, fontSize: 11, fontWeight: "700" },
  results: { paddingHorizontal: 16, paddingTop: 23 },
  resultHeader: { alignItems: "center", paddingHorizontal: 12, marginBottom: 19 },
  successMark: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.greenPale,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  successCheck: { color: colors.green, fontSize: 23, fontWeight: "700" },
  resultEyebrow: { color: colors.green, fontSize: 9, fontWeight: "900", letterSpacing: 1.2 },
  resultTitle: { color: colors.ink, fontSize: 23, lineHeight: 29, fontWeight: "800", textAlign: "center", marginTop: 8 },
  resultSubtitle: { color: colors.inkSoft, fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 6 },
  summaryCard: { backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.line, padding: 16, marginBottom: 22 },
  summaryTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  summaryRadius: { color: colors.green, fontSize: 8, fontWeight: "900", letterSpacing: 0.5 },
  summaryVehicle: { color: colors.ink, fontSize: 16, fontWeight: "800", marginTop: 13 },
  summaryVin: { color: colors.inkSoft, fontSize: 10, letterSpacing: 0.6, marginTop: 4 },
  summaryDivider: { height: 1, backgroundColor: colors.line, marginVertical: 12 },
  summaryPart: { color: colors.ink, fontSize: 12, fontWeight: "800" },
  summaryDetails: { color: colors.inkSoft, fontSize: 10, lineHeight: 15, marginTop: 5 },
  quoteHeadingRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 11 },
  quoteHeading: { color: colors.ink, fontSize: 16, fontWeight: "800" },
  quoteSubheading: { color: colors.inkSoft, fontSize: 10, marginTop: 3 },
  demoTag: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 10, backgroundColor: colors.orangePale },
  demoTagText: { color: colors.goldSoft, fontSize: 8, fontWeight: "900", letterSpacing: 0.8 },
  quoteCard: { backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.line, padding: 14, marginBottom: 9 },
  quoteTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  quoteYardRow: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  yardMark: { width: 34, height: 34, borderRadius: 11, backgroundColor: colors.surfaceRaised, alignItems: "center", justifyContent: "center", marginRight: 9 },
  yardMarkText: { color: colors.green, fontSize: 13, fontWeight: "900" },
  quoteYard: { color: colors.ink, fontSize: 12, fontWeight: "800" },
  quoteDistance: { color: colors.inkSoft, fontSize: 9, marginTop: 3 },
  bestPriceTag: { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 8, backgroundColor: colors.greenPale },
  bestPriceText: { color: colors.green, fontSize: 7, fontWeight: "900", letterSpacing: 0.5 },
  quoteBottom: { borderTopWidth: 1, borderColor: colors.line, marginTop: 12, paddingTop: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  quotePrice: { color: colors.ink, fontSize: 22, fontWeight: "900", letterSpacing: -0.5 },
  quoteMeta: { alignItems: "flex-end" },
  quoteCondition: { color: colors.ink, fontSize: 9, fontWeight: "800" },
  quoteStock: { color: colors.inkSoft, fontSize: 8, marginTop: 3 },
  footer: { color: colors.muted, fontSize: 8, letterSpacing: 0.6, textAlign: "center", marginTop: 20, paddingHorizontal: 18 },
  replyBanner: {
    position: "absolute",
    top: 8,
    left: 0,
    right: 0,
    zIndex: 100,
    elevation: 12,
    paddingHorizontal: 14,
  },
  replyBannerButton: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.green,
    backgroundColor: colors.surface,
    paddingHorizontal: 14,
    paddingVertical: 12,
    shadowColor: colors.paper,
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
    elevation: 8,
  },
  replyBannerCopy: { flex: 1 },
  replyBannerEyebrow: { color: colors.green, fontSize: 8, fontWeight: "900", letterSpacing: 1 },
  replyBannerYard: { color: colors.ink, fontSize: 12, fontWeight: "800", marginTop: 3 },
  replyBannerPreview: { color: colors.inkSoft, fontSize: 10, lineHeight: 14, marginTop: 3 },
  replyBannerArrow: { color: colors.green, fontSize: 24, marginLeft: 12 },
  introSplash: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1000,
    elevation: 1000,
    backgroundColor: "#000000",
    alignItems: "center",
    justifyContent: "center",
  },
  introWordmark: {
    color: colors.goldSoft,
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 3,
    marginTop: 14,
  },
});
