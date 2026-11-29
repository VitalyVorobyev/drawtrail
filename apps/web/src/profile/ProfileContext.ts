import { createContext, use } from "react";

import type { Profile } from "../api/types";

export interface ProfileContextValue {
  /** Everyone in the library. */
  profiles: readonly Profile[];
  /** Who is using this device now. */
  acting: Profile;
  /** Switch to another profile; remembered on this device. */
  choose: (id: string) => void;
  /** Open the "who's here?" sheet. */
  openPicker: () => void;
}

export const ProfileContext = createContext<ProfileContextValue | null>(null);

/** The profiles and who is acting. Only inside `ProfileProvider`, which renders nothing else until someone is chosen. */
export function useProfile(): ProfileContextValue {
  const value = use(ProfileContext);
  if (!value) throw new Error("useProfile must be used inside <ProfileProvider>.");
  return value;
}
