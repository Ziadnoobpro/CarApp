export type SalvageYard = {
  id: string;
  name: string;
  address: string;
  distanceKm: number;
  phoneNumber?: string;
};

export type SalvageYardSearchResult = {
  yards: SalvageYard[];
  source: "google_places" | "kelowna_fallback" | "none";
  message: string;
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
): Promise<SalvageYardSearchResult> {
  const apiKey = process.env.EXPO_PUBLIC_GOOGLE_PLACES_API_KEY?.trim();
  if (!apiKey) {
    return fallbackResult(
      "Google Places is not configured; showing Kelowna example yards.",
    );
  }

  try {
    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.formattedAddress,places.location,places.nationalPhoneNumber",
      },
      body: JSON.stringify({
        textQuery: "salvage yards and auto recyclers",
        maxResultCount: 10,
        locationBias: {
          circle: {
            center: {
              latitude: coordinates.latitude,
              longitude: coordinates.longitude,
            },
            radius: 25000,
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

    const yards = places.flatMap((place: unknown): SalvageYard[] => {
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
          ...(typeof record.nationalPhoneNumber === "string"
            ? { phoneNumber: record.nationalPhoneNumber }
            : {}),
        },
      ];
    });

    if (yards.length === 0) {
      return fallbackResult(
        "Google Places returned invalid yard data; showing Kelowna example yards.",
      );
    }

    return {
      yards: yards
        .sort((left, right) => left.distanceKm - right.distanceKm),
      source: "google_places",
      message: "Nearby salvage yards from Google Places.",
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
