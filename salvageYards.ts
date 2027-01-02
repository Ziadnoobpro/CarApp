export type SalvageYard = {
  id: string;
  name: string;
  address: string;
  distanceKm: number;
  sourceCategory?: "used" | "new" | "other";
  distanceSource?: "driving_route" | "straight_line";
  phoneNumber?: string;
  types?: string[];
  primaryType?: string;
};

export type SalvageYardSearchResult = {
  yards: SalvageYard[];
  source: "google_places" | "kelowna_fallback" | "none";
  message: string;
};

export type SalvageYardSearchContext = {
  make: string;
  model: string;
  partName: string;
};

type Coordinates = {
  latitude: number;
  longitude: number;
};

const kelownaFallbackYards: SalvageYard[] = [
  {
    id: "kelowna-fallback-yard-1",
    name: "Okanagan Auto Recycling (example)",
    address: "Kelowna, BC",
    distanceKm: 4.2,
    sourceCategory: "used",
  },
  {
    id: "kelowna-fallback-yard-2",
    name: "Central Valley Auto Wreckers (example)",
    address: "Kelowna, BC",
    distanceKm: 11.6,
    sourceCategory: "used",
  },
  {
    id: "kelowna-fallback-yard-3",
    name: "Lake Country Salvage (example)",
    address: "Kelowna, BC",
    distanceKm: 19.8,
    sourceCategory: "used",
  },
];

const usedBusinessPatterns = [
  /\bsalvage\b/,
  /\brecycl(?:er|ers|ing)\b/,
  /\bwreck(?:er|ers|ing)?\b/,
  /\bpick\b/,
  /\bpull\b/,
  /\bused\s+auto\s+parts\b/,
  /\bauto\s+wreckers?\b/,
  /\bjunkyards?\b/,
];

const retailBusinessPatterns = [
  /\bauto\s+parts\b/,
  /\bparts?\s+stores?\b/,
  /\bnapa\b/,
  /\blordco\b/,
  /\bautozone\b/,
  /\bo\s+reilly\b/,
  /\bpartsource\b/,
  /\bauto\s+parts\s+store\b/,
];

type YardSourceSignals = {
  name: string;
  types?: string[];
  primaryType?: string;
  sourceQueries?: string[];
};

function normalizeYardSignals(values: string[]) {
  return values
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function classifyYardSource(
  yard: YardSourceSignals,
): "used" | "new" | "other" {
  const searchableText = [
    yard.name,
    ...(yard.types ?? []),
    yard.primaryType ?? "",
  ];
  const normalizedBusinessSignals = normalizeYardSignals(searchableText);
  if (usedBusinessPatterns.some((pattern) => pattern.test(normalizedBusinessSignals))) {
    return "used";
  }
  if (retailBusinessPatterns.some((pattern) => pattern.test(normalizedBusinessSignals))) {
    return "new";
  }

  const normalizedTypeSignals = normalizeYardSignals([
    ...(yard.types ?? []),
    yard.primaryType ?? "",
  ]);
  const unrelatedBusinessPatterns = [
    /\bauto\s+repair\b/,
    /\bcar\s+repair\b/,
    /\bauto\s+body\b/,
    /\bcar\s+dealer\b/,
    /\bcar\s+dealership\b/,
    /\bgas\s+station\b/,
    /\bcar\s+wash\b/,
    /\btire\s+shop\b/,
  ];
  if (unrelatedBusinessPatterns.some((pattern) => pattern.test(normalizedTypeSignals))) {
    return "other";
  }

  const normalizedQueries = normalizeYardSignals(yard.sourceQueries ?? []);
  if (/\b(?:salvage\s+yard|auto\s+recycler|used\s+auto\s+parts)\b/.test(normalizedQueries)) {
    return "other";
  }
  if (/\bauto\s+parts\s+store\b/.test(normalizedQueries) || /\bauto\s+parts\b/.test(normalizedQueries)) {
    return "new";
  }
  return "used";
}

function distanceInKm(from: Coordinates, to: Coordinates) {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(to.latitude - from.latitude);
  const longitudeDelta = toRadians(to.longitude - from.longitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(from.latitude)) *
      Math.cos(toRadians(to.latitude)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

async function drivingDistanceInKm(
  origin: Coordinates,
  destination: Coordinates,
  apiKey: string,
) {
  try {
    const response = await fetch(
      "https://routes.googleapis.com/directions/v2:computeRoutes",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "routes.distanceMeters",
        },
        body: JSON.stringify({
          origin: {
            location: {
              latLng: {
                latitude: origin.latitude,
                longitude: origin.longitude,
              },
            },
          },
          destination: {
            location: {
              latLng: {
                latitude: destination.latitude,
                longitude: destination.longitude,
              },
            },
          },
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_UNAWARE",
          units: "METRIC",
        }),
      },
    );
    if (!response.ok) return null;

    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || !("routes" in payload)) {
      return null;
    }
    const routes = (payload as { routes?: unknown }).routes;
    if (!Array.isArray(routes) || routes.length === 0) return null;
    const firstRoute = routes[0];
    if (
      !firstRoute ||
      typeof firstRoute !== "object" ||
      typeof (firstRoute as Record<string, unknown>).distanceMeters !== "number"
    ) {
      return null;
    }
    return (firstRoute as { distanceMeters: number }).distanceMeters / 1000;
  } catch {
    return null;
  }
}

function fallbackResult(message: string): SalvageYardSearchResult {
  return {
    yards: kelownaFallbackYards,
    source: "kelowna_fallback",
    message,
  };
}

function noResultsResult(message: string): SalvageYardSearchResult {
  return {
    yards: [],
    source: "none",
    message,
  };
}

export async function searchSalvageYards(
  coordinates: Coordinates,
  radiusKm: number,
  context: SalvageYardSearchContext,
): Promise<SalvageYardSearchResult> {
  const apiKey = process.env.EXPO_PUBLIC_GOOGLE_PLACES_API_KEY?.trim();
  if (!apiKey) {
    return fallbackResult(
      "Google Places is not configured; showing Kelowna example yards.",
    );
  }

  try {
    const queries = [
      "salvage yard",
      "auto recycler",
      "used auto parts",
      "auto parts store",
      `${context.make.trim()} ${context.model.trim()} ${context.partName.trim()} auto parts`
        .replace(/\s+/g, " ")
        .trim(),
    ];
    const placesById = new Map<
      string,
      { place: unknown; sourceQueries: string[] }
    >();
    let successfulPages = 0;

    for (const textQuery of queries) {
      let pageToken: string | undefined;
      for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
        const response = await fetch(
          "https://places.googleapis.com/v1/places:searchText",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Goog-Api-Key": apiKey,
              "X-Goog-FieldMask":
                "places.id,places.displayName,places.formattedAddress,places.location,places.nationalPhoneNumber,places.internationalPhoneNumber,places.types,places.primaryType,nextPageToken",
            },
            body: JSON.stringify({
              textQuery,
              pageSize: 20,
              rankPreference: "DISTANCE",
              ...(pageToken ? { pageToken } : {}),
              locationBias: {
                circle: {
                  center: {
                    latitude: coordinates.latitude,
                    longitude: coordinates.longitude,
                  },
                  radius: Math.min(radiusKm * 1000, 50000),
                },
              },
            }),
          },
        );
        if (!response.ok) break;

        const payload: unknown = await response.json();
        if (!payload || typeof payload !== "object" || !("places" in payload)) {
          break;
        }
        const pagePlaces = (payload as { places?: unknown }).places;
        if (!Array.isArray(pagePlaces)) break;
        successfulPages += 1;

        for (const place of pagePlaces) {
          if (!place || typeof place !== "object") continue;
          const placeId = (place as Record<string, unknown>).id;
          if (typeof placeId === "string") {
            const existingPlace = placesById.get(placeId);
            if (existingPlace) {
              existingPlace.sourceQueries.push(textQuery);
            } else {
              placesById.set(placeId, { place, sourceQueries: [textQuery] });
            }
          }
        }

        const nextPageToken = (payload as { nextPageToken?: unknown }).nextPageToken;
        if (typeof nextPageToken !== "string" || nextPageToken.length === 0) break;
        pageToken = nextPageToken;
      }
    }

    if (successfulPages === 0) {
      return fallbackResult(
        "Google Places could not be reached; showing Kelowna example yards.",
      );
    }
    if (placesById.size === 0) {
      return noResultsResult("Google Places found no nearby salvage yards.");
    }

    const placeCandidates = Array.from(placesById.values()).flatMap(
      ({ place, sourceQueries }): (SalvageYard & { coordinates: Coordinates })[] => {
        if (!place || typeof place !== "object") return [];
        const record = place as Record<string, unknown>;
        const displayName = record.displayName;
        const location = record.location;
        if (
          typeof record.id !== "string" ||
          !displayName ||
          typeof displayName !== "object" ||
          typeof (displayName as Record<string, unknown>).text !== "string" ||
          !record.formattedAddress ||
          typeof record.formattedAddress !== "string" ||
          !location ||
          typeof location !== "object"
        ) {
          return [];
        }

        const placeCoordinates = location as Record<string, unknown>;
        if (
          typeof placeCoordinates.latitude !== "number" ||
          typeof placeCoordinates.longitude !== "number"
        ) {
          return [];
        }

        const name = (displayName as { text: string }).text;
        const placeTypes = Array.isArray(record.types)
          ? record.types.filter((type): type is string => typeof type === "string")
          : [];
        const primaryType =
          typeof record.primaryType === "string" ? record.primaryType : undefined;
        const nationalPhoneNumber =
          typeof record.nationalPhoneNumber === "string" &&
          record.nationalPhoneNumber.trim()
            ? record.nationalPhoneNumber.trim()
            : undefined;
        const internationalPhoneNumber =
          typeof record.internationalPhoneNumber === "string" &&
          record.internationalPhoneNumber.trim()
            ? record.internationalPhoneNumber.trim()
            : undefined;
        const phoneNumber = nationalPhoneNumber ?? internationalPhoneNumber;
        return [
          {
            id: record.id,
            name,
            address: record.formattedAddress,
            sourceCategory: classifyYardSource({
              name,
              types: placeTypes,
              primaryType,
              sourceQueries,
            }),
            distanceKm: distanceInKm(
              coordinates,
              placeCoordinates as Coordinates,
            ),
            distanceSource: "straight_line",
            coordinates: placeCoordinates as Coordinates,
            ...(phoneNumber ? { phoneNumber } : {}),
            ...(placeTypes.length > 0 ? { types: placeTypes } : {}),
            ...(primaryType ? { primaryType } : {}),
          },
        ];
      },
    );

    if (placeCandidates.length === 0) {
      return fallbackResult(
        "Google Places returned invalid yard data; showing Kelowna example yards.",
      );
    }

    const yards = new Array<SalvageYard>(placeCandidates.length);
    let nextCandidateIndex = 0;
    async function routeCandidates() {
      while (nextCandidateIndex < placeCandidates.length) {
        const candidateIndex = nextCandidateIndex;
        nextCandidateIndex += 1;
        const yard = placeCandidates[candidateIndex];
        const drivingDistanceKm = await drivingDistanceInKm(
          coordinates,
          yard.coordinates,
          apiKey,
        );
        const distanceKm = drivingDistanceKm ?? yard.distanceKm;
        yards[candidateIndex] = {
          id: yard.id,
          name: yard.name,
          address: yard.address,
          distanceKm,
          sourceCategory: yard.sourceCategory,
          distanceSource:
            drivingDistanceKm === null ? "straight_line" as const : "driving_route" as const,
          ...(yard.phoneNumber ? { phoneNumber: yard.phoneNumber } : {}),
          ...(yard.types ? { types: yard.types } : {}),
          ...(yard.primaryType ? { primaryType: yard.primaryType } : {}),
        };
      }
    }
    await Promise.all(
      Array.from(
        { length: Math.min(5, placeCandidates.length) },
        () => routeCandidates(),
      ),
    );
    const nearbyYards = yards
      .filter((yard) => yard.distanceKm <= radiusKm)
      .sort((left, right) => left.distanceKm - right.distanceKm);

    return {
      yards: nearbyYards,
      source: "google_places",
      message:
        nearbyYards.length === 0
          ? `No salvage yards were found within ${radiusKm} km.`
          : nearbyYards.some((yard) => yard.distanceSource === "straight_line")
            ? "Driving distance is unavailable for some yards; those distances are straight-line estimates."
            : "Nearby salvage yards, sorted by driving distance.",
    };
  } catch {
    return fallbackResult(
      "Google Places search failed; showing Kelowna example yards.",
    );
  }
}

export function getKelownaFallbackYards(message: string) {
  return fallbackResult(message);
}
