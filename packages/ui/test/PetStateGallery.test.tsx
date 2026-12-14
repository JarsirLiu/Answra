import { PET_STATES } from "@answra/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PetStateGallery } from "../src/pet/PetStateGallery";
import { PET_STATE_LABELS } from "../src/pet/petView";

describe("PetStateGallery", () => {
  it("renders every pet state with its label for review", () => {
    render(<PetStateGallery />);

    expect(screen.getAllByRole("listitem")).toHaveLength(PET_STATES.length);
    for (const state of PET_STATES) {
      expect(screen.getByText(PET_STATE_LABELS[state])).toBeInTheDocument();
    }
  });
});
