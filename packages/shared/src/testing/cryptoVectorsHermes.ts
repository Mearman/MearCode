// Entry point for running the vectors under the Hermes command-line VM, which has `print` but no
// test runner. CI requires both a zero exit and the "vectors passed" line.
import { cryptoVectors } from "./cryptoVectors.ts";

declare const print: (line: string) => void;

const failures = cryptoVectors.flatMap(({ name, actual, expected }) => {
  const value = actual();
  return value === expected ? [] : [`${name}: expected ${expected}, got ${value}`];
});

if (failures.length > 0) throw new Error(failures.join("\n"));
print(`${cryptoVectors.length} crypto vectors passed`);
