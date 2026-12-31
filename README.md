# PartScout

A small Expo / React Native app prototype for a driver requesting a replacement part after a crash. It targets iPhone and Android.

## Run it

Install Node.js, then run:

```sh
npm install
npm start
```

Use the Expo Go app to scan the QR code, or run `npm run ios` / `npm run android` with the corresponding development tools installed.

## What the prototype does

- Checks that the entered VIN has 17 allowed characters. This is a format check, not VIN decoding.
- Asks the driver to enter and confirm the vehicle year, make, and model manually.
- Lets the driver select an OEM replacement part, add optional damage notes, and review the fixed 25-mile search radius.
- Shows example yard quotes sorted by price to demonstrate the comparison experience.

**Demo limitations:** Submitting the request does not contact salvage yards. VIN decoding, yard broadcasts, real inventory, prices, and availability are not connected; the quote cards and distances are sample content only.
