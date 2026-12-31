import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
  ink: "#172B3A",
  inkSoft: "#536674",
  paper: "#F4F6F5",
  white: "#FFFFFF",
  line: "#E3E9E7",
  green: "#177A63",
  greenPale: "#E7F3EE",
  orange: "#E98154",
  orangePale: "#FFF1E9",
  muted: "#82919A",
};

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

type YardChatStatus = "bot" | "connecting_sms" | "live_agent" | "no_reply";

type YardChatMessage = {
  id: number;
  sender: "driver" | "yard";
  text: string;
  kind?: "connection" | "typing" | "agent-joined" | "bot-ack";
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

type SavedOnboarding = OnboardingAnswers & { completed: boolean };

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
    record.interests.every((interest) => typeof interest === "string")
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
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        style={styles.input}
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

function Progress({ step }: { step: 1 | 2 }) {
  return (
    <View style={styles.progressWrap}>
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, step === 2 && styles.progressComplete]} />
      </View>
      <View style={styles.progressLabels}>
        <Text style={[styles.progressLabel, step === 1 && styles.progressLabelActive]}>
          1  YOUR CAR
        </Text>
        <Text style={[styles.progressLabel, step === 2 && styles.progressLabelActive]}>
          2  PART NEEDED
        </Text>
      </View>
    </View>
  );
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

function AvailablePartsSection({
  onMessageYard,
}: {
  onMessageYard: (part: AvailablePart) => void;
}) {
  const [search, setSearch] = useState("");
  const [selectedAvailability, setSelectedAvailability] =
    useState<(typeof availabilityOptions)[number]>("All");
  const statusStyles = {
    "In Stock": { badge: styles.partStatusInStock, text: styles.partStatusTextInStock },
    "Low Stock": { badge: styles.partStatusLowStock, text: styles.partStatusTextLowStock },
    "On Hold": { badge: styles.partStatusOnHold, text: styles.partStatusTextOnHold },
  };
  const filteredParts = availableParts.filter((part) => {
    const matchesName = part.name.toLowerCase().includes(search.trim().toLowerCase());
    const matchesAvailability =
      selectedAvailability === "All" || part.status === selectedAvailability;
    return matchesName && matchesAvailability;
  });

  return (
    <View style={styles.availablePartsSection}>
      <View style={styles.availablePartsHeading}>
        <View>
          <Text style={styles.eyebrow}>EXAMPLE LISTINGS</Text>
          <Text style={styles.availablePartsTitle}>Available Parts</Text>
        </View>
        <Text style={styles.availablePartsCount}>{filteredParts.length} options</Text>
      </View>
      <Text style={styles.availablePartsDisclaimer}>
        Sample inventory only. Part fitment, availability, and prices are not verified or live.
      </Text>

      <TextInput
        accessibilityLabel="Search available parts"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setSearch}
        placeholder="Search by part name"
        placeholderTextColor={colors.muted}
        style={styles.partsSearchInput}
        value={search}
      />

      <View style={styles.availabilityFilters}>
        {availabilityOptions.map((option) => {
          const selected = selectedAvailability === option;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              key={option}
              onPress={() => setSelectedAvailability(option)}
              style={[
                styles.availabilityFilter,
                selected && styles.availabilityFilterSelected,
              ]}
            >
              <Text
                style={[
                  styles.availabilityFilterText,
                  selected && styles.availabilityFilterTextSelected,
                ]}
              >
                {option}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {filteredParts.length > 0 ? (
        filteredParts.map((part) => (
          <View key={part.id} style={styles.availablePartCard}>
            <View style={styles.availablePartTop}>
              <Text style={styles.availablePartName}>{part.name}</Text>
              <View
                style={[
                  styles.partStatusBadge,
                  statusStyles[part.status].badge,
                ]}
              >
                <Text
                  style={[styles.partStatusText, statusStyles[part.status].text]}
                >
                  {part.status}
                </Text>
              </View>
            </View>
            <Text style={styles.availablePartYard}>{part.yard}</Text>
            <View style={styles.availablePartDetails}>
              <Text style={styles.availablePartCondition}>{part.condition}</Text>
              <Text style={styles.availablePartDistance}>
                {part.distanceKm.toFixed(1)} km away
              </Text>
            </View>
            <Text style={styles.availablePartPrice}>
              {part.priceCad.toLocaleString("en-CA", {
                style: "currency",
                currency: "CAD",
              })}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => onMessageYard(part)}
              style={({ pressed }) => [
                styles.messageYardButton,
                pressed && styles.buttonPressed,
              ]}
            >
              <Text style={styles.messageYardButtonText}>Message Yard</Text>
            </Pressable>
          </View>
        ))
      ) : (
        <View style={styles.noPartsCard}>
          <Text style={styles.noPartsText}>No sample parts match that search.</Text>
        </View>
      )}
    </View>
  );
}

function YardChatScreen({
  part,
  messages,
  status,
  isSimulated,
  onClose,
  onSend,
  onRetry,
  onCall,
}: {
  part: AvailablePart;
  messages: YardChatMessage[];
  status: YardChatStatus;
  isSimulated: boolean;
  onClose: () => void;
  onSend: (message: string) => void;
  onRetry: () => void;
  onCall: () => void;
}) {
  const [draft, setDraft] = useState("");
  const statusText: Record<YardChatStatus, string> = {
    bot: "Automated demo chat",
    connecting_sms: "Contacting the yard by SMS…",
    live_agent: isSimulated ? "Simulated agent connected" : "Live agent connected",
    no_reply: "No reply from the yard. You can retry the SMS.",
  };

  function getMessageLabel(message: YardChatMessage) {
    if (message.kind === "agent-joined") {
      return isSimulated ? "SIMULATED AGENT" : "LIVE AGENT";
    }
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
      <StatusBar barStyle="light-content" backgroundColor={colors.ink} />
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
              <Text style={styles.chatBackText}>‹  Available Parts</Text>
            </Pressable>
            <Text style={styles.chatTitle}>Message Yard</Text>
            <Text style={styles.chatPartName}>{part.name}</Text>
            <Text style={styles.chatYardName}>{part.yard}</Text>
            <View style={styles.chatHeaderActions}>
              <Text style={styles.chatDemoPhone}>Demo number: {part.demoPhone}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={onCall}
                style={styles.chatCallButton}
              >
                <Text style={styles.chatCallButtonText}>Call yard</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.chatDemoNotice}>
            <Text style={styles.chatDemoNoticeText}>
              Yard listings and phone numbers are fictional demo data. A configured SMS webhook
              receives your VIN, part, and messages; otherwise chat replies are simulated.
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
                  </View>
                ))
            )}
          </ScrollView>

          <View style={styles.chatComposer}>
            <TextInput
              accessibilityLabel="Write a message to the yard"
              multiline
              onChangeText={setDraft}
              onSubmitEditing={sendMessage}
              placeholder="Write a message…"
              placeholderTextColor={colors.muted}
              returnKeyType="send"
              style={styles.chatInput}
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

export default function App() {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [storageState, setStorageState] = useState<"loading" | "ready" | "error">("loading");
  const [storageError, setStorageError] = useState("");
  const [onboardingCompleted, setOnboardingCompleted] = useState(false);
  const [onboardingAnswers, setOnboardingAnswers] =
    useState<OnboardingAnswers>(emptyOnboardingAnswers);

  useEffect(() => {
    let active = true;

    async function loadOnboarding() {
      setStorageState("loading");
      setStorageError("");

      try {
        const storedValue = await AsyncStorage.getItem(ONBOARDING_STORAGE_KEY);
        if (!active) return;

        if (storedValue === null) {
          setOnboardingAnswers(emptyOnboardingAnswers);
          setOnboardingCompleted(false);
        } else {
          const parsedValue: unknown = JSON.parse(storedValue);
          if (!isSavedOnboarding(parsedValue)) {
            throw new Error("Saved onboarding data has an unexpected format.");
          }
          setOnboardingAnswers(parsedValue);
          setOnboardingCompleted(parsedValue.completed);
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

  async function finishOnboarding(answers: OnboardingAnswers) {
    const savedValue: SavedOnboarding = { ...answers, completed: true };
    await AsyncStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(savedValue));
    setOnboardingAnswers(answers);
    setOnboardingCompleted(true);
  }

  if (storageState === "loading") {
    return (
      <SafeAreaView style={styles.startupScreen}>
        <StatusBar barStyle="light-content" backgroundColor={colors.ink} />
        <ActivityIndicator color={colors.green} size="large" />
        <Text style={styles.startupText}>Getting PartScout ready…</Text>
      </SafeAreaView>
    );
  }

  if (storageState === "error") {
    return (
      <SafeAreaView style={styles.startupScreen}>
        <StatusBar barStyle="light-content" backgroundColor={colors.ink} />
        <Text style={styles.cardTitle}>We couldn’t open PartScout.</Text>
        <Text style={styles.cardIntro}>{storageError}</Text>
        <PrimaryButton onPress={() => setLoadAttempt((attempt) => attempt + 1)} title="Try again" />
      </SafeAreaView>
    );
  }

  if (!onboardingCompleted) {
    return (
      <Onboarding
        initialAnswers={onboardingAnswers}
        onFinish={finishOnboarding}
      />
    );
  }

  return <MainApp firstName={onboardingAnswers.firstName} />;
}

function Onboarding({
  initialAnswers,
  onFinish,
}: {
  initialAnswers: OnboardingAnswers;
  onFinish: (answers: OnboardingAnswers) => Promise<void>;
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
      <StatusBar barStyle="light-content" backgroundColor={colors.ink} />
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
                  disabled={step === 0 || saving}
                  onPress={() => setStep((current) => current - 1)}
                  style={[
                    styles.onboardingBackButton,
                    (step === 0 || saving) && styles.onboardingBackDisabled,
                  ]}
                >
                  <Text style={styles.onboardingBackText}>Back</Text>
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
                      <ActivityIndicator color={colors.white} />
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

function MainApp({ firstName }: { firstName: string }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [vin, setVin] = useState("");
  const [decodedVehicle, setDecodedVehicle] = useState<DecodedVehicle | null>(null);
  const [isDecodingVin, setIsDecodingVin] = useState(false);
  const [vinDecodeError, setVinDecodeError] = useState("");
  const [year, setYear] = useState("");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [part, setPart] = useState("");
  const [otherPart, setOtherPart] = useState("");
  const [details, setDetails] = useState("");
  const [selectedPartListing, setSelectedPartListing] = useState<AvailablePart | null>(null);
  const [activeChatPart, setActiveChatPart] = useState<AvailablePart | null>(null);
  const [yardMessages, setYardMessages] = useState<Record<string, YardChatMessage[]>>({});
  const [yardChatStatuses, setYardChatStatuses] = useState<
    Record<string, YardChatStatus>
  >({});
  const [simulatedChats, setSimulatedChats] = useState<Record<string, boolean>>({});
  const vinRef = useRef(vin);
  const decodeRequestId = useRef(0);
  const decodeController = useRef<AbortController | null>(null);
  const messageId = useRef(0);
  const driverSendCounts = useRef<Record<string, number>>({});
  const lastSmsInquiries = useRef<Record<string, YardSmsInquiry>>({});
  const smsRequestVersions = useRef<Record<string, number>>({});
  const replyTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const vinIsValid = isValidVinFormat(vin);
  const vehicleIsComplete = vinIsValid && decodedVehicle?.vin === vin;
  const partIsComplete = part.length > 0 && (part !== "Other" || otherPart.trim().length > 0);
  const requestedPart = part === "Other" ? otherPart.trim() : part;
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

  function markYardAgentLive(
    partId: string,
    reply: string,
    isSimulated: boolean,
  ) {
    setYardChatStatuses((current) => ({ ...current, [partId]: "live_agent" }));
    setSimulatedChats((current) => ({ ...current, [partId]: isSimulated }));
    setYardMessages((current) => ({
      ...current,
      [partId]: (current[partId] ?? []).filter((message) => message.kind !== "typing"),
    }));
    appendYardMessage(partId, "yard", reply, "agent-joined");
  }

  async function postYardInquiry(listing: AvailablePart, inquiry: YardSmsInquiry) {
    const requestVersion = (smsRequestVersions.current[listing.id] ?? 0) + 1;
    smsRequestVersions.current[listing.id] = requestVersion;
    const result = await sendYardSmsInquiry(inquiry);
    if (smsRequestVersions.current[listing.id] !== requestVersion) return;
    if (result.status === "unconfigured") return;
    if (result.status === "live_agent") {
      markYardAgentLive(listing.id, result.reply, false);
      return;
    }
    setYardChatStatuses((current) => ({
      ...current,
      [listing.id]: result.status,
    }));
  }

  function retryYardSms(listing: AvailablePart) {
    const inquiry = lastSmsInquiries.current[listing.id];
    if (!inquiry) return;
    setYardChatStatuses((current) => ({
      ...current,
      [listing.id]: "connecting_sms",
    }));
    void postYardInquiry(listing, inquiry);
  }

  async function callYard(listing: AvailablePart) {
    const phoneNumber = listing.demoPhone.replace(/[^\d+]/g, "");
    try {
      await Linking.openURL(`tel:${phoneNumber}`);
    } catch {
      Alert.alert(
        "Unable to open the phone app",
        `We couldn't open a call to ${listing.yard}. The displayed number is for demo use only.`,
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
          YARD_SMS_WEBHOOK_URL ? "bot-ack" : undefined,
        );
      }, 1000);
      replyTimers.current.add(timer);
      if (YARD_SMS_WEBHOOK_URL) {
        setYardChatStatuses((current) => ({
          ...current,
          [listing.id]: "connecting_sms",
        }));
        void postYardInquiry(listing, inquiry);
      }
    } else if (sendCount === 2) {
      setYardChatStatuses((current) => ({
        ...current,
        [listing.id]: "connecting_sms",
      }));
      appendYardMessage(
        listing.id,
        "yard",
        `We are currently reaching a live agent at ${listing.yard}`,
        "connection",
      );
      appendYardMessage(listing.id, "yard", "...", "typing");

      if (YARD_SMS_WEBHOOK_URL) {
        void postYardInquiry(listing, inquiry);
      } else {
        setSimulatedChats((current) => ({ ...current, [listing.id]: true }));
        const timer = setTimeout(() => {
          replyTimers.current.delete(timer);
          markYardAgentLive(
            listing.id,
            "A simulated live agent has joined the chat.",
            true,
          );
        }, 3000);
        replyTimers.current.add(timer);
      }
    } else if (YARD_SMS_WEBHOOK_URL) {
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
    setIsDecodingVin(false);
    setVinDecodeError("");
    setYear("");
    setMake("");
    setModel("");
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
      <StatusBar barStyle="light-content" backgroundColor={colors.ink} />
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

            {step < 3 ? (
              <>
                <Progress step={step} />
                {step === 1 ? (
                  <View style={styles.card}>
                    <View style={styles.cardEyebrowRow}>
                      <Text style={styles.eyebrow}>START WITH YOUR VEHICLE</Text>
                      <Text style={styles.stepCount}>01 / 02</Text>
                    </View>
                    <Text style={styles.cardTitle}>Let’s make sure we have the right car.</Text>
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
                        <ActivityIndicator color={colors.white} size="small" />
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

                    {decodedVehicle ? (
                      <>
                        <VehicleDetailsCard vehicle={decodedVehicle} />
                        <AvailablePartsSection onMessageYard={setActiveChatPart} />
                      </>
                    ) : null}

                    <PrimaryButton
                      disabled={!vehicleIsComplete}
                      onPress={() => setStep(2)}
                      title="Confirm car and continue"
                    />
                    <Text style={styles.cardFootnote}>
                      Vehicle details come from NHTSA. This does not check vehicle history or ownership.
                    </Text>
                  </View>
                ) : (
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
                        placeholder="For example: passenger side, silver, damage near the wheel"
                        placeholderTextColor={colors.muted}
                        style={[styles.input, styles.textArea]}
                        textAlignVertical="top"
                        value={details}
                      />
                      <Text style={styles.fieldHelper}>Optional — add color, side, or damage notes.</Text>
                    </View>

                    <View style={styles.radiusCard}>
                      <View style={styles.radiusIcon}>
                        <Text style={styles.radiusIconText}>25</Text>
                      </View>
                      <View style={styles.radiusCopy}>
                        <Text style={styles.radiusTitle}>Search within 25 miles</Text>
                        <Text style={styles.radiusSubtitle}>Your chosen local search area</Text>
                      </View>
                      <Text style={styles.radiusLock}>SET</Text>
                    </View>

                    <InfoNote>
                      Demo only: no yards will be contacted. You’ll see sample quotes so you can
                      preview how comparing offers could work.
                    </InfoNote>

                    <PrimaryButton
                      disabled={!partIsComplete}
                      onPress={() => {
                        setSelectedPartListing(findMatchingAvailablePart(requestedPart));
                        setStep(3);
                      }}
                      title="Show sample quotes"
                    />
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setStep(1)}
                      style={styles.backButton}
                    >
                      <Text style={styles.backButtonText}>‹  Back to vehicle details</Text>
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
                    These are example quotes only. No real salvage yards were contacted.
                  </Text>
                </View>

                <View style={styles.summaryCard}>
                  <View style={styles.summaryTop}>
                    <Text style={styles.eyebrow}>YOUR SAMPLE REQUEST</Text>
                    <Text style={styles.summaryRadius}>WITHIN 25 MI</Text>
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
                    <Text style={styles.quoteHeading}>Sample yard quotes</Text>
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
                <PrimaryButton onPress={resetRequest} title="Start another request" />
              </View>
            )}

            <Text style={styles.footer}>PARTSCOUT  ·  A clearer path to the part you need</Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      <Modal
        animationType="slide"
        onRequestClose={() => setActiveChatPart(null)}
        visible={activeChatPart !== null}
      >
        {activeChatPart ? (
          <YardChatScreen
            isSimulated={
              simulatedChats[activeChatPart.id] ?? !YARD_SMS_WEBHOOK_URL
            }
            messages={yardMessages[activeChatPart.id] ?? []}
            onClose={() => setActiveChatPart(null)}
            onCall={() => void callYard(activeChatPart)}
            onRetry={() => retryYardSms(activeChatPart)}
            onSend={(message) => sendYardMessage(activeChatPart, message)}
            part={activeChatPart}
            status={yardChatStatuses[activeChatPart.id] ?? "bot"}
          />
        ) : null}
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  safeArea: { flex: 1, backgroundColor: colors.ink },
  scrollContent: { flexGrow: 1, backgroundColor: colors.paper, paddingBottom: 24 },
  startupScreen: {
    flex: 1,
    backgroundColor: colors.paper,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  startupText: { color: colors.inkSoft, fontSize: 13, fontWeight: "700", marginTop: 14 },
  page: { width: "100%", maxWidth: 560, alignSelf: "center" },
  hero: {
    backgroundColor: colors.ink,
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
    backgroundColor: colors.orange,
    marginRight: 9,
  },
  brandMarkText: { color: colors.white, fontSize: 17, fontWeight: "900" },
  brandName: { color: colors.white, fontSize: 13, fontWeight: "900", letterSpacing: 1.7 },
  heroBadge: {
    marginLeft: "auto",
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 20,
    backgroundColor: "#263C4B",
  },
  heroBadgeText: { color: "#C4D2D9", fontSize: 8, fontWeight: "800", letterSpacing: 0.9 },
  heroTitle: { color: colors.white, fontSize: 31, lineHeight: 36, fontWeight: "800", letterSpacing: -0.7 },
  heroSubtitle: { color: "#CBD6DC", fontSize: 14, lineHeight: 21, marginTop: 10, maxWidth: 330 },
  welcomeText: { color: "#CBD6DC", fontSize: 12, fontWeight: "800", marginTop: 12 },
  heroFoot: { flexDirection: "row", alignItems: "center", marginTop: 19 },
  heroFootText: { color: "#B7C9D0", fontSize: 11, fontWeight: "600" },
  onboardingScroll: { flexGrow: 1, backgroundColor: colors.paper, paddingBottom: 24 },
  onboardingPage: { width: "100%", maxWidth: 560, alignSelf: "center" },
  onboardingHero: {
    backgroundColor: colors.ink,
    paddingHorizontal: 24,
    paddingTop: 22,
    paddingBottom: 26,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  onboardingStepCount: {
    marginLeft: "auto",
    color: "#B7C9D0",
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  onboardingProgressTrack: {
    height: 4,
    backgroundColor: "#304654",
    borderRadius: 4,
    overflow: "hidden",
    marginTop: 1,
  },
  onboardingProgressFill: { height: "100%", backgroundColor: "#76C1A5", borderRadius: 4 },
  onboardingHeroTitle: {
    color: colors.white,
    fontSize: 27,
    lineHeight: 34,
    fontWeight: "800",
    marginTop: 24,
  },
  onboardingHeroText: { color: "#CBD6DC", fontSize: 13, lineHeight: 19, marginTop: 6 },
  onboardingCard: {
    backgroundColor: colors.white,
    marginHorizontal: 16,
    marginTop: 20,
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: "#EDF0EF",
    shadowColor: "#203A48",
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
    backgroundColor: "#FBFCFB",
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
    borderColor: "#B7C4BF",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 10,
  },
  onboardingCheckSelected: { backgroundColor: colors.green, borderColor: colors.green },
  onboardingCheckMark: { color: colors.white, fontSize: 12, lineHeight: 14, fontWeight: "900" },
  onboardingError: { color: "#A54532", fontSize: 11, lineHeight: 16, marginBottom: 12 },
  onboardingButtons: { flexDirection: "row", gap: 10, marginTop: 7 },
  onboardingBackButton: {
    flex: 1,
    minHeight: 50,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
  },
  onboardingBackDisabled: { backgroundColor: "#F8F9F8" },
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
  onboardingNextText: { color: colors.white, fontSize: 13, fontWeight: "800" },
  onboardingNextArrow: { color: colors.white, fontSize: 23, lineHeight: 25, marginLeft: 5 },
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
  progressTrack: { height: 4, backgroundColor: "#DDE5E2", borderRadius: 4, overflow: "hidden" },
  progressFill: { width: "50%", height: "100%", backgroundColor: colors.green, borderRadius: 4 },
  progressComplete: { width: "100%" },
  progressLabels: { flexDirection: "row", justifyContent: "space-between", marginTop: 9 },
  progressLabel: { color: colors.muted, fontSize: 9, letterSpacing: 1, fontWeight: "800" },
  progressLabelActive: { color: colors.green },
  card: {
    backgroundColor: colors.white,
    marginHorizontal: 16,
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: "#EDF0EF",
    shadowColor: "#203A48",
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.045,
    shadowRadius: 14,
    elevation: 2,
  },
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
    backgroundColor: "#FBFCFB",
  },
  fieldHelper: { color: colors.inkSoft, fontSize: 10, lineHeight: 15, marginTop: 6 },
  vinMeterRow: { flexDirection: "row", alignItems: "center", marginTop: -6, marginBottom: 21 },
  vinMeter: { height: 4, flex: 1, backgroundColor: "#E8ECEB", borderRadius: 4, overflow: "hidden" },
  vinMeterFill: { height: "100%", backgroundColor: colors.orange, borderRadius: 4 },
  vinMeterValid: { backgroundColor: colors.green },
  vinCount: { width: 34, textAlign: "right", fontSize: 9, color: colors.muted, fontWeight: "800" },
  fieldGroup: { borderTopWidth: 1, borderColor: "#EEF1F0", paddingTop: 17, marginBottom: 2 },
  vehicleDetailsCard: {
    borderWidth: 1,
    borderColor: "#E1EBE6",
    borderRadius: 13,
    backgroundColor: "#F8FBF9",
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
    borderColor: "#E9EFEC",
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
  vinErrorText: { color: "#78513F", fontSize: 11, lineHeight: 16 },
  availablePartsSection: { marginTop: 8, marginBottom: 18 },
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
    backgroundColor: "#FBFCFB",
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
    backgroundColor: "#F5F7F6",
    borderWidth: 1,
    borderColor: colors.line,
  },
  availabilityFilterSelected: { borderColor: colors.green, backgroundColor: colors.greenPale },
  availabilityFilterText: { color: colors.inkSoft, fontSize: 9, fontWeight: "700" },
  availabilityFilterTextSelected: { color: colors.green, fontWeight: "800" },
  availablePartCard: {
    backgroundColor: colors.white,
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
  partStatusLowStock: { backgroundColor: "#FFF4DD" },
  partStatusOnHold: { backgroundColor: colors.orangePale },
  partStatusText: { fontSize: 8, fontWeight: "900" },
  partStatusTextInStock: { color: colors.green },
  partStatusTextLowStock: { color: "#8A631C" },
  partStatusTextOnHold: { color: "#AD5B36" },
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
    backgroundColor: colors.white,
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
  primaryButtonText: { color: colors.white, fontSize: 13, fontWeight: "800" },
  primaryArrow: { color: colors.white, fontSize: 25, lineHeight: 26, fontWeight: "400", marginLeft: 8 },
  buttonDisabled: { backgroundColor: "#E2E8E5" },
  buttonDisabledText: { color: "#9AA8A1" },
  buttonPressed: { opacity: 0.84, transform: [{ scale: 0.99 }] },
  messageYardButton: {
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.green,
    marginTop: 11,
  },
  messageYardButtonText: { color: colors.white, fontSize: 11, fontWeight: "800" },
  chatSafeArea: { flex: 1, backgroundColor: colors.paper },
  chatPage: { flex: 1, backgroundColor: colors.paper },
  chatHeader: {
    backgroundColor: colors.ink,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 18,
  },
  chatBackButton: { alignSelf: "flex-start", paddingVertical: 6, paddingRight: 12 },
  chatBackText: { color: "#CBD6DC", fontSize: 11, fontWeight: "700" },
  chatTitle: { color: colors.white, fontSize: 22, fontWeight: "800", marginTop: 8 },
  chatPartName: { color: colors.white, fontSize: 13, fontWeight: "700", marginTop: 7 },
  chatYardName: { color: "#CBD6DC", fontSize: 11, marginTop: 3 },
  chatHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginTop: 12,
  },
  chatDemoPhone: { color: "#CBD6DC", fontSize: 10, flex: 1 },
  chatCallButton: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#78908A",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chatCallButtonText: { color: colors.white, fontSize: 10, fontWeight: "800" },
  chatDemoNotice: {
    backgroundColor: colors.orangePale,
    borderBottomWidth: 1,
    borderColor: "#F2DFD4",
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  chatDemoNoticeText: { color: "#78513F", fontSize: 10, lineHeight: 15 },
  chatStatusBar: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: colors.white,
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
  chatRetryButtonText: { color: "#9A4F2E", fontSize: 10, fontWeight: "800" },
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
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderBottomLeftRadius: 4,
  },
  chatBubbleDriver: { backgroundColor: colors.green, borderBottomRightRadius: 4 },
  chatMessageText: { color: colors.ink, fontSize: 12, lineHeight: 18 },
  chatMessageTextDriver: { color: colors.white },
  chatComposer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 9,
    backgroundColor: colors.white,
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
    backgroundColor: "#FBFCFB",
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
  chatSendText: { color: colors.white, fontSize: 11, fontWeight: "800" },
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
    backgroundColor: "#FBFCFB",
  },
  partOptionSelected: { borderColor: colors.green, backgroundColor: colors.greenPale },
  partDot: {
    height: 15,
    width: 15,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: "#B7C4BF",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 7,
  },
  partDotSelected: { borderColor: colors.green },
  partDotInner: { height: 7, width: 7, borderRadius: 4, backgroundColor: colors.green },
  partOptionText: { color: colors.inkSoft, fontSize: 10, fontWeight: "700", flexShrink: 1 },
  partOptionTextSelected: { color: colors.green, fontWeight: "800" },
  textArea: { minHeight: 86, paddingTop: 12, paddingBottom: 12 },
  radiusCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 13,
    borderWidth: 1,
    borderColor: "#E1EBE6",
    backgroundColor: "#F5FAF7",
    padding: 12,
    marginTop: 1,
    marginBottom: 14,
  },
  radiusIcon: {
    width: 37,
    height: 37,
    borderRadius: 12,
    backgroundColor: colors.greenPale,
    alignItems: "center",
    justifyContent: "center",
  },
  radiusIconText: { color: colors.green, fontSize: 11, fontWeight: "900" },
  radiusCopy: { marginLeft: 10, flex: 1 },
  radiusTitle: { color: colors.ink, fontSize: 12, fontWeight: "800" },
  radiusSubtitle: { color: colors.inkSoft, fontSize: 10, marginTop: 3 },
  radiusLock: { color: colors.green, fontSize: 9, fontWeight: "900", letterSpacing: 0.8 },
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
  infoIconText: { color: colors.white, fontSize: 10, fontWeight: "900" },
  infoText: { color: "#78513F", fontSize: 10, lineHeight: 15, flex: 1 },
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
  summaryCard: { backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.line, padding: 16, marginBottom: 22 },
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
  demoTagText: { color: "#AD5B36", fontSize: 8, fontWeight: "900", letterSpacing: 0.8 },
  quoteCard: { backgroundColor: colors.white, borderRadius: 14, borderWidth: 1, borderColor: colors.line, padding: 14, marginBottom: 9 },
  quoteTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  quoteYardRow: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  yardMark: { width: 34, height: 34, borderRadius: 11, backgroundColor: "#EAF0EE", alignItems: "center", justifyContent: "center", marginRight: 9 },
  yardMarkText: { color: colors.green, fontSize: 13, fontWeight: "900" },
  quoteYard: { color: colors.ink, fontSize: 12, fontWeight: "800" },
  quoteDistance: { color: colors.inkSoft, fontSize: 9, marginTop: 3 },
  bestPriceTag: { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 8, backgroundColor: colors.greenPale },
  bestPriceText: { color: colors.green, fontSize: 7, fontWeight: "900", letterSpacing: 0.5 },
  quoteBottom: { borderTopWidth: 1, borderColor: "#EEF1F0", marginTop: 12, paddingTop: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  quotePrice: { color: colors.ink, fontSize: 22, fontWeight: "900", letterSpacing: -0.5 },
  quoteMeta: { alignItems: "flex-end" },
  quoteCondition: { color: colors.ink, fontSize: 9, fontWeight: "800" },
  quoteStock: { color: colors.inkSoft, fontSize: 8, marginTop: 3 },
  footer: { color: "#9AA8A4", fontSize: 8, letterSpacing: 0.6, textAlign: "center", marginTop: 20, paddingHorizontal: 18 },
});
