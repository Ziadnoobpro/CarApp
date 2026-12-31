export type SalvageYard = {
  id: string;
  name: string;
  address: string;
  distanceKm: number;
  distanceSource?: "driving_route" | "straight_line";
  phoneNumber?: string;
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
  },
  {
    id: "kelowna-fallback-yard-2",
    name: "Central Valley Auto Wreckers (example)",
    address: "Kelowna, BC",
    distanceKm: 11.6,
  },
  {
    id: "kelowna-fallback-yard-3",
    name: "Lake Country Salvage (example)",
    address: "Kelowna, BC",
    distanceKm: 19.8,
  },
];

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
    const searchTerms = [
      "salvage yards auto recyclers used auto parts",
      context.make.trim(),
      context.model.trim(),
      context.partName.trim(),
    ].filter(Boolean);
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.formattedAddress,places.location,places.nationalPhoneNumber",
      },
      body: JSON.stringify({
        textQuery: searchTerms.join(" "),
        maxResultCount: 10,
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
    });
    if (!response.ok) {
      return fallbackResult(
        "Google Places could not be reached; showing Kelowna example yards.",
      );
    }

    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || !("places" in payload)) {
      return fallbackResult(
        "Google Places returned unexpected data; showing Kelowna example yards.",
      );
    }

    const places = (payload as { places?: unknown }).places;
    if (!Array.isArray(places)) {
      return fallbackResult(
        "Google Places returned unexpected data; showing Kelowna example yards.",
      );
    }
    if (places.length === 0) {
      return noResultsResult("Google Places found no nearby salvage yards.");
    }

    const placeCandidates = places.flatMap(
      (place: unknown): (SalvageYard & { coordinates: Coordinates })[] => {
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

      return [
        {
          id: record.id,
          name: (displayName as { text: string }).text,
          address: record.formattedAddress,
          distanceKm: distanceInKm(coordinates, placeCoordinates as Coordinates),
          distanceSource: "straight_line",
          coordinates: placeCoordinates as Coordinates,
          ...(typeof record.nationalPhoneNumber === "string"
            ? { phoneNumber: record.nationalPhoneNumber }
            : {}),
        },
      ];
      },
    );

    if (placeCandidates.length === 0) {
      return fallbackResult(
        "Google Places returned invalid yard data; showing Kelowna example yards.",
      );
    }

    const yards = await Promise.all(
      placeCandidates.map(async (yard) => {
        const drivingDistanceKm = await drivingDistanceInKm(
          coordinates,
          yard.coordinates,
          apiKey,
        );
        const distanceKm = drivingDistanceKm ?? yard.distanceKm;
        return {
          id: yard.id,
          name: yard.name,
          address: yard.address,
          distanceKm,
          distanceSource: drivingDistanceKm === null ? "straight_line" as const : "driving_route" as const,
          ...(yard.phoneNumber ? { phoneNumber: yard.phoneNumber } : {}),
        };
      }),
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
