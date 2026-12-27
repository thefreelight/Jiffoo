/** Optional, build-time registered operator actions. Never load scripts from job metadata. */
export interface GrowthAction {
  available(input: Record<string, string>): boolean
  publish(input: Record<string, string>): Promise<string>
}
export const GROWTH_ACTIONS: Record<string, GrowthAction> = {}
