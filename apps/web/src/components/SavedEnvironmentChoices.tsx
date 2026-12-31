import {
  type SavedEnvironmentChoice,
  type SavedEnvironmentClaim,
  savedEnvironmentOfferText,
} from "@t3tools/client-runtime/connection";
import { useMessages } from "gt-react";

import { Button } from "./ui/button";

/** The two answers to a pairing whose address says it is a machine this client already saved. */
export function SavedEnvironmentChoices({
  claim,
  disabled = false,
  onChoose,
}: {
  readonly claim: SavedEnvironmentClaim;
  readonly disabled?: boolean;
  readonly onChoose: (choice: SavedEnvironmentChoice) => void;
}) {
  const text = savedEnvironmentOfferText(claim, useMessages());
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => onChoose("pair-again")}
      >
        {text.pairAgain}
      </Button>
      <Button size="sm" disabled={disabled} onClick={() => onChoose("add-route")}>
        {text.addRoute}
      </Button>
    </>
  );
}
