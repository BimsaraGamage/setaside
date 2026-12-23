import { expect, test } from "vitest";
import { framesOf, maskError } from "../../src/client/error-text";

test("an amount in an error is sent as nines, in any digits", () => {
  expect(maskError("Invalid currency code : LKR 45,678.90")).toBe("Invalid currency code : LKR 99,999.99");
  expect(maskError("bad amount ٤٥٦")).toBe("bad amount 999");
  expect(maskError("Cannot read properties of null (reading 'map')")).toBe(
    "Cannot read properties of null (reading 'map')",
  );
});

test("React's error number stays, what follows it does not", () => {
  expect(maskError("Minified React error #310; visit x?args[]=45678")).toBe(
    "Minified React error #310; visit x?args[]=99999",
  );
});

test("the stack keeps where it happened and drops the message", () => {
  const chrome =
    "RangeError: bad amount 45,678\n    at LKR 45,678\n    at Today (https://x/a.js:1:20)\n    at https://x/a.js:3:4";
  expect(framesOf(chrome)).toBe("    at Today (https://x/a.js:1:20)\n    at https://x/a.js:3:4");
  const safari = "Today@https://x/a.js:1:20\n@https://x/a.js:3:4\n[native code]";
  expect(framesOf(safari)).toBe("Today@https://x/a.js:1:20\n@https://x/a.js:3:4");
  expect(framesOf("Error: 45,678")).toBeUndefined();
  expect(framesOf(undefined)).toBeUndefined();
});
