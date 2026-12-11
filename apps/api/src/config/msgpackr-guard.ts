// The worker's start guard for msgpackr, BullMQ's serializer. msgpackr reads
// MSGPACKR_NATIVE_ACCELERATION_DISABLED once, when its module is evaluated,
// and loads its optional native add-on (msgpackr-extract, installed in every
// image) unless the value is "true". The guard keeps that add-on off.
//
// This file must stay free of imports and side effects: msgpackr-guard-run.ts
// runs it before anything else in the worker is evaluated
// (tests/msgpackr-guard.test.ts checks both).

const VARIABLE = "MSGPACKR_NATIVE_ACCELERATION_DISABLED";
const PREFIX = "DevMirror worker could not start: ";

/**
 * Returns the reason the worker must not start, or undefined if it may.
 * Only the exact string "true" passes: no trimming and no case folding,
 * although msgpackr itself also accepts "TRUE". The value is never part of
 * the message.
 */
export function msgpackrGuardFailure(
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const value = environment[VARIABLE];

  if (value === undefined) {
    return (
      PREFIX +
      VARIABLE +
      ' is not set; it must be "true" so that msgpackr\'s native add-on stays off.'
    );
  }

  if (value !== "true") {
    return (
      PREFIX + VARIABLE + ' must be exactly "true" so that msgpackr\'s native add-on stays off.'
    );
  }

  return undefined;
}
