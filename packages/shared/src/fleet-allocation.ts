/**
 * Fleet's Allocation (#6197): which computer takes which size of task, with
 * which model, and who goes first. One setting of the profile
 * (`fleetAllocation`), written only by the daemon's `fleet:setAllocation`
 * (crates/nekkod/src/fleet_allocation.rs), so every window and phone of a
 * computer changes the same one.
 */
export type FleetPreference = 'Balanced' | 'Dedicated' | 'Personal';
export type FleetTier = 'Quick' | 'Standard' | 'Heavy';
/** `days`: 0 is Sunday. `from` and `to`: `HH:MM`, on the clock of the computer running Fleet. */
export interface FleetHours {
  days: number[];
  from: string;
  to: string;
}
/** A computer's part. `paused`: it takes no new Fleet work. `hours`: it takes work only then. */
export interface FleetPart {
  model: string;
  tier: FleetTier;
  dedicated: boolean;
  paused?: boolean;
  hours?: FleetHours;
}
export interface FleetAllocation {
  preference: FleetPreference;
  /** By computer id; `here` is this computer. */
  hosts: Record<string, FleetPart>;
}
/** `fleet:allocationChanged`: windows of another profile leave it. */
export interface FleetAllocationEvent { profile: string; allocation: FleetAllocation }
/** When a computer takes work, in one choice. */
export type FleetWhen = 'always' | 'idle' | 'hours' | 'off';
export interface FleetAllocationChange {
  /** What an app kept from before this setting: where it starts, and ignored once there is one. */
  start?: FleetAllocation;
  /** The profile whose Allocation was on screen (`FleetAllocationView.profile`): refused once another is active. */
  profile?: string;
  preference?: FleetPreference;
  /** Only what changes. `hours: null` takes them away; `when` sets `paused`, `dedicated` and `hours` together. */
  hosts?: Record<string, Partial<Omit<FleetPart, 'hours'>> & { hours?: FleetHours | null; when?: FleetWhen }>;
}

/** `fleet:allocation`: what a phone shows. */
export interface FleetAllocationView {
  profile: string;
  preference: FleetPreference;
  /** `first`: who the next task of this size goes to, several when they are equally good. `can`: how many take it at all. */
  sizes: { size: FleetTier; state: 'goes' | 'waits' | 'none'; first: string[]; can: number }[];
  /** `name` is absent for the computer that answers. `loaded` is absent until it says. */
  computers: {
    id: string; name?: string; form?: 'laptop' | 'desktop' | 'server' | 'vm';
    live: 'free' | 'person' | 'working' | 'strained' | 'hours' | 'unset' | 'paused' | 'offline' | 'unknown';
    model?: string; loaded?: string[]; tier: FleetTier; when: FleetWhen; hours?: FleetHours;
  }[];
}
