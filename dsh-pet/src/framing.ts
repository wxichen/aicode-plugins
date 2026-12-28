import { CATALOG_JSON } from './catalog-data';
import { ROLES_JSON } from './roles-data';
import { normalizeCatalog, type AnimationEntry } from './core/catalog';
import { maxActionSize, workStatusPad } from './core/geometry';
import { roleAnimationEntries, type RoleEntry } from './core/roles';
import { forSlot, type PetSettings } from './core/settings';

const entries = new Map<string, AnimationEntry[]>();

export function registerLocal(role:RoleEntry){
  entries.set(role.id,roleAnimationEntries(role));
}
export function entriesFor(id: string) {
  let items = entries.get(id);
  if (!items) {
    const role = ROLES_JSON.roles.find((r) => r.id === id);
    items = role ? roleAnimationEntries(role) : normalizeCatalog(CATALOG_JSON);
    entries.set(id, items);
  }
  return items;
}

export function slotFrame(settings: PetSettings, slot: number) {
  settings = forSlot(settings,slot);
  const items = entriesFor(settings.roles.slots[slot]);
  const status = slot === 0 && settings.workStatusEnabled && settings.workStatus.textEnabled;
  return maxActionSize(items, {
    ...settings.pet,
    statusPad: status ? workStatusPad(settings.workStatus.textSize) : 0
  });
}
