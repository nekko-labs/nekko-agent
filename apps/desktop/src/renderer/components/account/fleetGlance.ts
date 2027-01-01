import { create } from 'zustand';

/** What the fleet in Settings says about itself, for the panel's line and the membership card. */
export interface FleetGlance { name: string; role: string; people: number; computers: number; online: number }

export const useFleetGlance = create<{ fleet: FleetGlance | null }>(() => ({ fleet: null }));
