import type {CompanionTurn} from '../../pet/bridge-sdk/companion-contract';

export interface HitRegion {id: string; x: number; y: number; width: number; height: number}
export function validHitRegions(value: unknown): value is HitRegion[] {
  if (!Array.isArray(value) || value.length > 16) return false;
  return value.every(region => region && typeof region.id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(region.id) &&
    [region.x, region.y, region.width, region.height].every(Number.isFinite) && region.x >= 0 && region.y >= 0 &&
    region.width > 0 && region.height > 0 && region.x + region.width <= 1 && region.y + region.height <= 1) &&
    new Set(value.map(region => region.id)).size === value.length;
}

export function hitPart(x: number, y: number, regions: readonly HitRegion[] = []) {
  if (![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return;
  return regions.find(region => x >= region.x && y >= region.y &&
    x < region.x + region.width && y < region.y + region.height)?.id ?? 'body';
}

export const touchAction = (part: string) => part === 'head' ? 'wave' : 'look';
export const responseAction = (turn: CompanionTurn) => {
  switch (turn.emotion) {
    case 'happy': return 'celebrate';
    case 'curious': return 'look';
    default: return 'wave';
  }
};
